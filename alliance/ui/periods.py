"""기간별 분석 화면: 선택한 묶음의 전원 표와, 묶음들의 흐름."""
from __future__ import annotations

import numpy as np
import pandas as pd
import plotly.graph_objects as go
import streamlit as st

from .. import analysis as an
from .common import (Bundle, judge_target, md, muted, palette, plot_text, remember, scope_controls, show_chart, show_table, shown_rates,
                     step_trace, style)
from .summary import basis_caption


def need_two(bundle: Bundle) -> bool:
    if bundle.ds is None:
        st.info("아직 올라온 파일이 없습니다. '업로드·관리'에서 CSV를 올려 주세요.")
    elif len(bundle.ds.times) < 2:
        st.info("비교하려면 서로 다른 시각의 파일이 2개 이상 필요합니다. 지금은 '요약'에서 현황만 볼 수 있습니다.")
    else:
        return True
    return False


def render(bundle: Bundle) -> None:
    if not need_two(bundle):
        return
    scope = scope_controls(bundle)
    if scope is None:
        return
    ds, metric = bundle.ds, scope.metric
    table = judge_target(bundle, scope, metric)
    view = table.loc[scope.keep(table.index, table["guild"].to_dict())].sort_values("rate", ascending=False)
    st.subheader("선택한 묶음의 순위와 판정")
    basis_caption(scope, table)
    counts = st.columns(4)
    counts[0].metric("대상", f"{len(view)}명")
    counts[1].metric("수급 0", f"{int((view['gain'] == 0).sum())}명")
    counts[2].metric("급증", f"{int((view['verdict'] == an.SURGE).sum())}명")
    counts[3].metric("급감", f"{int((view['verdict'] == an.DROP).sum())}명")
    choice = st.radio("보기", ["전체", "급증·급감", "수급 0", "판정 못 함"], horizontal=True, key="table_filter")
    masks = {"전체": slice(None), "급증·급감": view["verdict"].isin([an.SURGE, an.DROP]), "수급 0": view["gain"] == 0,
             "판정 못 함": view["verdict"].isin([an.LACK, an.PARTIAL])}
    rows = view[masks[choice]] if choice != "전체" else view
    compare = scope.compare.label if scope.compare else "없음"
    st.caption(f"'비교' 열의 기준: {md(compare)}. 순위는 필터와 상관없이 동맹 전체 기준입니다.")
    show_table(pd.DataFrame({
        "순위": rows["rank"], "회원": rows.index, "문벌": rows["guild"], "판정": rows["verdict"],
        "수급량": rows["gain"], "시간당": rows["rate"], "평소 시간당": rows["usual"], "평소 대비 %": rows["change"],
        "비교 시간당": rows["prev"], "비교 대비 %": rows["prev_change"], "z 본인": rows["z_self"], "z 동맹": rows["z_ally"],
        "추정": np.where(rows["estimated"], "추정", ""), "이유": rows["reason"],
    }), f"기간분석_{metric}", height=460)

    st.divider()
    st.subheader("묶음별 흐름")
    periods = [p for _, p in scope.shown]
    r = shown_rates(bundle, scope, metric)
    info = ds.info_at(ds.end)
    index = [ds.members.index(m) for m in scope.keep(ds.members, info["guild"].to_dict())]
    if not index:
        st.info("필터에 맞는 회원이 없습니다.")
        return
    median = an.nanmedian(r.rate[index], axis=0)
    fig = go.Figure(step_trace(periods, median, f"{metric} 중앙값", palette()[0]))
    title = "선택한 회원들의" if scope.filtered else "동맹의"
    show_chart(style(fig, f"{title} 시간당 {metric} 수급량 중앙값", "시간당"), "flow")

    how = st.radio("표에 보일 값", ["묶음 수급량", "시간당"], horizontal=True, key="matrix_value")
    values = r.gain if how == "묶음 수급량" else r.rate
    recent = list(range(len(periods)))[::-1][:60]
    if len(periods) > 60:
        st.caption(f"묶음 {len(periods)}개 중 최근 60개를 보여줍니다. 전부 보려면 묶음 단위를 키우세요.")
    # 해가 바뀌어 이름이 같은 열이 생기면 연도를 붙인다.
    labels = {}
    for j in recent:
        label = periods[j].label + (" ·일부" if an.is_partial(ds, periods[j]) else "") + (" ·추정" if r.estimated[:, j].any() else "")
        labels[j] = label if label not in labels.values() else f"{label} ({periods[j].start:%Y})"
    matrix = pd.DataFrame({"회원": [ds.members[i] for i in index], "문벌": info["guild"].reindex([ds.members[i] for i in index]).to_numpy(),
                           "합계": np.nansum(r.gain[index], axis=1),
                           **{labels[j]: values[index, j] for j in recent}})
    matrix = matrix[np.isfinite(r.gain[index]).any(axis=1)].sort_values("합계", ascending=False)
    show_table(matrix, f"묶음별_{metric}", height=420)

    st.divider()
    hours_section(bundle, scope, None)


def hours_section(bundle: Bundle, scope, members: list[tuple[str, str]] | None) -> None:
    """하루 중 언제 활동하는지. members는 (이름, 색) 목록이고, 없으면 동맹 전체."""
    ds = bundle.ds
    st.subheader("활동한 시간대 분포")
    slot = st.radio("시간대 폭", [1, 2, 3, 4, 6], horizontal=True, format_func=lambda h: f"{h}시간", key=remember("s_slot", 3))
    whole = an.hour_profile(ds, scope.metric, scope.start, scope.end, slot)
    fig = go.Figure()
    if members:
        for name, color in members:
            one = an.hour_profile(ds, scope.metric, scope.start, scope.end, slot, [name])
            fig.add_bar(x=one["label"], y=one["rate"], name=plot_text(name), marker={"color": color, "cornerradius": 4},
                        hovertemplate="%{x}: 시간당 %{y:,.0f}<extra>%{fullData.name}</extra>")
        fig.add_scatter(x=whole["label"], y=whole["rate"], name="동맹 1인 평균", mode="lines+markers",
                        line={"color": muted(), "dash": "dash", "width": 2}, hovertemplate="%{x}: 시간당 %{y:,.0f}<extra>동맹 평균</extra>")
    else:
        fig.add_bar(x=whole["label"], y=whole["rate"], marker={"color": palette()[0], "cornerradius": 4},
                    hovertemplate="%{x}: 시간당 %{y:,.0f}<extra></extra>")
    show_chart(style(fig, f"하루 중 시간대별 {scope.metric} (1인 시간당)", "시간당"), "hours")
    weak = whole[whole["trusted"] < 0.5]["label"].tolist()
    if weak:
        st.warning(f"업로드 간격이 {slot}시간보다 길어 값이 뭉개진 시간대: {md(', '.join(weak))}. "
                   "이 시간대의 높낮이는 믿지 마세요. 폭을 넓히거나 그 시간대에 더 자주 올리면 정확해집니다.")

