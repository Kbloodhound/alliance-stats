"""개인 상세 화면: 한 사람 또는 여러 사람의 추이."""
from __future__ import annotations

import numpy as np
import pandas as pd
import plotly.graph_objects as go
import streamlit as st

from .. import analysis as an
from .. import schema
from .common import (Bundle, md, muted, palette, scope_controls, show_chart, show_table, shown_rates, step_trace, style,
                     verdict_history)
from .periods import hours_section, need_two
from .summary import cached_events

MAX_PEOPLE = 6


def _colors(chosen: list[str]) -> dict[str, str]:
    """한 번 정한 색은 다른 사람을 빼도 바뀌지 않게 한다."""
    slots = {m: s for m, s in st.session_state.get("_slots", {}).items() if m in chosen}
    for m in chosen:
        if m not in slots:
            slots[m] = min(set(range(MAX_PEOPLE)) - set(slots.values()))
    st.session_state["_slots"] = slots
    return {m: palette()[s] for m, s in slots.items()}


def render(bundle: Bundle) -> None:
    if not need_two(bundle):
        return
    scope = scope_controls(bundle)
    if scope is None:
        return
    ds = bundle.ds
    info = ds.info_at(ds.end)
    guild_of = info["guild"].to_dict()
    active = set(ds.latest()["member"])
    options = sorted(scope.keep(ds.members, guild_of), key=lambda m: (m not in active, m))
    kept = [m for m in st.session_state.get("s_people", []) if m in ds.members]
    options = kept + [m for m in options if m not in kept]
    if not options:
        st.info("필터에 맞는 회원이 없습니다.")
        return
    if "s_people" in st.session_state:
        st.session_state["s_people"] = kept
    chosen = st.multiselect(f"회원 (최대 {MAX_PEOPLE}명, 이름을 입력해 찾기)", options, key="s_people", max_selections=MAX_PEOPLE,
                            placeholder="회원을 고르세요",
                            format_func=lambda m: f"{m} · {guild_of[m]}" + ("" if m in active else " (이탈)"))
    if not chosen:
        st.info("위에서 회원을 한 명 이상 고르세요. 여러 명을 고르면 겹쳐서 비교합니다.")
        return
    colors = _colors(chosen)
    if len(chosen) == 1:
        me = info.loc[chosen[0]]
        top = st.columns(4)
        top[0].metric("문벌", me["guild"])
        top[1].metric("세력치", f"{me['power']:,.0f}")
        top[2].metric("공헌총량", an.fmt_num(me["contrib_total"]))
        top[3].metric("전공총량", an.fmt_num(me["merit_total"]))

    periods = [p for _, p in scope.shown]
    by_hour = st.radio("그래프 값", ["시간당", "묶음 수급량"], horizontal=True, key="s_value",
                       help="묶음 길이가 서로 다르면 '시간당'으로 비교하는 것이 맞습니다.") == "시간당"
    same_guild = {guild_of[m] for m in chosen}
    rows, charts = {}, st.columns(2)
    for k, metric in enumerate(schema.METRICS):
        r = shown_rates(bundle, scope, metric)
        values = r.rate if by_hour else r.gain
        unit = "시간당" if by_hour else "수급량"
        fig = go.Figure()
        ally = an.nanmedian(values, axis=0)
        fig.add_trace(step_trace(periods, ally, "동맹 중앙값", muted(), "dash", unit))
        if len(same_guild) == 1:
            name = next(iter(same_guild))
            mates = [i for i, m in enumerate(ds.members) if guild_of[m] == name]
            guild_mid = an.nanmedian(values[mates], axis=0)
            fig.add_trace(step_trace(periods, guild_mid, f"{name} 중앙값", muted(), "dot", unit))
        flags = verdict_history(bundle, scope, metric)
        position = {i: j for j, (i, _) in enumerate(scope.shown)}
        for m in chosen:
            i = ds.members.index(m)
            fig.add_trace(step_trace(periods, values[i], m, colors[m], None, unit))
            for verdict, symbol in ((an.SURGE, "triangle-up"), (an.DROP, "triangle-down")):
                hit = flags[(flags["member"] == m) & (flags["verdict"] == verdict)]["index"].map(position)
                if len(hit):
                    fig.add_scatter(x=[periods[j].start + (periods[j].end - periods[j].start) / 2 for j in hit],
                                    y=[values[i, j] for j in hit], mode="markers", showlegend=False,
                                    marker={"symbol": symbol, "size": 12, "color": colors[m], "line": {"width": 2, "color": "white"}},
                                    text=[periods[j].label for j in hit], hovertemplate="%{text}: " + verdict + "<extra></extra>")
            hits = flags[flags["member"] == m].assign(j=lambda f: f["index"].map(position)).set_index("j")["verdict"]
            rows[(m, metric)] = (r.gain[i], r.rate[i], r.estimated[i], hits, ally)
        with charts[k % 2]:
            show_chart(style(fig, f"{metric} {unit}", unit), f"member_{metric}")
    st.caption("▲ 급증, ▼ 급감 판정. 회색 점선은 중앙값입니다. 선이 끊긴 곳은 기록이 없거나 누적값이 줄어 제외한 구간입니다."
               + (" 판정 표시는 최근 200개 묶음까지만 계산합니다." if len(periods) > 200 else ""))

    st.subheader("묶음별 표")
    table = []
    for m in chosen:
        for j in range(len(periods) - 1, -1, -1):
            if not any(np.isfinite(rows[(m, x)][0][j]) for x in schema.METRICS):
                continue
            line = {"회원": m, "묶음": periods[j].label}
            for metric in schema.METRICS:
                line[f"{metric} 수급량"] = rows[(m, metric)][0][j]
            gain, rate, est, hits, ally = rows[(m, scope.metric)]
            mid = ally[j] if by_hour else ally[j] / periods[j].hours
            line[f"{scope.metric} 시간당"] = rate[j]
            line["동맹 중앙값(시간당)"] = mid
            line["판정"] = " / ".join(f"{x} {rows[(m, x)][3][j]}" for x in schema.METRICS if j in rows[(m, x)][3].index)
            line["비고"] = " · ".join(t for t, on in (("추정", est[j]), ("진행 중/일부", an.is_partial(ds, periods[j]))) if on)
            table.append(line)
    show_table(pd.DataFrame(table), "개인상세", height=380)

    hours_section(bundle, scope, [(m, colors[m]) for m in chosen])

    events = cached_events(bundle.key, st.session_state.get("s_stop", 48), st.session_state.get("s_power", 10), ds)
    events = events[events["member"].isin(chosen)]
    st.subheader(f"이 회원의 특이사항 {len(events)}건 (전체 기간)")
    if len(events):
        show_table(pd.DataFrame({"시각": events["time"], "종류": events["type"], "회원": events["member"], "내용": events["detail"]}),
                   "개인_특이사항")
    names = ds.rec[ds.rec["member"].isin(chosen)].groupby("member")["name"].unique()
    for m, used in names.items():
        if len(used) > 1:
            st.caption(f"{md(m)}: 연결된 닉네임 {md(' → '.join(used))}")
