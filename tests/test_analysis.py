from datetime import timedelta

import numpy as np
import pandas as pd
import pytest

from alliance import analysis as an
from alliance import events as ev
from alliance import schema
from scripts.make_demo_data import simulate
from tests.conftest import MONDAY, every, table

H = lambda h: pd.Timestamp(MONDAY + timedelta(hours=h))
COLUMNS = ["id", "start_at", "end_at", "kind", "name"]


def crowd(rates, count=20, hours=2, seed=1, extra=None):
    """rates = 구간별 동맹 공통 시간당 수급량. extra = {이름: 구간별 배율 함수}."""
    rng = np.random.default_rng(seed)
    times = every(hours, len(rates) + 1)
    people = {}
    for i in range(count):
        people[f"보통{i:02d}"] = np.concatenate([[1e6], 1e6 + np.cumsum(np.array(rates) * hours * rng.lognormal(0, 0.15, len(rates)))]).round()
    for name, gains in (extra or {}).items():
        people[name] = np.concatenate([[1e6], 1e6 + np.cumsum(np.array(gains) * hours)]).round()
    return an.build_dataset(table(times, people))


def judge_last(ds, params=an.Params(), tags=None, metric="전공", target=None):
    grid = an.interval_periods(ds.times, tags)
    j = an.judge(ds, grid, an.compute_rates(ds, metric, grid), len(grid) - 1 if target is None else target, params)
    return j


# ------------------------------------------------------------ 수급량과 보간
def test_interpolation_estimate_flag_and_no_extrapolation():
    ds = an.build_dataset(table([H(0), H(4), H(10)], {"가": [0, 40, 100]}))
    r = an.compute_rates(ds, "공헌", [an.make_period(H(0), H(4)), an.make_period(H(2), H(7)), an.make_period(H(8), H(20)),
                                     an.make_period(H(10), H(12)), an.make_period(H(-5), H(0))])
    assert r.gain[0, 0] == 40 and not r.estimated[0, 0]
    assert r.gain[0, 1] == pytest.approx(50) and r.estimated[0, 1]
    assert r.gain[0, 2] == pytest.approx(20) and r.covered[0, 2] == pytest.approx(2) and r.rate[0, 2] == pytest.approx(10)
    assert np.isnan(r.gain[0, 3:]).all(), "데이터 범위 밖은 빈칸"


def test_every_interval_is_kept_and_sums_to_total(demo):
    """꼬리표가 없어도 밤 구간까지 모든 구간이 있고, 구간 수급량의 합 = 전체 누적 차이."""
    ds = demo[0]
    grid = an.interval_periods(ds.times)
    assert len(grid) == len(ds.times) - 1 and max(p.hours for p in grid) > 5
    span = ds.rec.sort_values("taken_at").groupby("member")
    for metric, column in schema.METRICS.items():
        total = np.nansum(an.compute_rates(ds, metric, grid).gain, axis=1)
        diff = (span[column].last() - span[column].first()).reindex(ds.members)
        np.testing.assert_allclose(total, diff, atol=1)


def test_upload_order_does_not_matter():
    rec = table(every(2, 8), {"가": range(0, 80, 10), "나": range(8)})
    a, b = an.build_dataset(rec), an.build_dataset(rec.sample(frac=1, random_state=3))
    grid = an.interval_periods(a.times)
    np.testing.assert_array_equal(an.compute_rates(a, "공헌", grid).gain, an.compute_rates(b, "공헌", grid).gain)


def test_weekly_reset_does_not_affect_gain(demo):
    ds = demo[0]
    check = ev.check_week_reset(ds, 0, 0)
    assert len(check) >= 2 and check["matches"].all()
    assert not ev.check_week_reset(ds, 2, 5)["matches"].any(), "설정이 어긋나면 알려야 한다"
    grid = an.interval_periods(ds.times)
    assert np.nanmin(an.compute_rates(ds, "공헌", grid).gain) >= 0


# ------------------------------------------------------------ 누적 감소
def test_decrease_is_excluded_not_a_drop():
    people = {f"보통{i}": [100 * k for k in range(1, 9)] for i in range(10)}
    people["이상"] = [100, 200, 300, 400, 500, 50, 80, 110]
    ds = an.build_dataset(table(every(2, 8), people))
    grid = an.interval_periods(ds.times)
    gain = an.compute_rates(ds, "공헌", grid).gain[ds.members.index("이상")]
    assert np.isnan(gain[4]) and gain[5] == 30 and np.nansum(gain) == 460
    events = ev.find_events(ds)
    mine = events[events["member"] == "이상"]
    assert set(mine["type"]) == {ev.DATA_ERROR} and len(ds.resets) == 0
    assert "이상" not in judge_last(ds, metric="공헌", target=4).table.index


def test_one_bad_snapshot_makes_no_fake_surge():
    ds = an.build_dataset(table(every(2, 6), {"골": [100, 110, 5, 130, 140, 150], "봉": [100, 110, 9999, 130, 140, 150]}))
    gain = an.compute_rates(ds, "공헌", an.interval_periods(ds.times)).gain
    for k in range(2):
        assert np.isnan(gain[k, 1:3]).all() and np.nansum(gain[k]) == 30


def test_season_reset_is_detected_once():
    people = {f"회원{i}": [1000, 1100, 0, 90 + i] for i in range(10)} | {"작은이": [0, 0, 0, 5]}
    ds = an.build_dataset(table(every(2, 4), people))
    assert ds.resets == [(H(2), H(4))]
    events = ev.find_events(ds)
    assert (events["type"] == ev.RESET).sum() == 1 and ev.DATA_ERROR not in set(events["type"])
    assert np.isnan(an.compute_rates(ds, "전공", an.interval_periods(ds.times)).gain[:, 1]).all()


# ------------------------------------------------------------ 기간 묶음
@pytest.mark.parametrize("days", [3, 4])
def test_n_day_buckets(days):
    ds = an.build_dataset(table(every(12, 25), {"가": range(0, 250, 10)}))  # 12일
    grid = an.grid_periods(ds.start, ds.end, "day", days, H(0), ds.end)
    shown = [p for _, p in an.clip_periods(grid, H(0), ds.end)]
    assert len(shown) == 12 // days and all(p.full_hours == days * 24 for p in shown)
    np.testing.assert_allclose(an.compute_rates(ds, "공헌", shown).gain, 20 * days)
    assert not any(an.is_partial(ds, p) for p in shown)


def test_custom_range_clips_and_marks_partial():
    ds = an.build_dataset(table(every(6, 41), {"가": range(0, 410, 10)}))  # 10일, 6시간마다 10
    start, end = H(5), H(24 * 7 + 13)
    grid = an.grid_periods(ds.start, ds.end, "day", 3, start, end)
    shown = [p for _, p in an.clip_periods(grid, start, end)]
    assert [an.is_partial(ds, p) for p in shown] == [True, False, True]
    assert shown[0].start == start and shown[-1].end == end
    total = an.compute_rates(ds, "공헌", shown).gain.sum()
    assert total == pytest.approx((end - start).total_seconds() / 3600 / 6 * 10)
    by_range = an.grid_periods(ds.start, ds.end, "day", 3, start, end, align="range")
    assert an.clip_periods(by_range, start, end)[0][1].start == start
    assert not an.is_partial(ds, an.clip_periods(by_range, start, end)[0][1])


def test_partial_bucket_is_never_a_drop():
    people = {f"회원{i:02d}": np.concatenate([np.arange(0, 60) * 100.0, [5900, 5900]]) for i in range(12)}
    ds = an.build_dataset(table(every(4, 62), people))
    grid = an.grid_periods(ds.start, ds.end, "day", 1, ds.start, ds.end)
    last = len(grid) - 1
    j = an.judge(ds, grid, an.compute_rates(ds, "공헌", grid), last, an.Params())
    assert an.is_partial(ds, grid[last]) and set(j.table["verdict"]) == {an.PARTIAL}


def test_week_and_month_edges():
    start, end = pd.Timestamp("2026-01-10"), pd.Timestamp("2026-03-20")
    weeks = an.grid_periods(start, end, "week", 1, start, end, week_reset=(0, 5))
    assert all(p.start.weekday() == 0 and p.start.hour == 5 for p in weeks) and weeks[0].start <= start
    months = an.grid_periods(start, end, "month", 1, start, end)
    assert [p.start.month for p in months][:3] == [1, 2, 3] and months[1].full_hours == 28 * 24
    with pytest.raises(ValueError):
        an.grid_periods(start - timedelta(days=9000), end, "hour", 1, start, end)


def test_bucket_finer_than_upload_is_flagged():
    ds = crowd([100] * 20, hours=12)
    grid = an.grid_periods(ds.start, ds.end, "hour", 3, ds.start, ds.end)
    j = an.judge(ds, grid, an.compute_rates(ds, "공헌", grid), 60, an.Params())
    assert j.table["coarse"].all() and set(j.table["verdict"]) == {an.LACK}
    assert an.coarse_share(ds.times, ds.start, ds.end, 3) == 1 and an.coarse_share(ds.times, ds.start, ds.end, 12) == 0


# ------------------------------------------------------------ 급증/급감
def test_planted_people_are_found_without_false_alarms(demo):
    ds = demo[0]
    end = ds.end
    grid = an.grid_periods(ds.start, end, "day", 1, ds.start, end)
    for metric in ("전공", "공헌"):
        rates = an.compute_rates(ds, metric, grid)
        verdict = an.judge(ds, grid, rates, len(grid) - 2, an.Params()).table["verdict"]
        assert verdict["가상급증"] == an.SURGE and verdict["가상급감"] == an.DROP and verdict["가상중단"] == an.DROP
        normal = [m for m in ds.members if "가상회원" in m]
        wrong = judged = 0
        for i in range(len(grid)):
            t = an.judge(ds, grid, rates, i, an.Params()).table["verdict"].reindex(normal)
            wrong += t.isin([an.SURGE, an.DROP]).sum()
            judged += (~t.isin([an.LACK, an.PARTIAL])).sum()
        assert judged > 2000 and wrong / judged < 0.003, (metric, wrong, judged)


def test_war_where_everyone_rises_is_not_a_surge():
    ds = crowd([100, 110, 95, 105, 100, 98, 400], extra={"혼자폭증": [100] * 6 + [4000], "그대로": [100] * 7})
    j = judge_last(ds)
    assert j.ally_change > 200
    assert j.table["verdict"]["혼자폭증"] == an.SURGE
    normal = j.table["verdict"][[m for m in ds.members if m.startswith("보통")]]
    assert not normal.isin([an.SURGE]).any() and (normal == an.ALL_UP).sum() > 15
    assert j.table["verdict"]["그대로"] == an.REL_DOWN


def test_small_numbers_and_zero_mad():
    quiet = [1, 1, 1, 1, 1, 1, 6]          # 6배지만 아주 작은 숫자
    flat = [100] * 6 + [500]               # MAD 0에서 급증
    flat_small = [100] * 6 + [112]         # MAD 0에서 조금 증가
    ds = crowd([100] * 7, extra={"작은": quiet, "일정폭증": flat, "일정미세": flat_small, "늘영": [0] * 7, "영에서": [0] * 6 + [300]})
    j = judge_last(ds)
    v = j.table["verdict"]
    assert v["작은"] == an.NORMAL and v["일정폭증"] == an.SURGE and v["일정미세"] == an.NORMAL
    assert v["늘영"] == an.NORMAL and v["영에서"] == an.SURGE
    assert np.isfinite(j.table.loc["일정폭증", "z_self"])
    text = an.reason(j.table.loc["일정폭증"].to_dict(), j.ally_change)
    assert "평소 시간당 100" in text and "이번 500" in text and "동맹 중앙값 변화" in text


def test_not_enough_history_still_shows_change():
    ds = crowd([100, 100, 900])
    j = judge_last(ds)
    assert set(j.table["verdict"]) == {an.LACK} and j.table["rate"].notna().all() and j.table["change"].notna().all()
    few = judge_last(crowd([100] * 8, count=3))
    assert set(few.table["verdict"]) == {an.LACK} and "동맹원" in few.table["note"].iloc[0]


# ------------------------------------------------------------ 작계 꼬리표
def alternating(cycles=8):
    """작계(1.5시간, 높음)와 대기(1.5시간, 낮음)가 번갈아 나온다."""
    return [400 if i % 2 == 0 else 50 for i in range(cycles * 2)]


def tag_rows(ds, kinds=(an.OP, an.BETWEEN)):
    return pd.DataFrame([(i, a, b, kinds[i % 2], "") for i, (a, b) in enumerate(zip(ds.times[:-1], ds.times[1:]))], columns=COLUMNS)


def test_same_kind_is_compared_when_confirmed():
    ds = crowd(alternating(), hours=1.5)
    free = judge_last(ds)
    assert "작계" not in free.basis
    tagged = judge_last(ds, tags=tag_rows(ds))
    assert "같은 종류(작계 사이)" in tagged.basis
    assert tagged.table["usual"].median() == pytest.approx(50, rel=0.15)
    few = judge_last(ds, tags=tag_rows(ds).iloc[-2:])
    assert "모자라" in few.basis


def test_suggestion_needs_activity_not_only_length_and_is_not_applied():
    ds = crowd(alternating(), hours=1.5)
    s = ev.suggest_tags(ds, None)
    assert list(s["suggestion"]) == [an.OP, an.BETWEEN] * 8 and set(s["kind"]) == {an.UNTAGGED}
    assert set(ev.suggest_tags(crowd([100] * 12, hours=1.5), None)["suggestion"]) == {an.UNTAGGED}
    long_gap = ev.suggest_tags(crowd(alternating(), hours=9), None)
    assert an.OP not in set(long_gap["suggestion"]), "밤처럼 긴 공백은 작계로 제안하지 않는다"


def test_suggestions_match_simulated_ops(demo):
    ds, ops, _ = demo
    s = ev.suggest_tags(ds, None)
    s = s[s["suggestion"] == an.OP]
    inside = [any(a <= r.start and r.end <= b for a, b in ops) for r in s.itertuples()]
    assert len(s) > 30 and np.mean(inside) > 0.95


def test_several_intervals_form_one_op():
    ds = crowd([100, 400, 400, 50, 400], hours=1, extra={"불참": [100, 0, 0, 50, 0], "일부참여": [0, 0, 9, 0, 0]})
    tags = pd.DataFrame([(1, H(1), H(3), an.OP, "공성"), (2, H(4), H(5), an.OP, "")], columns=COLUMNS)
    merged, split = an.interval_periods(ds.times, tags, True), an.interval_periods(ds.times, tags)
    assert [p.hours for p in merged] == [1, 2, 1, 1] and len(split) == 5 and "공성" in merged[1].label
    a, b = (np.nansum(an.compute_rates(ds, "전공", g).gain, axis=1) for g in (merged, split))
    np.testing.assert_allclose(a, b)
    summary, people = ev.participation(ds, tags, ds.start, ds.end)
    assert list(summary["joined"]) == [21, 20]
    assert people.loc["불참", "op_share"] == 0 and people.loc["일부참여", "op_share"] == 50


def test_activity_styles(demo):
    ds, ops, _ = demo
    s = ev.suggest_tags(ds, None)
    tags = pd.DataFrame([(i, r.start, r.end, r.suggestion, "") for i, r in enumerate(s.itertuples()) if r.suggestion], columns=COLUMNS)
    _, people = ev.participation(ds, tags, ds.start, ds.end)
    assert people.loc["가상작계만", "style"] == "작계 때 위주"
    assert people.loc["가상틈새만", "style"] == "작계 사이 위주"


# ------------------------------------------------------------ 특이사항과 닉네임
def test_planted_events(demo):
    ds = demo[0]
    events = ev.find_events(ds)
    kinds = {name: set(g["type"]) for name, g in events.groupby("member")}
    assert ev.STOP in kinds["가상중단"] and ev.RESUME in kinds["가상재개"] and ev.NEW in kinds["가상신규"]
    assert ev.LEFT in kinds["가상이탈"] and ev.GUILD_CHANGE in kinds["가상문벌이동"]
    assert "가상중단" in set(ev.current_idle(ds)["member"]) and "가상재개" not in set(ev.current_idle(ds)["member"])


def test_power_change_and_return():
    rec = table(every(2, 4), {"가": [1, 2, 3, 4], "나": [1, None, 3, 4]})
    rec.loc[(rec["name"] == "가") & (rec["taken_at"] >= H(4)), "power"] = 20000
    events = ev.find_events(an.build_dataset(rec))
    assert {(r.member, r.type) for r in events.itertuples()} == {("가", ev.POWER_CHANGE), ("나", ev.LEFT), ("나", ev.BACK)}


def test_rename_candidate_then_link(demo):
    ds = demo[0]
    c = ev.rename_candidates(ds)
    assert list(zip(c["old_name"], c["new_name"])) == [("가상옛이름", "가상새이름")]
    assert {"가상옛이름", "가상새이름"} <= set(ds.members), "확인 전에는 연결하지 않는다"
    linked = an.build_dataset(ds.rec.drop(columns="member"), c[["old_name", "new_name", "effective_at"]])
    assert "가상옛이름" not in linked.members and linked.warnings == []
    seen = linked.rec[linked.rec["member"] == "가상새이름"]
    assert len(seen) == len(ds.times)
    names = set(ev.find_events(linked)["member"])
    assert not names & {"가상옛이름", "가상새이름"} and ev.rename_candidates(linked).empty


def test_link_chain_swap_back_and_conflict():
    links = lambda *rows: pd.DataFrame([(a, b, H(h)) for a, b, h in rows], columns=["old_name", "new_name", "effective_at"])
    rec = table(every(2, 3), {"A": [1, None, 3], "B": [None, 2, None]})
    ds = an.build_dataset(rec, links(("A", "B", 2), ("B", "A", 4)))
    assert ds.members == ["A"]
    both = table(every(2, 3), {"A": [1, 2, 3], "B": [None, 2, 3]})
    ds = an.build_dataset(both, links(("A", "B", 3)))
    assert ds.members == ["A", "B"] and "함께" in ds.warnings[0]


def test_hour_profile_trust():
    ds = crowd([100] * 48, hours=2)
    p = an.hour_profile(ds, "전공", ds.start, ds.end, 6)
    assert len(p) == 4 and (p["trusted"] == 1).all() and p["rate"].between(90, 115).all()
    assert (an.hour_profile(ds, "전공", ds.start, ds.end, 1)["trusted"] == 0).all()


def test_generator_is_reproducible():
    a, b = simulate(days=2, members=20)[0], simulate(days=2, members=20)[0]
    assert [s.text for s in a] == [s.text for s in b]
