"""여러 화면이 함께 쓰는 것: 데이터 불러오기(캐시), 기간 선택 도구, 표·그래프 도우미."""
from __future__ import annotations

import html
import re
import threading
from dataclasses import dataclass
from datetime import datetime, time, timedelta

import numpy as np
import pandas as pd
import plotly.graph_objects as go
import streamlit as st

from .. import analysis as an
from .. import schema
from ..clock import WEEKDAYS, fmt, fmt_hours
from ..config import Config, on_streamlit_cloud
from ..export import to_csv_bytes
from ..storage import Storage

# 스냅샷 분석에 쓰는 열만 읽는다. 나머지 열은 DB와 원본 파일에 그대로 보존된다.
LOAD_COLUMNS = ["name", "guild", "state", "alliance_rank", *schema.WEEKLY.values(), *schema.TOTALS.values(), "power"]


def keep_state() -> None:
    """다른 화면에 다녀와도 기간·필터 선택이 남게 한다(위젯이 안 그려지면 값이 지워지는 것을 막음)."""
    for key in list(st.session_state):
        if str(key).startswith("s_"):
            st.session_state[key] = st.session_state[key]


def remember(key: str, default) -> str:
    """위젯의 기본값을 session_state에 넣고 key를 돌려준다(기본값 인자와 섞어 쓰면 경고가 난다)."""
    st.session_state.setdefault(key, default)
    return key


# ---------------------------------------------------------------- 데이터 불러오기
@st.cache_resource(show_spinner="데이터베이스에 연결하는 중…")
def open_storage(url: str) -> Storage:
    return Storage(url)


@dataclass
class Bundle:
    storage: Storage
    config: Config
    version: str
    snaps: pd.DataFrame
    tags: pd.DataFrame
    links: pd.DataFrame
    settings: dict
    ds: an.Dataset | None

    @property
    def week_reset(self) -> tuple[int, int]:
        return (int(self.settings.get("week_reset_weekday", self.config.week_reset_weekday)),
                int(self.settings.get("week_reset_hour", self.config.week_reset_hour)))

    @property
    def op_minutes(self) -> tuple[float, float]:
        return float(self.settings.get("op_min", 30)), float(self.settings.get("op_max", 120))

    @property
    def key(self) -> tuple[str, str]:
        return self.config.database_url, self.version


@st.cache_resource
def _frame_cache(url: str) -> tuple[dict, threading.Lock]:
    """스냅샷 번호 → 회원 기록. 저장된 내용은 바뀌지 않으므로 새 파일만 더 읽으면 된다."""
    return {}, threading.Lock()


@st.cache_resource(max_entries=3, show_spinner="기록을 불러오는 중…")
def _load(url: str, version: str, _storage: Storage):
    snaps = _storage.list_snapshots()
    tags, links = _storage.list_tags(), _storage.list_links()
    if snaps.empty:
        return snaps, tags, links, None
    cache, lock = _frame_cache(url)
    with lock:
        wanted = [int(i) for i in snaps["id"]]
        missing = [i for i in wanted if i not in cache]
        if missing:
            for snapshot_id, part in _storage.load_records(missing, LOAD_COLUMNS).groupby("snapshot_id"):
                cache[int(snapshot_id)] = part
        for old in set(cache) - set(wanted):
            del cache[old]
        records = pd.concat([cache[i] for i in wanted], ignore_index=True)
    times = snaps.set_index("id")["taken_at"]
    records["taken_at"] = records["snapshot_id"].map(times)
    return snaps, tags, links, an.build_dataset(records, links)


def load_bundle(storage: Storage, config: Config) -> Bundle:
    version = storage.version()  # 업로드·삭제·복구마다 바뀌므로 캐시가 바로 갱신된다
    snaps, tags, links, ds = _load(config.database_url, version, storage)
    return Bundle(storage, config, version, snaps, tags, links, storage.get_settings(), ds)


def show_storage_notice(storage: Storage) -> None:
    if not storage.is_sqlite:
        return
    if on_streamlit_cloud():
        st.warning("⚠️ 임시 저장소(SQLite)로 동작 중입니다. 앱이 재시작하면 올린 데이터가 사라질 수 있습니다. "
                   "계속 쓰려면 README의 'PostgreSQL 연결'을 따라 하세요.")
    else:
        st.caption("💾 이 컴퓨터의 SQLite 파일에 저장 중입니다. 이대로 클라우드에 배포하면 재시작할 때 데이터가 사라질 수 있습니다.")


def hide_builtin_download() -> None:
    """표에 기본으로 달린 CSV 단추는 수식 방지 처리를 거치지 않으므로 숨긴다. 아래의 받기 단추를 쓰게 한다."""
    st.html("""<style>
      [data-testid="stElementToolbarButton"]:has([aria-label*="CSV" i]) {display: none;}
      [data-testid="stMainBlockContainer"] {padding-top: 2.5rem;}
    </style>""")


def md(text) -> str:
    """닉네임처럼 남이 적은 글자를 st.markdown 계열에 넣을 때 서식·HTML로 해석되지 않게 한다."""
    return re.sub(r"([\\`*_{}\[\]()#+\-.!|<>~:$&])", r"\\\1", str(text).replace("\n", " "))


def plot_text(text) -> str:
    """Plotly는 <b>, <a> 같은 태그를 해석하므로 글자 그대로 보이게 바꾼다."""
    return html.escape(str(text), quote=False)


# ---------------------------------------------------------------- 공통 기간 선택
RANGES = ["최근 24시간", "최근 3일", "최근 7일", "최근 30일", "이번 주", "이번 달", "전체", "날짜·시각 직접 지정", "스냅샷 두 개 선택"]
UNITS = {"업로드 구간 그대로": "interval", "N시간": "hour", "N일": "day", "주": "week", "월": "month", "범위 전체를 하나로": "whole"}


@dataclass
class Scope:
    start: pd.Timestamp
    end: pd.Timestamp
    unit: str
    metric: str
    grid: list[an.Period]
    shown: list[tuple[int, an.Period]]  # 조회 범위 안의 묶음
    target: int                         # grid에서의 위치
    view: an.Period                     # 범위로 잘린 판정 대상 묶음
    compare: an.Period | None
    params: an.Params
    guilds: list[str]
    name: str
    key: tuple

    def keep(self, members, guild_of: dict) -> list[str]:
        """문벌·이름 필터를 통과한 회원."""
        word = self.name.strip().lower()
        return [m for m in members if (not self.guilds or guild_of.get(m) in self.guilds) and word in m.lower()]

    @property
    def filtered(self) -> bool:
        return bool(self.guilds or self.name.strip())


def moment_input(label: str, key: str, default: pd.Timestamp) -> pd.Timestamp:
    left, right = st.columns([3, 2])
    st.session_state.setdefault(f"s_{key}_d", default.date())
    st.session_state.setdefault(f"s_{key}_t", time(default.hour, default.minute))
    day = left.date_input(f"{label} 날짜", key=f"s_{key}_d")
    clock = right.time_input(f"{label} 시각", key=f"s_{key}_t", step=600)
    return pd.Timestamp(datetime.combine(day, clock))


def _range(bundle: Bundle) -> tuple[pd.Timestamp, pd.Timestamp]:
    ds = bundle.ds
    choice = st.selectbox("조회 범위", RANGES, key=remember("s_range", RANGES[2]),
                          help="'최근'과 '이번'은 지금이 아니라 마지막 업로드 시각을 기준으로 합니다.")
    last = ds.end
    recent = {"최근 24시간": 1, "최근 3일": 3, "최근 7일": 7, "최근 30일": 30}
    if choice in recent:
        return last - timedelta(days=recent[choice]), last
    if choice == "이번 주":
        weekday, hour = bundle.week_reset
        shifted = last - timedelta(hours=hour)
        begin = shifted.normalize() - timedelta(days=(shifted.weekday() - weekday) % 7) + timedelta(hours=hour)
        return begin, begin + timedelta(days=7)
    if choice == "이번 달":
        begin = last.normalize().replace(day=1)
        return begin, begin + pd.DateOffset(months=1)
    if choice == "전체":
        return ds.start, last
    if choice == "스냅샷 두 개 선택":
        options = list(ds.times)
        for key, fallback in (("s_snap_a", options[max(len(options) - 10, 0)]), ("s_snap_b", options[-1])):
            if st.session_state.get(key) not in options:
                st.session_state[key] = fallback
        a, b = st.columns(2)
        first = a.selectbox("시작 스냅샷", options, key="s_snap_a", format_func=fmt)
        second = b.selectbox("끝 스냅샷", options, key="s_snap_b", format_func=fmt)
        return min(first, second), max(first, second)
    return (moment_input("시작", "from", last - timedelta(days=7)),
            moment_input("끝", "to", last.ceil("10min")))


def scope_controls(bundle: Bundle) -> Scope | None:
    """모든 분석 화면이 함께 쓰는 기간·단위·비교·필터 선택. 분석할 수 없으면 안내하고 None."""
    ds = bundle.ds
    with st.container(border=True):
        left, middle, right = st.columns([3, 3, 2])
        with left:
            start, end = _range(bundle)
        with middle:
            unit_name = st.selectbox("묶음 단위", list(UNITS), key="s_unit")
            unit = UNITS[unit_name]
            n, align, merge = 1, "midnight", True
            if unit == "hour":
                n = st.number_input("몇 시간씩 묶을까요?", 1, 24 * 60, key=remember("s_n_hour", 6))
            elif unit == "day":
                n = st.number_input("며칠씩 묶을까요?", 1, 366, key=remember("s_n_day", 1))
            elif unit == "interval":
                merge = st.checkbox("한 작계로 묶은 구간은 합쳐서 보기", key=remember("s_merge", True))
            if unit in ("hour", "day"):
                align = "range" if st.radio("묶음 시작", ["자정 기준", "조회 시작 시각 기준"], horizontal=True,
                                            key="s_align") == "조회 시작 시각 기준" else "midnight"
        with right:
            metric = st.selectbox("지표", list(schema.METRICS), key=remember("s_metric", "전공"))
        if end <= start:
            st.error("끝 시각이 시작 시각보다 뒤여야 합니다.")
            return None
        if end <= ds.start or start >= ds.end:
            st.warning(f"조회 범위에 데이터가 없습니다. 데이터는 {fmt(ds.start)}부터 {fmt(ds.end)}까지 있습니다.")
            return None
        try:
            grid = (an.interval_periods(ds.times, bundle.tags, merge) if unit == "interval" else
                    an.grid_periods(ds.start, ds.end, unit, int(n), start, end, align=align, week_reset=bundle.week_reset))
        except ValueError as exc:
            st.error(str(exc))
            return None
        # 데이터가 전혀 없는 묶음(범위 밖)은 뺀다. 외삽하지 않는다.
        shown = [(i, p) for i, p in an.clip_periods(grid, start, end) if p.end > ds.start and p.start < ds.end]
        if not shown:
            st.warning("조회 범위에 볼 수 있는 구간이 없습니다.")
            return None
        key = (unit, int(n), align, merge, str(start), str(end), bundle.week_reset)
        partial = {i: an.is_partial(ds, p) for i, p in shown}
        order = [i for i, _ in reversed(shown)]
        default = next((k for k, i in enumerate(order) if not partial[i]), 0)
        views = dict(shown)
        target = st.selectbox(
            "살펴볼 묶음", order, index=default, key=f"target_{hash((bundle.version, key))}",
            format_func=lambda i: views[i].label + (" (진행 중/일부)" if partial[i] else ""),
            help="급증·급감 명단과 순위는 이 묶음을 기준으로 합니다. 처음에는 다 찬 묶음 중 가장 최근 것이 선택됩니다.")
        with st.expander("비교 대상 · 민감도 · 필터"):
            how = st.radio("증감 비교 대상", ["직전 묶음", "직접 지정한 기간"], horizontal=True, key="s_compare",
                           help="'비교 대비' 열에 쓰입니다. 급증/급감 판정은 항상 본인의 지난 여러 묶음과 비교합니다.")
            compare = grid[target - 1] if target else None
            if how == "직접 지정한 기간":
                a = moment_input("비교 시작", "cmp_a", max(ds.start, start - (end - start)))
                b = moment_input("비교 끝", "cmp_b", start if start > ds.start else ds.end)
                if b <= a:
                    st.error("비교 기간의 끝 시각이 시작 시각보다 뒤여야 합니다.")
                    compare = None
                else:
                    compare = an.make_period(a, b)
            c1, c2 = st.columns(2)
            z = c1.slider("민감도 기준 z (작을수록 많이 잡음)", 2.0, 6.0, step=0.1, key=remember("s_z", 3.5))
            floor = c1.slider("최소 변화량 (동맹 평소 중앙값의 %)", 0, 200, step=5, key=remember("s_floor", 30),
                              help="활동이 적은 사람의 작은 숫자 변화가 큰 비율로 잡히는 것을 막습니다.")
            hist = c2.slider("평소값에 쓸 지난 묶음 수(최대)", 4, 40, key=remember("s_hist", 12))
            least = c2.slider("판정에 필요한 지난 묶음 수(최소)", 3, 12, key=remember("s_least", 4))
            names = sorted(ds.latest()["guild"].unique(), key=guild_order)
            if "s_guilds" in st.session_state:
                st.session_state["s_guilds"] = [g for g in st.session_state["s_guilds"] if g in names]
            guilds = c1.multiselect("문벌", names, key="s_guilds", placeholder="전체")
            name = c2.text_input("이름에 들어 있는 글자", key="s_name")

    view = views[target]
    _notices(ds, unit, shown, view)
    return Scope(start, end, unit, metric, grid, shown, target, view, compare,
                 an.Params(z, floor, max(hist, least), least), guilds, name, key)


def _notices(ds: an.Dataset, unit: str, shown, view: an.Period) -> None:
    if unit not in ("interval", "whole"):
        size = view.full_hours
        share = an.coarse_share(ds.times, shown[0][1].start, shown[-1][1].end, size)
        if share > 0.02:
            st.warning(f"묶음 단위({fmt_hours(size)})가 실제 업로드 간격보다 잘아서, 조회 범위의 {share * 100:.0f}%는 "
                       "앞뒤 스냅샷 사이를 똑같이 나눈 값입니다. 그 부분의 값은 믿지 말고, 판정도 하지 않습니다.")
    if an.is_partial(ds, view):
        st.info("선택한 묶음은 아직 다 차지 않았거나 범위에 걸려 잘렸습니다(진행 중/일부). 수치만 보여주고 급증/급감은 판정하지 않습니다.")


# ---------------------------------------------------------------- 캐시된 계산
@st.cache_data(max_entries=40, show_spinner=False)
def _rates(data_key, metric: str, grid_key, _ds, _periods) -> an.Rates:
    return an.compute_rates(_ds, metric, _periods)


def grid_rates(bundle: Bundle, scope: Scope, metric: str) -> an.Rates:
    return _rates(bundle.key, metric, ("grid", scope.key), bundle.ds, scope.grid)


def shown_rates(bundle: Bundle, scope: Scope, metric: str) -> an.Rates:
    return _rates(bundle.key, metric, ("shown", scope.key), bundle.ds, [p for _, p in scope.shown])


@st.cache_data(max_entries=20, show_spinner="판정하는 중…")
def _verdicts(data_key, metric, grid_key, params, limit, _ds, _grid, _rates_, _shown) -> pd.DataFrame:
    result = {}
    facts = an.grid_facts(_ds, _grid)
    for i, p in _shown[-limit:]:
        if an.is_partial(_ds, p):
            continue
        verdict = an.judge(_ds, _grid, _rates_, i, params, facts=facts).table["verdict"]
        result[i] = verdict[verdict.isin([an.SURGE, an.DROP])]
    rows = [(m, i, v) for i, s in result.items() for m, v in s.items()]
    return pd.DataFrame(rows, columns=["member", "index", "verdict"])


def verdict_history(bundle: Bundle, scope: Scope, metric: str, limit: int = 200) -> pd.DataFrame:
    """조회 범위의 묶음마다 급증/급감이었던 회원. 최근 limit개 묶음까지만 계산한다."""
    return _verdicts(bundle.key, metric, scope.key, scope.params, limit, bundle.ds, scope.grid,
                     grid_rates(bundle, scope, metric), scope.shown)


def judge_target(bundle: Bundle, scope: Scope, metric: str) -> pd.DataFrame:
    """선택한 묶음의 판정표에 문벌, 순위, 비교 기간, 이유를 붙인다."""
    ds = bundle.ds
    clipped = scope.view.start != scope.view.full_start or scope.view.end != scope.view.full_end
    j = an.judge(ds, scope.grid, grid_rates(bundle, scope, metric), scope.target, scope.params, scope.view,
                 an.compute_rates(ds, metric, [scope.view]) if clipped else None)
    table = j.table
    info = ds.info_at(min(scope.view.end, ds.end))
    table["guild"] = info["guild"].reindex(table.index)
    table["power"] = info["power"].reindex(table.index)
    table["rank"] = table["rate"].rank(ascending=False, method="min").astype(int)
    table["prev"] = np.nan
    if scope.compare is not None:
        prev = pd.Series(an.compute_rates(ds, metric, [scope.compare]).rate[:, 0], index=ds.members)
        table["prev"] = prev.reindex(table.index)
    with np.errstate(all="ignore"):
        table["prev_change"] = np.where(table["prev"] > 0, (table["rate"] / table["prev"] - 1) * 100, np.nan)
    table["reason"] = [an.reason(r, j.ally_change) for r in table.to_dict("records")]
    table.attrs = {"basis": j.basis, "ally_change": j.ally_change, "min_change": j.min_change}
    return table


# ---------------------------------------------------------------- 표와 그래프
NUMBER = st.column_config.NumberColumn


def show_table(frame: pd.DataFrame, filename: str | None = None, key: str | None = None, height: int | None = None) -> None:
    """표와 (안전한) CSV 내려받기 단추."""
    config = {}
    for column in frame.columns:
        if "%" in str(column):
            config[column] = NUMBER(format="%.0f%%")
        elif str(column).startswith("z"):
            config[column] = NUMBER(format="%.1f")
        elif pd.api.types.is_datetime64_any_dtype(frame[column]):
            config[column] = st.column_config.DatetimeColumn(format="YYYY-MM-DD HH:mm")
        elif pd.api.types.is_numeric_dtype(frame[column]) and not pd.api.types.is_bool_dtype(frame[column]):
            config[column] = NUMBER(format="localized")
    shown = frame.copy()
    for column in shown.select_dtypes("float").columns:
        if "%" not in str(column) and not str(column).startswith("z"):
            shown[column] = shown[column].round(0 if shown[column].abs().max() >= 100 else 1)
    st.dataframe(shown, hide_index=True, width="stretch", column_config=config,
                 **({"height": height} if height else {}))
    if filename:
        st.download_button("⬇️ 이 표를 CSV로 받기", to_csv_bytes(frame), f"{filename}.csv", "text/csv", key=f"dl_{key or filename}")


LIGHT = ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2", "#ec4647"]
DARK = ["#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b", "#0aac23", "#9887ef", "#eb6263"]
GUILD_SLOTS = ["선발대", "일군단", "이군단", "삼군단"]


def is_dark() -> bool:
    theme = getattr(st.context, "theme", None)
    return getattr(theme, "type", None) == "dark"


def palette() -> list[str]:
    return DARK if is_dark() else LIGHT


def muted() -> str:
    return "#9c9c9c" if is_dark() else "#666666"


def guild_order(name: str) -> tuple:
    if name == schema.NO_GUILD:
        return (2, 0, name)
    return (0, GUILD_SLOTS.index(name), name) if name in GUILD_SLOTS else (1, 0, name)


def guild_colors(names) -> dict[str, str]:
    """문벌마다 늘 같은 색. 색이 모자라면 회색으로 둔다(색을 돌려쓰지 않는다)."""
    others = sorted(n for n in names if n not in GUILD_SLOTS and n != schema.NO_GUILD)
    slots = GUILD_SLOTS + others
    return {n: palette()[slots.index(n)] if n in slots and slots.index(n) < 8 else muted() for n in names}


def style(fig: go.Figure, title: str, y_title: str = "", height: int = 320) -> go.Figure:
    fig.update_layout(
        title={"text": title, "font": {"size": 15}}, height=height, margin={"l": 8, "r": 8, "t": 44, "b": 8},
        hovermode="closest", legend={"orientation": "h", "y": -0.2, "title": None},
        yaxis={"title": y_title, "rangemode": "tozero", "tickformat": ",", "automargin": True},
        xaxis={"title": None, "tickformatstops": [
            {"dtickrange": [None, 86399999], "value": "%m/%d %H:%M"}, {"dtickrange": [86400000, "M1"], "value": "%m/%d"},
            {"dtickrange": ["M1", None], "value": "%Y-%m"}]},
    )
    return fig


def show_chart(fig: go.Figure, key: str) -> None:
    st.plotly_chart(fig, width="stretch", key=key, config={"displayModeBar": False})


def step_trace(periods: list[an.Period], values, name: str, color: str, dash: str | None = None, unit: str = "시간당") -> go.Scatter:
    """묶음마다 값이 하나인 계단 그래프. 길이가 다른 구간도 실제 길이대로 보인다."""
    x, y, text = [], [], []
    for p, v in zip(periods, values):
        if x and x[-1] != p.start:  # 이어지지 않는 묶음 사이는 끊는다
            x.append(p.start), y.append(None), text.append("")
        x += [p.start, p.end]
        y += [v, v]
        label = f"{p.label}: {unit} {an.fmt_num(v)}"
        text += [plot_text(label)] * 2
    return go.Scatter(x=x, y=y, name=plot_text(name), mode="lines", line={"color": color, "width": 2, "dash": dash},
                      text=text, hovertemplate="%{text}<extra>%{fullData.name}</extra>", connectgaps=False)


def flash(message: str, kind: str = "success") -> None:
    """화면을 새로 그린 뒤에도 남아 있어야 하는 알림."""
    st.session_state.setdefault("_flash", []).append((kind, message))


def show_flash() -> None:
    for kind, message in st.session_state.pop("_flash", []):
        getattr(st, kind)(message)


def reset_text(week_reset: tuple[int, int]) -> str:
    return f"{WEEKDAYS[week_reset[0]]}요일 {week_reset[1]:02d}:00"
