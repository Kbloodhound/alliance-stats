"""첫 버전(Python, 커밋 ef443a2)의 분석 결과를 뽑아 parity.json.gz로 저장한다.

TypeScript로 옮긴 분석이 같은 답을 내는지 비교하는 데 쓴다. 이 파일은 사이트가 쓰지 않는다.
다시 만들려면 ef443a2를 별도 폴더에 꺼낸 뒤 그 폴더에서 실행한다. 모든 자료는 합성이다.
  python make_expected.py 저장할곳/parity.json.gz
"""
import gzip, json, math, sys
from datetime import datetime, timedelta
from pathlib import Path

sys.path.insert(0, str(Path.cwd()))
import numpy as np
import pandas as pd

from alliance import analysis as an, events as ev, schema
from alliance.export import to_csv_bytes
from alliance.parsing import parse_csv
from scripts.make_demo_data import HEADER, simulate


def ms(t):
    return None if t is None or pd.isna(t) else int((pd.Timestamp(t) - pd.Timestamp(0)).total_seconds() * 1000)


def num(x):
    if x is None:
        return None
    if isinstance(x, (bool, np.bool_)):
        return bool(x)
    x = float(x)
    return None if not math.isfinite(x) else float(f"{x:.9g}")


def nums(a):
    return [num(x) for x in np.asarray(a).ravel()]


def period(p):
    return [ms(p.start), ms(p.end), ms(p.full_start), ms(p.full_end), p.kind]


def scenario(name, files, links, tags, grids):
    frames, hashes = [], []
    for t, text in files:
        parsed = parse_csv(text.encode("utf-8"))
        hashes.append(parsed.content_hash)
        frames.append(parsed.rows.assign(taken_at=pd.Timestamp(t)))
    rec = pd.concat(frames, ignore_index=True)
    linkf = pd.DataFrame(links, columns=["old_name", "new_name", "effective_at"])
    linkf["effective_at"] = pd.to_datetime(linkf["effective_at"])
    tagf = pd.DataFrame([(i, *t) for i, t in enumerate(tags)], columns=["id", "start_at", "end_at", "kind", "name"])
    for c in ("start_at", "end_at"):
        tagf[c] = pd.to_datetime(tagf[c])
    ds = an.build_dataset(rec, linkf)
    out = {"name": name, "files": [[ms(t), text] for t, text in files], "hashes": hashes,
           "links": [[a, b, ms(c)] for a, b, c in links], "tags": [[ms(a), ms(b), k, n] for a, b, k, n in tags],
           "members": ds.members, "times": [ms(t) for t in ds.times], "resets": [[ms(a), ms(b)] for a, b in ds.resets],
           "conflict": len(ds.warnings), "grids": []}
    for spec in grids:
        start, end = pd.Timestamp(spec["start"] or ds.start), pd.Timestamp(spec["end"] or ds.end)
        if spec["unit"] == "interval":
            grid = an.interval_periods(ds.times, tagf if spec.get("tags", True) else None, spec.get("merge", False))
        else:
            grid = an.grid_periods(ds.start, ds.end, spec["unit"], spec.get("n", 1), start, end,
                                   align=spec.get("align", "midnight"), week_reset=tuple(spec.get("reset", (0, 0))))
        shown = [(i, p) for i, p in an.clip_periods(grid, start, end) if p.end > ds.start and p.start < ds.end]
        g = {**spec, "start": ms(start), "end": ms(end), "grid": [period(p) for p in grid], "labels": [p.label for p in grid][-20:],
             "shown": [[i, *period(p)] for i, p in shown], "partial": [an.is_partial(ds, p) for _, p in shown],
             "coarse": num(an.coarse_share(ds.times, start, end, grid[0].full_hours)), "rates": [], "judge": []}
        pick = ds.members[::4]
        cut = [p for _, p in shown][-12:]
        for metric in schema.METRICS:
            r = an.compute_rates(ds, metric, cut, pick)
            g["rates"].append({"metric": metric, "gain": nums(r.gain), "covered": nums(r.covered), "rate": nums(r.rate),
                               "estimated": nums(r.estimated), "gap": nums(r.gap)})
        for metric in ("전공", "공헌", "기부"):
            rates = an.compute_rates(ds, metric, grid)
            targets = sorted({i for i, _ in shown[-3:]} | {shown[len(shown) // 2][0]})
            for k, i in enumerate(targets):
                view = dict(shown)[i]
                clipped = view.start != view.full_start or view.end != view.full_end
                params = [an.Params(), an.Params(2.5, 15, 24, 4), an.Params(4.5, 50, 6, 4)][k % 3]
                j = an.judge(ds, grid, rates, i, params, view, an.compute_rates(ds, metric, [view]) if clipped else None)
                t = j.table
                g["judge"].append({"metric": metric, "target": i, "params": [params.z, params.min_change_pct, params.max_history, params.min_history],
                                   "basis": j.basis, "ally": num(j.ally_change), "floor": num(j.min_change), "members": list(t.index),
                                   "verdict": list(t["verdict"]), "note": list(t["note"]), "history": [int(x) for x in t["history"]],
                                   **{c: nums(t[c]) for c in ("gain", "rate", "usual", "change", "z_self", "z_ally")},
                                   "estimated": nums(t["estimated"]), "coarse": nums(t["coarse"])})
        out["grids"].append(g)
    e = ev.find_events(ds)
    out["events"] = [[ms(r.time), r.member, r.guild, r.type, r.detail] for r in e.itertuples()]
    runs = ev.idle_runs(ds)
    out["idle"] = [[r.member, r.guild, ms(r.start), ms(r.last), ms(r.end), num(r.hours), bool(r.active_before)] for r in runs.itertuples()]
    out["current_idle"] = [[r.member, num(r.hours)] for r in ev.current_idle(ds, 24).itertuples()]
    c = ev.rename_candidates(ds)
    out["candidates"] = [[r.old_name, r.new_name, ms(r.effective_at), num(r.score)] for r in c.itertuples()]
    s = ev.suggest_tags(ds, tagf)
    out["suggest"] = [[ms(r.start), ms(r.end), num(r.minutes), num(r.alliance_rate), r.kind, r.name, r.suggestion] for r in s.itertuples()]
    summary, people = ev.participation(ds, tagf, ds.start, ds.end)
    out["ops"] = [[ms(r.start), ms(r.end), r.people, r.joined, num(r.merit), num(r.contrib)] for r in summary.itertuples()]
    out["people"] = [[r.Index, r.guild, int(r.ops), int(r.joined), num(r.op_share), num(r.op_merit), num(r.op_contrib),
                      num(r.between_share), num(r.between_merit), num(r.between_contrib), r.style] for r in people.itertuples()]
    out["week"] = [[wd, h, [[ms(r.start), ms(r.end), bool(r.matches)] for r in ev.check_week_reset(ds, wd, h).itertuples()]]
                   for wd, h in ((0, 0), (0, 5), (2, 5))]
    out["hours"] = []
    for slot in (1, 3, 6):
        for who in (None, ds.members[-1:]):
            p = an.hour_profile(ds, "전공", ds.start + timedelta(hours=7), ds.end, slot, who)
            out["hours"].append([slot, who, nums(p["rate"]), nums(p["trusted"])])
    out["gap"] = num(an.typical_gap(ds.times))
    return out


def messy():
    """불규칙한 간격, 한 번 튄 값, 시즌 초기화, 이름 바꾸기 사슬, 빠진 기록이 섞인 작은 자료."""
    rng = np.random.default_rng(11)
    t0 = datetime(2026, 2, 26, 21, 13, 5)
    times = [t0]
    for _ in range(44):
        times.append(times[-1] + timedelta(minutes=int(rng.choice([7, 40, 65, 95, 180, 330, 610, 900])), seconds=int(rng.integers(0, 60))))
    n = 18
    names = [f"가상{c}" for c in "가나다라마바사아자차카타파하거너더러"]
    totals = rng.integers(10**4, 10**7, (n, 4))
    level = rng.uniform(0, 3, n).round(2)
    level[3] = 0
    files = []
    week = np.zeros((n, 4), dtype=int)
    for k, t in enumerate(times):
        if k:
            span = (t - times[k - 1]).total_seconds() / 3600
            gain = (level[:, None] * span * np.array([5000, 300, 7, 90]) * rng.lognormal(0, 0.5, (n, 4))).astype(int)
            if k > 36:
                gain[1] *= 9
                gain[2] = 0
            if k == 30:
                totals = (totals * 0.01).astype(int)
            if t.weekday() == 0 and times[k - 1].weekday() == 6:
                week[:] = 0
            week = week + gain
            totals = totals + gain
        rows = []
        for i, name in enumerate(names):
            v = totals[i].copy()
            if i == 5 and k == 12:
                v[1] = 3
            if i == 6 and k in (17, 18):
                v[0] += 10**8
            if i == 7 and 8 <= k < 11 or i == 8 and k > 40 or i == 9 and k < 6:
                continue
            if i == 10:
                name = "가상카" if k < 15 else ("가상카둘" if k < 28 else "가상카셋")
            guild = "" if i == 11 else ["선발대", "일군단", "딴문벌"][i % 3 if i != 12 or k < 20 else 0]
            power = 30000 + i * 10 - (9000 if i == 13 and k > 22 else 0)
            rows.append([name, i + 1, i + 9, *week[i], *v, power, "형주", guild, 1, 2.5, 3, 4, 5, 6])
        files.append((t, "\n".join([HEADER, *(", ".join(map(str, r)) for r in rows)]) + "\n"))
    links = [("가상카", "가상카둘", times[15]), ("가상카둘", "가상카셋", times[28]), ("가상가", "가상나", times[20])]
    tags = [(times[2], times[4], "op", "첫째"), (times[4], times[5], "between", ""), (times[9], times[10], "op", ""),
            (times[11], times[13], "op", "둘째"), (times[20], times[21], "op", ""), (times[21], times[23], "between", ""),
            (times[33], times[34], "op", ""), (times[38], times[41], "op", "셋째")]
    return files, links, tags


snaps, ops = simulate(days=14, members=36)
files = [(s.time, s.text) for s in snaps]
end = snaps[-1].time
tags = [(a, b, "op", "") for a, b in ops[::2]]
grids = [
    {"unit": "interval", "start": end - timedelta(days=2), "end": None, "tags": False},
    {"unit": "interval", "start": end - timedelta(days=3), "end": None, "merge": True},
    {"unit": "hour", "n": 3, "start": end - timedelta(days=2), "end": None},
    {"unit": "hour", "n": 6, "start": end - timedelta(days=3), "end": None, "align": "range"},
    {"unit": "day", "n": 1, "start": end - timedelta(days=7), "end": None, "align": "range"},
    {"unit": "day", "n": 1, "start": None, "end": None},
    {"unit": "day", "n": 3, "start": None, "end": None},
    {"unit": "week", "n": 1, "start": None, "end": None, "reset": (0, 5)},
    {"unit": "month", "n": 1, "start": None, "end": None},
    {"unit": "whole", "n": 1, "start": end - timedelta(days=4), "end": end - timedelta(days=1)},
]
data = [scenario("demo", files, [], tags, grids)]
mf, ml, mt = messy()
mend = mf[-1][0]
data.append(scenario("messy", mf, ml, mt, [
    {"unit": "interval", "start": None, "end": None, "merge": True},
    {"unit": "interval", "start": None, "end": None, "tags": False},
    {"unit": "hour", "n": 12, "start": mend - timedelta(days=5), "end": mend + timedelta(days=1)},
    {"unit": "day", "n": 1, "start": mend - timedelta(days=6), "end": None, "align": "range"},
    {"unit": "day", "n": 4, "start": None, "end": None},
    {"unit": "month", "n": 1, "start": None, "end": None},
]))
blob = json.dumps({"scenarios": data, "csv": to_csv_bytes(pd.DataFrame({"회원": ["=1+1", "+가", "-나", "@다", "라,마", '따"옴'], "값": [-5, 1, 2, 3, 4, 5]})).decode("utf-8")},
                  ensure_ascii=False, separators=(",", ":"), default=str).encode()
Path(sys.argv[1]).write_bytes(gzip.compress(blob, 9, mtime=0))
print(len(blob), Path(sys.argv[1]).stat().st_size, len(files), len(out := data[1]["events"]))
