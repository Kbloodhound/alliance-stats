"""수급량 계산과 급증/급감 판정. Streamlit과 DB를 모르는 순수 함수만 둔다.

핵심 생각
- 수급량 = 누적값의 차이. 스냅샷 사이는 일정하게 쌓였다고 보고 선형 보간한다.
- 회원마다 '누적 수급량 곡선 G(t)'와 '유효 시간 곡선 C(t)'를 만들어 두면,
  어떤 기간 [a, b]든 수급량은 G(b)-G(a), 관측 시간은 C(b)-C(a)로 바로 나온다.
- 누적값이 줄어든 구간은 G와 C가 모두 멈춰 있으므로 수급량과 시간에서 함께 빠진다.
"""
from __future__ import annotations

import math
import warnings
from dataclasses import dataclass, field, replace

import numpy as np
import pandas as pd

from . import schema

FULL_RATIO = 0.98      # 묶음의 98% 이상이 관측되면 '다 찼다'고 본다
MIN_COVERAGE = 0.5     # 회원이 묶음의 절반 이상 관측돼야 통계 판정에 쓴다
RESOLUTION_SLACK = 1.25  # 업로드 간격이 묶음 길이의 1.25배를 넘으면 '너무 잘게 나눈 값'
MIN_PEERS = 8          # 동맹 전체와 비교하는 데 필요한 최소 인원
MIN_JUDGE_HOURS = 10 / 60  # 이보다 짧은 구간은 시간당 값이 크게 튀므로 판정하지 않는다
MAX_BUCKETS = 20000

OP, BETWEEN, UNTAGGED = "op", "between", ""
KIND_LABEL = {OP: "작계", BETWEEN: "작계 사이", UNTAGGED: "미지정"}

SURGE, DROP = "급증", "급감"
ALL_UP, ALL_DOWN = "동맹 전체 증가", "동맹 전체 감소"
REL_UP, REL_DOWN = "동맹 대비 증가", "동맹 대비 감소"
NORMAL, LACK, PARTIAL = "보통", "데이터 부족", "진행 중/일부"


# ---------------------------------------------------------------- 데이터 준비
@dataclass
class Series:
    """회원 한 명의 한 지표. t는 1970년부터의 시간(hour)."""
    t: np.ndarray
    gain: np.ndarray      # G(t)
    covered: np.ndarray   # C(t)
    lengths: np.ndarray   # 이웃한 기록 사이의 간격


@dataclass
class Dataset:
    rec: pd.DataFrame              # taken_at, member(연결 반영 이름), name(원래 이름), 지표들
    times: pd.DatetimeIndex        # 스냅샷 시각(오름차순)
    members: list[str]
    series: dict[str, dict[str, Series]]
    resets: list[tuple[pd.Timestamp, pd.Timestamp]]  # 동맹 전체의 누적값이 함께 줄어든 구간
    warnings: list[str] = field(default_factory=list)

    @property
    def start(self) -> pd.Timestamp:
        return self.times[0]

    @property
    def end(self) -> pd.Timestamp:
        return self.times[-1]

    def latest(self) -> pd.DataFrame:
        return self.rec[self.rec["taken_at"] == self.end]

    def info_at(self, when: pd.Timestamp) -> pd.DataFrame:
        """그 시각까지의 마지막 기록에 적힌 문벌·세력치 등(회원 이름이 색인)."""
        known = self.rec[self.rec["taken_at"] <= when]
        return known.drop_duplicates("member", keep="last").set_index("member")


def hours(ts) -> np.ndarray | float:
    if isinstance(ts, pd.Timestamp):
        return (ts - pd.Timestamp(0)).total_seconds() / 3600
    return ((pd.DatetimeIndex(ts) - pd.Timestamp(0)).total_seconds() / 3600).to_numpy()


def apply_links(rec: pd.DataFrame, links: pd.DataFrame | None) -> tuple[pd.Series, list[str]]:
    """확인된 닉네임 변경을 반영한 회원 이름. 옛 이름은 효력 시각 이전 기록에만 적용한다."""
    member = rec["name"].astype(object).copy()
    if links is None or links.empty:
        return member, []
    table: dict[str, list[tuple[pd.Timestamp, str]]] = {}
    for row in links.sort_values("effective_at").itertuples():
        table.setdefault(row.old_name, []).append((row.effective_at, row.new_name))

    def resolve(name: str, when: pd.Timestamp) -> str:
        after = when
        while True:  # A→B→C처럼 이어진 변경. 효력 시각이 항상 커지므로 반드시 끝난다.
            step = next(((t, new) for t, new in table.get(name, []) if t > after), None)
            if step is None:
                return name
            after, name = step

    mask = rec["name"].isin(table)
    member[mask] = [resolve(n, t) for n, t in zip(rec.loc[mask, "name"], rec.loc[mask, "taken_at"])]
    # 같은 스냅샷에 두 이름이 함께 있으면 서로 다른 사람이므로 그 연결은 쓰지 않는다.
    clash = pd.DataFrame({"m": member, "t": rec["taken_at"]}).duplicated(keep=False)
    notes = []
    if clash.any():
        bad = sorted(set(member[clash]))
        revert = member.isin(bad)
        member[revert] = rec.loc[revert, "name"]
        notes.append("같은 시각에 두 닉네임이 함께 있어 연결을 적용하지 않았습니다: " + ", ".join(bad))
    return member, notes


def find_common_drops(rec: pd.DataFrame, column: str, share: float = 0.5, min_people: int = 5):
    """이웃한 두 스냅샷에 모두 있는 사람 중 절반 이상의 값이 함께 줄어든 구간."""
    ordered = rec.sort_values(["member", "taken_at"], kind="stable")
    prev = ordered.groupby("member", sort=False)[[column, "taken_at"]].shift()
    times = np.sort(rec["taken_at"].unique())
    before = dict(zip(times[1:], times[:-1]))
    pair = pd.DataFrame({"t0": prev["taken_at"], "t1": ordered["taken_at"],
                         "a": prev[column], "b": ordered[column]}).dropna()
    pair = pair[(pair["a"] > 0) & (pair["t0"] == pair["t1"].map(before))]
    if pair.empty:
        return []
    stat = pair.assign(drop=pair["b"] < pair["a"]).groupby(["t0", "t1"])["drop"].agg(["mean", "size"])
    stat = stat[(stat["mean"] >= share) & (stat["size"] >= min_people)]
    return [(pd.Timestamp(a), pd.Timestamp(b)) for a, b in stat.index]


def _make_series(t: np.ndarray, v: np.ndarray, resets: list[tuple[float, float]]) -> Series:
    diff, length = np.diff(v), np.diff(t)
    bad = diff < 0
    for i in np.flatnonzero(bad):
        # 한 스냅샷만 잘못된 경우, 되돌아오는 구간이 가짜 급증이 되지 않게 함께 뺀다.
        if i + 2 < len(v) and v[i + 2] >= v[i]:
            bad[i + 1] = True   # 잠깐 작아졌다가 회복
        elif i >= 1 and v[i + 1] >= v[i - 1]:
            bad[i - 1] = True   # 잠깐 커졌다가 회복
    for a, b in resets:
        bad |= (t[:-1] <= a) & (t[1:] >= b)
    gain = np.concatenate([[0.0], np.cumsum(np.where(bad, 0, diff))])
    covered = np.concatenate([[0.0], np.cumsum(np.where(bad, 0, length))])
    return Series(t, gain, covered, length)


def build_dataset(rec: pd.DataFrame, links: pd.DataFrame | None = None) -> Dataset:
    """rec: taken_at, name, guild, 누적/이번 주/세력치 열을 가진 표(순서 무관)."""
    rec = rec.sort_values(["taken_at", "name"], kind="stable").reset_index(drop=True)
    member, notes = apply_links(rec, links)
    rec = rec.assign(member=member)
    rec["guild"] = rec["guild"].fillna(schema.NO_GUILD)
    resets = sorted({pair for c in schema.METRICS.values() for pair in find_common_drops(rec, c)})
    reset_hours = [(hours(a), hours(b)) for a, b in resets]

    ordered = rec.sort_values(["member", "taken_at"], kind="stable")
    names = ordered["member"].to_numpy(dtype=object)
    t = hours(ordered["taken_at"])
    cuts = np.flatnonzero(names[1:] != names[:-1]) + 1
    bounds = list(zip([0, *cuts], [*cuts, len(names)]))
    members = [names[a] for a, _ in bounds]
    series = {}
    for metric, column in schema.METRICS.items():
        v = ordered[column].to_numpy(dtype=float)
        series[metric] = {names[a]: _make_series(t[a:b], v[a:b], reset_hours) for a, b in bounds}
    return Dataset(rec, pd.DatetimeIndex(np.sort(rec["taken_at"].unique())), members, series, resets, notes)


# ---------------------------------------------------------------- 기간 묶음
@dataclass(frozen=True)
class Period:
    start: pd.Timestamp       # 조회 범위로 잘린 뒤의 시작
    end: pd.Timestamp
    full_start: pd.Timestamp  # 잘리기 전 묶음 전체
    full_end: pd.Timestamp
    label: str
    kind: str = UNTAGGED      # 확정된 꼬리표

    @property
    def hours(self) -> float:
        return (self.end - self.start).total_seconds() / 3600

    @property
    def full_hours(self) -> float:
        return (self.full_end - self.full_start).total_seconds() / 3600


def span_label(a: pd.Timestamp, b: pd.Timestamp) -> str:
    if a == a.normalize() and b == b.normalize():
        last = b - pd.Timedelta(days=1)
        return f"{a:%m/%d}" if last <= a else f"{a:%m/%d}~{last:%m/%d}"
    return f"{a:%m/%d %H:%M}~{b:%H:%M}" if a.date() == b.date() else f"{a:%m/%d %H:%M}~{b:%m/%d %H:%M}"


def make_period(a, b, label: str | None = None, kind: str = UNTAGGED) -> Period:
    a, b = pd.Timestamp(a), pd.Timestamp(b)
    if b <= a:
        raise ValueError("끝 시각이 시작 시각보다 뒤여야 합니다.")
    return Period(a, b, a, b, label or span_label(a, b), kind)


def tag_of(tags: pd.DataFrame | None, a, b):
    """구간 전체가 들어가는 꼬리표 행. 없으면 None."""
    if tags is None or tags.empty:
        return None
    hit = tags[(tags["start_at"] <= a) & (tags["end_at"] >= b)]
    return None if hit.empty else hit.iloc[0]


def interval_periods(times: pd.DatetimeIndex, tags: pd.DataFrame | None = None, merge_ops: bool = False) -> list[Period]:
    """연속한 두 스냅샷 사이의 모든 구간. merge_ops면 한 작계로 묶은 구간들을 하나로 합친다."""
    result: list[Period] = []
    last_tag = None
    for a, b in zip(times[:-1], times[1:]):
        tag = tag_of(tags, a, b)
        kind = tag["kind"] if tag is not None else UNTAGGED
        if merge_ops and kind == OP and last_tag == tag["id"]:
            start = result.pop().start
        else:
            start = a
        label = span_label(start, b)
        if kind:
            label += f" · {tag['name'] or KIND_LABEL[kind]}"
        result.append(make_period(start, b, label, kind))
        last_tag = tag["id"] if tag is not None else None
    return result


def grid_periods(data_start, data_end, unit: str, n: int, start, end, *,
                 align: str = "midnight", week_reset: tuple[int, int] = (0, 0)) -> list[Period]:
    """달력 묶음. 조회 범위 앞쪽(평소값 계산용)까지 같은 간격으로 만든다.

    unit: hour | day | week | month | whole.  align: midnight(자정 기준) | range(조회 시작 시각 기준)
    """
    data_start, data_end = pd.Timestamp(data_start), pd.Timestamp(data_end)
    start, end = pd.Timestamp(start), pd.Timestamp(end)
    stop = max(end, data_end)
    if n < 1:
        raise ValueError("N은 1 이상이어야 합니다.")
    if unit == "month":
        first = min(data_start, start).normalize().replace(day=1)
        edges = list(pd.date_range(first, stop + pd.DateOffset(months=1), freq="MS"))
    else:
        if unit == "week":
            weekday, hour = week_reset
            anchor = start.normalize() - pd.Timedelta(days=start.weekday() - weekday) + pd.Timedelta(hours=hour)
            step = pd.Timedelta(weeks=n)
        elif unit == "whole":
            anchor, step = start, end - start
            stop = end
        else:
            anchor = start if align == "range" else start.normalize()
            step = pd.Timedelta(hours=n) if unit == "hour" else pd.Timedelta(days=n)
        first = anchor - math.ceil(max((anchor - min(data_start, start)) / step, 0)) * step
        count = math.ceil((stop - first) / step)
        if count > MAX_BUCKETS:
            raise ValueError("묶음이 너무 많습니다. 단위를 크게 하거나 범위를 줄이세요.")
        edges = [first + step * i for i in range(count + 1)]
    return [make_period(a, b) for a, b in zip(edges[:-1], edges[1:])]


def clip_periods(grid: list[Period], start, end) -> list[tuple[int, Period]]:
    """조회 범위와 겹치는 묶음만 (grid에서의 위치, 범위로 자른 묶음)으로 돌려준다."""
    start, end = pd.Timestamp(start), pd.Timestamp(end)
    return [(i, replace(p, start=max(p.start, start), end=min(p.end, end)))
            for i, p in enumerate(grid) if p.start < end and p.end > start]


def is_partial(ds: Dataset, p: Period) -> bool:
    """조회 범위나 데이터 범위에 걸려 다 차지 않은 묶음인가."""
    seen = (min(p.end, ds.end) - max(p.start, ds.start)).total_seconds() / 3600
    return seen < FULL_RATIO * p.full_hours


# ---------------------------------------------------------------- 수급량 행렬
@dataclass
class Rates:
    """행 = 회원(ds.members 순), 열 = 묶음."""
    gain: np.ndarray       # 관측된 시간 동안의 수급량. 관측이 없으면 NaN
    covered: np.ndarray    # 관측 시간
    rate: np.ndarray       # 시간당 수급량
    estimated: np.ndarray  # 경계에 스냅샷이 없어 보간한 값인가
    gap: np.ndarray        # 묶음과 겹치는 가장 긴 업로드 간격(시간)


def compute_rates(ds: Dataset, metric: str, periods: list[Period], members: list[str] | None = None) -> Rates:
    members = ds.members if members is None else members
    a = hours([p.start for p in periods])
    b = hours([p.end for p in periods])
    shape = (len(members), len(periods))
    gain, covered = np.zeros(shape), np.zeros(shape)
    estimated, gap = np.zeros(shape, dtype=bool), np.zeros(shape)
    tolerance = 1 / 60
    for row, name in enumerate(members):
        s = ds.series[metric][name]
        if len(s.t) < 2 or not periods:
            continue
        # np.interp는 범위 밖에서 끝값을 유지한다. 차이가 0이 되므로 외삽이 일어나지 않는다.
        gain[row] = np.interp(b, s.t, s.gain) - np.interp(a, s.t, s.gain)
        covered[row] = np.interp(b, s.t, s.covered) - np.interp(a, s.t, s.covered)
        lo = np.clip(np.searchsorted(s.t, a + tolerance, "right") - 1, 0, len(s.lengths) - 1)
        hi = np.clip(np.searchsorted(s.t, b - tolerance, "left") - 1, 0, len(s.lengths) - 1)
        hi = np.maximum(hi, lo)
        pairs = np.column_stack([lo, hi + 1]).ravel()
        gap[row] = np.maximum.reduceat(np.append(s.lengths, 0), pairs)[::2]
        for edge in (a, b):
            near = np.clip(np.searchsorted(s.t, edge), 1, len(s.t) - 1)
            distance = np.minimum(np.abs(s.t[near] - edge), np.abs(s.t[near - 1] - edge))
            estimated[row] |= (distance > tolerance) & (edge > s.t[0]) & (edge < s.t[-1])
    none = covered <= 1e-9
    gain[none] = np.nan
    with np.errstate(divide="ignore", invalid="ignore"):
        rate = np.where(none, np.nan, gain / covered)
    return Rates(gain, covered, rate, estimated & ~none, np.where(none, np.nan, gap))


# ---------------------------------------------------------------- 평소값으로 쓸 묶음 고르기
@dataclass(frozen=True)
class Params:
    z: float = 3.5            # 민감도. 작을수록 많이 잡는다
    min_change_pct: float = 30  # 최소 변화량: 동맹의 평소 시간당 중앙값의 몇 %
    max_history: int = 12     # 평소값에 쓰는 지난 묶음 수
    min_history: int = 4      # 이보다 적으면 '데이터 부족'


@dataclass
class GridFacts:
    """묶음마다 한 번만 계산해 두는 값. 판정을 여러 묶음에 반복할 때 속도를 위해 미리 만든다."""
    length: np.ndarray   # 시간
    middle: np.ndarray   # 가운데 시각(0~24시)
    end: np.ndarray
    full: np.ndarray     # 다 찬 묶음인가
    kind: np.ndarray


def grid_facts(ds: Dataset, grid: list[Period]) -> GridFacts:
    a, b = hours([p.full_start for p in grid]), hours([p.full_end for p in grid])
    first, last = hours([p.start for p in grid]), hours([p.end for p in grid])
    seen = np.minimum(last, hours(ds.end)) - np.maximum(first, hours(ds.start))
    return GridFacts(b - a, (a + b) / 2 % 24, last, seen >= FULL_RATIO * (b - a),
                     np.array([p.kind for p in grid], dtype=object))


def choose_baseline(facts: GridFacts, target: int, params: Params) -> tuple[list[int], str]:
    """target보다 앞선 묶음 중 비슷한 조건의 것을 최근 순으로 고른다. (위치 목록, 설명)

    긴 구간은 쉬는 시간이 섞여 평균이 낮아지고, 새벽과 저녁은 원래 활동량이 다르다.
    그래서 종류 → 길이 → 시간대가 비슷한 구간부터 쓰고, 모자라면 조건을 하나씩 푼다.
    """
    length, kind = facts.length[target], facts.kind[target]
    past = np.flatnonzero(facts.full[:target])
    prefix = ""
    if kind:
        same = past[facts.kind[past] == kind]
        if len(same) >= params.min_history:
            past, prefix = same, f"같은 종류({KIND_LABEL[kind]}) · "
        else:
            prefix = f"{KIND_LABEL[kind]} 기록이 모자라 전체 구간과 비교 · "

    ratio = facts.length[past] / length
    away = np.abs(facts.middle[past] - facts.middle[target])
    close_length = (ratio >= 0.4) & (ratio <= 2.5)
    close_time = np.minimum(away, 24 - away) <= 3
    varied = bool((np.abs(ratio - 1) > 0.2).any())
    in_day = length < 20
    tiers = []
    if in_day:
        tiers.append((close_length & close_time, ("비슷한 길이 · " if varied else "") + "비슷한 시간대"))
    if varied or in_day:
        tiers.append((close_length, "비슷한 길이(시간대는 다름)" if in_day else "비슷한 길이"))
    tiers.append((np.ones(len(past), dtype=bool), "길이·시간대가 다른 구간 포함(참고용)" if varied else "앞선 같은 길이 묶음"))
    for mask, text in tiers:
        chosen = past[mask]
        if len(chosen) >= params.min_history:
            break
    chosen = chosen[-params.max_history:]
    return [int(i) for i in chosen], f"{prefix}{text} {len(chosen)}개"


# ---------------------------------------------------------------- 급증/급감 판정
def nanmedian(x: np.ndarray, axis=None):
    with warnings.catch_warnings():  # 기록이 전혀 없는 회원은 NaN으로 남긴다
        warnings.simplefilter("ignore", RuntimeWarning)
        return np.nanmedian(x, axis=axis)


def robust_sigma(history: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """행마다 (중앙값, 강건한 표준편차). MAD가 0이면 평균절대편차로 대신한다."""
    med = nanmedian(history, axis=1)
    dev = np.abs(history - med[:, None])
    mad = nanmedian(dev, axis=1)
    count = np.maximum(np.isfinite(dev).sum(axis=1), 1)
    mean_dev = np.nansum(dev, axis=1) / count
    return med, np.where(mad > 0, 1.4826 * mad, 1.2533 * mean_dev)


@dataclass
class Judgement:
    table: pd.DataFrame     # 회원별 결과(색인 = 회원)
    basis: str              # 무엇과 비교했는지
    ally_change: float      # 동맹의 평소 대비 변화율 중앙값(%)
    min_change: float       # 적용된 최소 변화량(시간당)


def judge(ds: Dataset, grid: list[Period], rates: Rates, target: int, params: Params,
          view: Period | None = None, view_rates: Rates | None = None, facts: GridFacts | None = None) -> Judgement:
    """grid[target] 묶음에서 회원별 급증/급감을 판정한다.

    두 기준을 모두 넘어야 급증/급감이다.
    (a) 본인: 본인의 지난 묶음들의 중앙값에서 강건 z로 얼마나 벗어났는가
    (b) 동맹: '평소 대비 배율'이 같은 묶음의 다른 사람들과 비교해 얼마나 벗어났는가
    view/view_rates: 조회 범위로 잘린 묶음을 보여줄 때(판정 없이 수치만).
    facts: 같은 grid로 여러 번 판정할 때 grid_facts()를 한 번만 계산해 넘긴다.
    """
    period = view or grid[target]
    partial = is_partial(ds, period)
    if view_rates is not None:
        now = view_rates
        y, cov, gain, gap, est = (getattr(now, f)[:, 0] for f in ("rate", "covered", "gain", "gap", "estimated"))
    else:
        y, cov, gain, gap, est = (getattr(rates, f)[:, target] for f in ("rate", "covered", "gain", "gap", "estimated"))
    base, basis = choose_baseline(facts or grid_facts(ds, grid), target, params)

    length = np.array([grid[i].full_hours for i in base], dtype=float)
    history = rates.rate[:, base].astype(float)
    usable = (rates.covered[:, base] >= MIN_COVERAGE * length) & (rates.gap[:, base] <= RESOLUTION_SLACK * length)
    history[~usable] = np.nan
    n = np.isfinite(history).sum(axis=1)
    if base:
        # 제곱근 눈금: 원래 눈금에서는 0까지 떨어져도 z가 -(중앙값/편차)를 넘지 못해 급감을 놓친다.
        # 제곱근을 쓰면 활동이 많은 사람일수록 편차가 커지는 현상도 줄어든다.
        root, sigma = robust_sigma(np.sqrt(history))
        med = nanmedian(history, axis=1)
    else:
        med = root = sigma = np.full(len(y), np.nan)

    enough_time = cov >= MIN_COVERAGE * period.full_hours
    fine = gap <= RESOLUTION_SLACK * period.full_hours
    long_enough = period.full_hours >= MIN_JUDGE_HOURS
    ok = np.isfinite(y) & enough_time & fine & (n >= params.min_history) & long_enough & (not partial)

    # 최소 변화량: 활동이 적은 사람의 작은 숫자가 큰 비율로 잡히지 않게 한다.
    typical = med[np.isfinite(med) & (med > 0)]
    if not len(typical):
        typical = y[np.isfinite(y) & (y > 0)]
    floor = float(np.median(typical)) * params.min_change_pct / 100 if len(typical) else 0.0

    # 기록이 몇 개 안 될 때 MAD가 우연히 작아지는 것을 막는 하한들
    with np.errstate(all="ignore"):
        relative = (sigma / root)[ok & (root > 0)]
        common = float(np.median(relative)) if len(relative) else 0.0
        sigma = np.maximum.reduce([sigma, 0.075 * root, common * root, np.full(len(y), 0.38 * math.sqrt(floor))])
        z_self = np.where(ok & (sigma > 0), (np.sqrt(y) - root) / sigma, np.nan)
        change = np.where(med > 0, (y / med - 1) * 100, np.nan)

    active = ok & ((med > 0) | (y > 0))
    z_ally, expected = np.full(len(y), np.nan), np.full(len(y), np.nan)
    ally_change = float("nan")
    if active.sum() >= MIN_PEERS and floor > 0:
        ratio = np.log((y[active] + floor) / (med[active] + floor))
        center = float(np.median(ratio))
        spread = max(1.4826 * float(np.median(np.abs(ratio - center))), 0.12)
        z_ally[active] = (ratio - center) / spread
        expected[active] = np.maximum((med[active] + floor) * np.exp(center) - floor, 0)
        moved = change[active & np.isfinite(change)]
        ally_change = float(np.median(moved)) if len(moved) else float("nan")

    verdict = np.where(ok, NORMAL, LACK).astype(object)
    peers = np.isfinite(z_ally)
    verdict[active & ~peers] = LACK
    with np.errstate(invalid="ignore"):
        for sign, both, everyone, relative_only in ((1, SURGE, ALL_UP, REL_UP), (-1, DROP, ALL_DOWN, REL_DOWN)):
            by_self = peers & (sign * z_self >= params.z) & (sign * (y - med) >= floor)
            by_ally = peers & (sign * z_ally >= params.z) & (sign * (y - expected) >= floor)
            verdict[by_self & by_ally] = both
            verdict[by_self & ~by_ally] = everyone
            verdict[~by_self & by_ally] = relative_only
    if partial:
        verdict[:] = PARTIAL

    note = np.full(len(y), "", dtype=object)
    note[n < params.min_history] = [f"비교할 지난 기록 {k}개(최소 {params.min_history}개)" for k in n[n < params.min_history]]
    note[active & ~peers] = f"비교할 수 있는 동맹원이 {MIN_PEERS}명 미만"
    note[~fine] = "업로드 간격이 묶음보다 길어 판정 불가"
    note[~enough_time] = "관측 시간이 절반 미만(신규·이탈 또는 누적값 감소로 제외된 구간)"
    if not long_enough:
        note[:] = "10분 미만의 짧은 구간이라 판정하지 않음"
    if partial:
        note[:] = "묶음이 다 차지 않아 판정하지 않음"

    table = pd.DataFrame({
        "gain": gain, "rate": y, "usual": med, "change": change, "history": n,
        "z_self": z_self, "z_ally": z_ally, "verdict": verdict, "covered": cov,
        "estimated": est, "coarse": ~fine & np.isfinite(y), "note": note,
    }, index=pd.Index(ds.members, name="member"))
    return Judgement(table[np.isfinite(y)], basis, ally_change, floor)


def fmt_num(x: float) -> str:
    if x is None or not np.isfinite(x):
        return "-"
    size = abs(x)
    if size >= 1e8:
        return f"{x / 1e8:.2f}억"
    if size >= 1e4:
        return f"{x / 1e4:.1f}만"
    return f"{x:,.0f}" if size >= 10 or x == 0 else f"{x:.1f}"


def fmt_pct(x: float) -> str:
    return "-" if x is None or not np.isfinite(x) else f"{x:+.0f}%"


def reason(row, ally_change: float) -> str:
    """판정 이유를 숫자로 적는다."""
    if row["verdict"] in (LACK, PARTIAL):
        return f"시간당 {fmt_num(row['rate'])}. {row['note']}"
    usual = f"평소 시간당 {fmt_num(row['usual'])}(지난 {row['history']}개 중앙값)"
    changed = f", {fmt_pct(row['change'])}" if np.isfinite(row["change"]) else ""
    z = f"z 본인 {row['z_self']:.1f}" if np.isfinite(row["z_self"]) else "평소와 이번 모두 0"
    if np.isfinite(row["z_ally"]):
        z += f" / 동맹 {row['z_ally']:.1f}"
    return f"{usual} → 이번 {fmt_num(row['rate'])}{changed}. 동맹 중앙값 변화 {fmt_pct(ally_change)}. {z}"


# ---------------------------------------------------------------- 하루 중 시간대 분포
def hour_profile(ds: Dataset, metric: str, start, end, slot: int = 3, members: list[str] | None = None) -> pd.DataFrame:
    """조회 범위를 하루 중 시간대로 접어 시간당 수급량을 구한다.

    trusted: 관측 시간 중 '업로드 간격이 시간대 폭 이하'였던 비율. 낮으면 값이 뭉개져 있다.
    """
    start, end = max(pd.Timestamp(start), ds.start), min(pd.Timestamp(end), ds.end)
    members = ds.members if members is None else members
    columns = ["slot", "label", "rate", "trusted"]
    if end <= start:
        return pd.DataFrame(columns=columns)
    grid = grid_periods(start, end, "hour", slot, start, end)
    pieces = [p for _, p in clip_periods(grid, start, end)]
    r = compute_rates(ds, metric, pieces, members)
    slots = np.array([p.full_start.hour // slot for p in pieces])
    rows = []
    for s in range(math.ceil(24 / slot)):
        pick = slots == s
        cov = r.covered[:, pick]
        total = cov.sum()
        good = cov[r.gap[:, pick] <= slot * RESOLUTION_SLACK].sum()
        rows.append({
            "slot": s, "label": f"{s * slot:02d}~{min((s + 1) * slot, 24):02d}시",
            "rate": np.nansum(r.gain[:, pick]) / total if total > 0 else np.nan,
            "trusted": good / total if total > 0 else np.nan,
        })
    return pd.DataFrame(rows, columns=columns)


def typical_gap(times: pd.DatetimeIndex) -> float:
    """업로드 간격의 중앙값(시간)."""
    return float(np.median(np.diff(hours(times)))) if len(times) > 1 else float("nan")


def coarse_share(times: pd.DatetimeIndex, start, end, bucket_hours: float) -> float:
    """조회 범위 중 업로드 간격이 묶음보다 긴 시간의 비율(0~1)."""
    a, b = max(hours(pd.Timestamp(start)), hours(times[0])), min(hours(pd.Timestamp(end)), hours(times[-1]))
    if b <= a:
        return 0.0
    t = hours(times)
    overlap = np.clip(np.minimum(t[1:], b) - np.maximum(t[:-1], a), 0, None)
    return float(overlap[np.diff(t) > bucket_hours * RESOLUTION_SLACK].sum() / (b - a))
