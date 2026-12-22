"""문벌별 비교 화면."""
from __future__ import annotations

import numpy as np
import pandas as pd
import plotly.graph_objects as go
import streamlit as st

from .. import analysis as an
from .common import (Bundle, guild_colors, guild_order, judge_target, scope_controls, show_chart, show_table, shown_rates,
                     step_trace, style)
from .periods import need_two
from .summary import basis_caption


def render(bundle: Bundle) -> None:
    if not need_two(bundle):
        return
    scope = scope_controls(bundle)
    if scope is None:
        return
    ds, metric = bundle.ds, scope.metric
    table = judge_target(bundle, scope, metric)
    basis_caption(scope, table)
    names = [g for g in sorted(table["guild"].dropna().unique(), key=guild_order) if not scope.guilds or g in scope.guilds]
    if not names:
        st.info("필터에 맞는 문벌이 없습니다.")
        return
    colors = guild_colors(names)
    rows = []
    for g in names:
        part = table[table["guild"] == g]
        rows.append({
            "문벌": g, "인원": len(part), "수급량 합계": part["gain"].sum(),
            "1인 시간당 평균": part["gain"].sum() / part["covered"].sum(), "1인 시간당 중앙값": part["rate"].median(),
            "수급 0": int((part["gain"] == 0).sum()), "활동 비율 %": (part["gain"] > 0).mean() * 100,
            "급증": int((part["verdict"] == an.SURGE).sum()), "급감": int((part["verdict"] == an.DROP).sum()),
            "평균 세력치": part["power"].mean(),
        })
    frame = pd.DataFrame(rows)
    fig = go.Figure(go.Bar(x=frame["문벌"], y=frame["1인 시간당 평균"], width=0.5,
                           text=[an.fmt_num(v) for v in frame["1인 시간당 평균"]], textposition="outside", cliponaxis=False,
                           marker={"color": [colors[g] for g in names], "cornerradius": 4},
                           hovertemplate="%{x}: 시간당 %{y:,.0f}<extra></extra>"))
    show_chart(style(fig, f"선택한 묶음의 1인 시간당 {metric}"), "guild_bar")
    show_table(frame, f"문벌비교_{metric}")

    periods = [p for _, p in scope.shown]
    r = shown_rates(bundle, scope, metric)
    guild_of = ds.info_at(ds.end)["guild"].reindex(ds.members).to_numpy()
    fig = go.Figure()
    for g in names:
        mask = guild_of == g
        covered = r.covered[mask].sum(axis=0)
        with np.errstate(all="ignore"):
            mean = np.where(covered > 0, np.nansum(r.gain[mask], axis=0) / covered, np.nan)
        fig.add_trace(step_trace(periods, mean, g, colors[g]))
    show_chart(style(fig, f"1인 시간당 {metric} 추이", "시간당", 380), "guild_trend")
    st.caption("추이는 지금 소속된 문벌 기준입니다. 문벌을 옮긴 사람의 지난 기록도 현재 문벌에 넣어 계산합니다.")
