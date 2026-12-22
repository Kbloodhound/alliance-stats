"""특이사항 찾기와 작계 꼬리표 관련 계산. 순수 함수만 둔다."""
from __future__ import annotations

from datetime import timedelta

import numpy as np
import pandas as pd

from . import schema
from .analysis import (BETWEEN, OP, UNTAGGED, Dataset, Rates, compute_rates, fmt_num, interval_periods, tag_of,
                       find_common_drops)
from .clock import fmt, fmt_hours

STOP, RESUME, NEW, BACK, LEFT = "활동 중단", "활동 재개", "신규", "복귀", "이탈"
DATA_ERROR, RESET, GUILD_CHANGE, POWER_CHANGE = "누적값 감소", "시즌 초기화 의심", "문벌 변경", "세력치 급변"


def _pairs(ds: Dataset) -> pd.DataFrame:
    """회원별로 이웃한 두 기록을 한 줄에 놓은 표. p_ 가 앞선 기록."""
    ordered = ds.rec.sort_values(["member", "taken_at"], kind="stable")
    prev = ordered.groupby("member", sort=False).shift().add_prefix("p_")
    return pd.concat([ordered, prev], axis=1)


def find_events(ds: Dataset, stop_hours: float = 48, power_pct: float = 10, power_min: float = 1000) -> pd.DataFrame:
    """전체 기간의 특이사항을 시각순으로 모은다. 열: time, member, guild, type, detail"""
    rows: list[dict] = []
    if len(ds.times) < 2:
        return pd.DataFrame(rows, columns=["time", "member", "guild", "type", "detail"])

    def add(time, member, guild, kind, detail):
        rows.append({"time": time, "member": member, "guild": guild, "type": kind, "detail": detail})

    pairs = _pairs(ds)
    order = {t: i for i, t in enumerate(ds.times)}
    index = pairs["taken_at"].map(order).to_numpy()
    prev_index = pairs["p_taken_at"].map(order).to_numpy(dtype=float)

    # 신규 / 복귀 / 이탈
    for r in pairs[np.isnan(prev_index) & (index > 0)].itertuples():
        add(r.taken_at, r.member, r.guild, NEW, f"이전 스냅샷에 없던 회원 (공헌총량 {fmt_num(r.contrib_total)})")
    for r in pairs[index - prev_index > 1].itertuples():
        add(r.taken_at, r.member, r.guild, BACK, f"{fmt(r.p_taken_at)} 이후 없다가 다시 나타남")
    following = pd.Series(index, index=pairs.index).groupby(pairs["member"], sort=False).shift(-1)
    gone = (following.isna() | (following - index > 1)) & (index < len(ds.times) - 1)
    for r in pairs[gone].itertuples():
        add(ds.times[order[r.taken_at] + 1], r.member, r.guild, LEFT,
            f"마지막 기록 {fmt(r.taken_at)}, 공헌총량 {fmt_num(r.contrib_total)}")

    # 누적값 감소 (동맹 전체가 함께 줄었으면 초기화 의심으로 한 번만 적는다)
    has_prev = pairs[pairs["p_taken_at"].notna()]
    in_reset = pd.Series(False, index=has_prev.index)
    for a, b in ds.resets:
        in_reset |= (has_prev["p_taken_at"] <= a) & (has_prev["taken_at"] >= b)
        add(b, "(동맹 전체)", "", RESET, f"{fmt(a)} ~ {fmt(b)} 사이에 절반 이상의 누적값이 함께 감소. 이 구간은 수급량에서 제외")
    for metric, column in schema.METRICS.items():
        for r in has_prev[(has_prev[column] < has_prev["p_" + column]) & ~in_reset].itertuples():
            add(r.taken_at, r.member, r.guild, DATA_ERROR,
                f"{metric}총량 {fmt_num(getattr(r, 'p_' + column))} → {fmt_num(getattr(r, column))}. 급감이 아니라 데이터 이상으로 보고 수급량에서 제외")

    # 문벌 변경, 세력치 급변
    for r in has_prev[has_prev["guild"] != has_prev["p_guild"]].itertuples():
        add(r.taken_at, r.member, r.guild, GUILD_CHANGE, f"{r.p_guild} → {r.guild}")
    delta = has_prev["power"] - has_prev["p_power"]
    pct = delta / has_prev["p_power"].where(has_prev["p_power"] > 0) * 100
    for r, d, q in zip(has_prev.itertuples(), delta, pct):
        if abs(d) >= power_min and abs(q) >= power_pct:
            add(r.taken_at, r.member, r.guild, POWER_CHANGE, f"세력치 {r.p_power:,.0f} → {r.power:,.0f} ({q:+.0f}%)")

    # 활동 중단 / 재개
    for run in idle_runs(ds).itertuples():
        if run.hours < stop_hours or not run.active_before:
            continue
        if run.end is pd.NaT or pd.isna(run.end):
            if run.last == ds.end:
                add(run.start, run.member, run.guild, STOP,
                    f"{fmt(run.start)}부터 {fmt_hours(run.hours)}째 네 가지 누적값이 모두 그대로")
        else:
            add(run.end, run.member, run.guild, RESUME, f"{fmt_hours(run.hours)} 동안 수급 0이다가 다시 증가")
    frame = pd.DataFrame(rows, columns=["time", "member", "guild", "type", "detail"])
    return frame.sort_values(["time", "type", "member"], ascending=[False, True, True]).reset_index(drop=True)


def idle_runs(ds: Dataset) -> pd.DataFrame:
    """네 지표가 모두 그대로인 연속 구간. end가 비어 있으면 마지막 기록까지 이어진 것."""
    pairs = _pairs(ds)
    pairs = pairs[pairs["p_taken_at"].notna()]
    columns = ["member", "guild", "start", "last", "end", "hours", "active_before"]
    if pairs.empty:
        return pd.DataFrame(columns=columns)
    cols = list(schema.METRICS.values())
    diff = pairs[cols].to_numpy(dtype=float) - pairs[["p_" + c for c in cols]].to_numpy(dtype=float)
    idle = (diff == 0).all(axis=1)
    active = (diff > 0).any(axis=1)
    member = pairs["member"].to_numpy(dtype=object)
    change = np.concatenate([[True], (member[1:] != member[:-1]) | (idle[1:] != idle[:-1])])
    frame = pd.DataFrame({
        "run": np.cumsum(change), "member": member, "guild": pairs["guild"].to_numpy(dtype=object), "idle": idle,
        "start": pairs["p_taken_at"].to_numpy(), "last": pairs["taken_at"].to_numpy(),
        "active": pd.Series(active).groupby(member, sort=False).cumsum().to_numpy(),
    })
    runs = frame.groupby("run", sort=False).agg(member=("member", "first"), guild=("guild", "last"), idle=("idle", "first"),
                                                start=("start", "first"), last=("last", "last"), active=("active", "first"))
    # 다음 줄이 같은 회원이면 그 구간에서 활동이 재개된 것이다. 재개 시각은 처음 증가가 확인된 스냅샷.
    first_seen = frame.groupby("run", sort=False)["last"].first()
    same = runs["member"].shift(-1) == runs["member"]
    runs["end"] = first_seen.shift(-1).where(same)
    runs["hours"] = (runs["last"] - runs["start"]).dt.total_seconds() / 3600
    runs["active_before"] = runs["active"] > 0
    return runs[runs["idle"]][columns].reset_index(drop=True)


def current_idle(ds: Dataset, stop_hours: float = 48) -> pd.DataFrame:
    """최신 스냅샷까지 수급 0이 이어지는 사람(오래된 순)."""
    runs = idle_runs(ds)
    runs = runs[runs["end"].isna() & (runs["last"] == ds.end) & (runs["hours"] >= stop_hours)]
    return runs.sort_values(["hours", "member"], ascending=[False, True]).reset_index(drop=True)


# ---------------------------------------------------------------- 닉네임 변경 후보
def rename_candidates(ds: Dataset, max_gap_snapshots: int = 3) -> pd.DataFrame:
    """이탈한 사람과 직후 나타난 사람의 누적값이 이어지면 후보로 제안한다(자동 연결하지 않음)."""
    columns = ["old_name", "new_name", "effective_at", "detail", "score"]
    first = ds.rec.drop_duplicates("member").set_index("member")
    last = ds.rec.drop_duplicates("member", keep="last").set_index("member")
    order = {t: i for i, t in enumerate(ds.times)}
    totals = list(schema.METRICS.values())
    left = last[last["taken_at"] < ds.end]
    came = first[first["taken_at"] > ds.start]
    came_index = came["taken_at"].map(order).to_numpy()
    pairs = _pairs(ds)
    rows = []
    limits: dict = {}
    for old in left.itertuples():
        i = order[old.taken_at]
        near = came[(came_index > i) & (came_index <= i + max_gap_snapshots)]
        for new in near.itertuples():
            if any(a >= old.taken_at and b <= new.taken_at for a, b in ds.resets):
                continue
            before = np.array([getattr(old, c) for c in totals], dtype=float)
            after = np.array([getattr(new, c) for c in totals], dtype=float)
            if (after < before).any() or (before > 0).sum() < 2:
                continue
            # 그 사이 다른 회원들이 번 최대치의 1.5배, 또는 누적의 0.5%까지만 자연스러운 증가로 본다.
            key = (old.taken_at, new.taken_at)
            if key not in limits:
                a = pairs[pairs["taken_at"] == key[0]].set_index("member")[totals]
                b = pairs[pairs["taken_at"] == key[1]].set_index("member")[totals]
                limits[key] = (b - a).max().fillna(0).to_numpy(dtype=float) * 1.5
            if (after - before > np.maximum(limits[key], before * 0.005)).any():
                continue
            score = float(((after - before) / np.maximum(before, 1)).sum())
            score += 0.02 * (old.guild != new.guild) + 0.02 * (getattr(old, "state", None) != getattr(new, "state", None))
            detail = ", ".join(f"{m}총량 {fmt_num(x)}→{fmt_num(y)}" for m, x, y in zip(schema.METRICS, before, after))
            rows.append((old.name if hasattr(old, "name") else old.Index, new.name, new.taken_at, detail, score))
    return pd.DataFrame(rows, columns=columns).sort_values("score").reset_index(drop=True)


# ---------------------------------------------------------------- 작계
def suggest_tags(ds: Dataset, tags: pd.DataFrame | None, min_minutes: float = 30, max_minutes: float = 120) -> pd.DataFrame:
    """구간별 자동 추정. 저장하지 않으며, 사용자가 확정해야 꼬리표가 된다.

    간격만으로는 작계와 대기를 구분할 수 없으므로 동맹 전체의 시간당 전공 수급량을 함께 본다.
    """
    periods = interval_periods(ds.times)
    columns = ["start", "end", "minutes", "alliance_rate", "kind", "name", "suggestion", "why"]
    if not periods:
        return pd.DataFrame(columns=columns)
    r = compute_rates(ds, "전공", periods)
    with np.errstate(all="ignore"):
        people = np.isfinite(r.rate).sum(axis=0)
        rate = np.where(people > 0, np.nansum(r.rate, axis=0) / np.maximum(people, 1), np.nan)
    known = rate[np.isfinite(rate)]
    low, high = (np.percentile(known, 20), np.percentile(known, 90)) if len(known) >= 6 else (0, 0)
    # 활발한 구간과 조용한 구간의 차이가 두 배도 안 되면 구분할 근거가 없다.
    cut = float(np.sqrt(max(low, high / 100) * high)) if high > 0 and high >= 2 * low else None
    rows = []
    for p, x in zip(periods, rate):
        tag = tag_of(tags, p.start, p.end)
        minutes = p.hours * 60
        fits = min_minutes <= minutes <= max_minutes
        text = f"{minutes:.0f}분, 1인 시간당 전공 {fmt_num(x)}"
        if cut is None or not np.isfinite(x):
            guess, why = UNTAGGED, text + " (구분할 근거 부족)"
        elif x >= cut and fits:
            guess, why = OP, text + f" ≥ 기준 {fmt_num(cut)}"
        elif x < cut:
            guess, why = BETWEEN, text + f" < 기준 {fmt_num(cut)}"
        else:
            guess, why = UNTAGGED, text + " (활발하지만 작계 길이 범위 밖)"
        rows.append((p.start, p.end, minutes, x, tag["kind"] if tag is not None else UNTAGGED,
                     tag["name"] if tag is not None else "", guess, why))
    return pd.DataFrame(rows, columns=columns)


def participation(ds: Dataset, tags: pd.DataFrame, start, end) -> tuple[pd.DataFrame, pd.DataFrame]:
    """확정된 작계의 참여 현황. (작계 목록, 회원별 요약). 전공·공헌이 모두 0이면 미참여로 추정한다."""
    periods = [p for p in interval_periods(ds.times, tags, merge_ops=True) if p.start >= start and p.end <= end]
    merit, contrib = compute_rates(ds, "전공", periods), compute_rates(ds, "공헌", periods)
    seen = np.isfinite(merit.rate) & np.isfinite(contrib.rate)
    joined = seen & ((merit.gain > 0) | (contrib.gain > 0))
    kinds = np.array([p.kind for p in periods], dtype=object)
    ops, between = kinds == OP, kinds == BETWEEN

    def share(mask):
        total = seen[:, mask].sum(axis=1)
        return np.where(total > 0, joined[:, mask].sum(axis=1) / np.maximum(total, 1) * 100, np.nan)

    def hourly(r: Rates, mask):
        cov = np.nansum(r.covered[:, mask], axis=1)
        return np.where(cov > 0, np.nansum(r.gain[:, mask], axis=1) / np.maximum(cov, 1e-9), np.nan)

    info = ds.info_at(ds.end)
    people = pd.DataFrame({
        "guild": info["guild"].reindex(ds.members).to_numpy(),
        "ops": seen[:, ops].sum(axis=1), "joined": joined[:, ops].sum(axis=1), "op_share": share(ops),
        "op_merit": hourly(merit, ops), "op_contrib": hourly(contrib, ops),
        "between_share": share(between), "between_merit": hourly(merit, between), "between_contrib": hourly(contrib, between),
    }, index=pd.Index(ds.members, name="member"))
    a, b = people["op_share"], people["between_share"]
    people["style"] = np.select(
        [a.isna() | b.isna(), (a >= 50) & (b <= a / 2), (b >= 50) & (a <= b / 2), (a < 20) & (b < 20)],
        ["비교할 구간 없음", "작계 때 위주", "작계 사이 위주", "거의 활동 없음"], "고르게 활동")
    summary = pd.DataFrame([{
        "start": p.start, "end": p.end, "label": p.label, "people": int(seen[:, j].sum()), "joined": int(joined[:, j].sum()),
        "merit": np.nansum(merit.gain[:, j]), "contrib": np.nansum(contrib.gain[:, j]),
    } for j, p in enumerate(periods) if p.kind == OP],
        columns=["start", "end", "label", "people", "joined", "merit", "contrib"])
    return summary, people[seen.any(axis=1)] if len(periods) else people.iloc[:0]


# ---------------------------------------------------------------- 주간 초기화 확인
def check_week_reset(ds: Dataset, weekday: int, hour: int) -> pd.DataFrame:
    """'공헌이번 주'가 다수 인원에서 함께 줄어든 구간과, 그 안에 설정된 초기화 시각이 들어 있는지."""
    rows = []
    for a, b in find_common_drops(ds.rec, "contrib_week"):
        moment = (a.normalize() - timedelta(days=(a.weekday() - weekday) % 7) + timedelta(hours=hour))
        while moment <= a:
            moment += timedelta(days=7)
        rows.append({"start": a, "end": b, "matches": moment <= b})
    return pd.DataFrame(rows, columns=["start", "end", "matches"])
