"""요약 화면: 지금 상태와 눈에 띄는 사람."""
from __future__ import annotations

import pandas as pd
import plotly.graph_objects as go
import streamlit as st

from .. import analysis as an
from .. import events as ev
from .. import schema
from ..clock import fmt, fmt_hours
from .common import (Bundle, guild_order, judge_target, md, palette, remember, scope_controls, show_chart, show_table, style)


@st.cache_data(max_entries=10, show_spinner="특이사항을 찾는 중…")
def cached_events(data_key, stop_hours: float, power_pct: float, _ds) -> pd.DataFrame:
    return ev.find_events(_ds, stop_hours, power_pct)


@st.cache_data(max_entries=10, show_spinner=False)
def cached_idle(data_key, stop_hours: float, _ds) -> pd.DataFrame:
    return ev.current_idle(_ds, stop_hours)


@st.cache_data(max_entries=5, show_spinner=False)
def cached_candidates(data_key, _ds) -> pd.DataFrame:
    return ev.rename_candidates(_ds)


def render(bundle: Bundle) -> None:
    if bundle.ds is None:
        st.info("아직 올라온 파일이 없습니다. 위의 '업로드·관리'에서 게임에서 받은 CSV를 올려 주세요.")
        return
    ds = bundle.ds
    for text in ds.warnings:
        st.warning(md(text))
    latest = ds.latest()
    if len(ds.times) == 1:
        top = st.columns(3)
        top[0].metric("최신 스냅샷", f"{ds.end:%m/%d %H:%M}")
        top[1].metric("인원", f"{len(latest)}명")
        top[2].metric("올라온 파일", "1개")
        st.info("파일이 하나뿐이라 증감은 계산할 수 없습니다. 하나만 더 올리면 수급량이, "
                "대여섯 개가 쌓이면 급증·급감 판정이 나옵니다.")
        current_status(ds)
        return

    before = ds.rec[ds.rec["taken_at"] == ds.times[-2]]
    top = st.columns(4)
    top[0].metric("최신 스냅샷", f"{ds.end:%m/%d %H:%M}")
    top[1].metric("인원", f"{len(latest)}명", f"{len(latest) - len(before):+d}명" if len(latest) != len(before) else None)
    top[2].metric("올라온 파일", f"{len(ds.times)}개")
    gap = an.typical_gap(ds.times)
    top[3].metric("업로드 간격(중앙값)", f"{gap * 60:.0f}분" if gap < 2 else fmt_hours(gap))

    week_reset_notice(bundle)
    scope = scope_controls(bundle)
    if scope is None:
        return
    table = judge_target(bundle, scope, scope.metric)
    keep = scope.keep(table.index, table["guild"].to_dict())
    basis_caption(scope, table)
    view = table.loc[keep]
    groups = [("🔺 급증", an.SURGE), ("🔻 급감", an.DROP)]
    for title, verdict in groups:
        rows = view[view["verdict"] == verdict]
        rows = rows.reindex(rows["z_self"].abs().sort_values(ascending=False).index)
        st.subheader(f"{title} {len(rows)}명")
        if rows.empty:
            st.caption(empty_text(view))
        else:
            show_table(pd.DataFrame({"회원": rows.index, "문벌": rows["guild"], "변화 %": rows["change"],
                                     "이유": rows["reason"]}), f"{verdict}_{scope.metric}", verdict)
    weaker = view[view["verdict"].isin([an.REL_UP, an.REL_DOWN, an.ALL_UP, an.ALL_DOWN])]
    if len(weaker):
        with st.expander(f"한 가지 기준만 넘은 사람 {len(weaker)}명"):
            st.caption("'동맹 전체 증가/감소'는 본인 평소와는 다르지만 다른 사람들도 함께 변한 경우, "
                       "'동맹 대비 증가/감소'는 다른 사람들과는 다르게 움직였지만 본인의 평소 변동 범위 안인 경우입니다.")
            show_table(pd.DataFrame({"회원": weaker.index, "문벌": weaker["guild"], "판정": weaker["verdict"],
                                     "이유": weaker["reason"]}))

    st.divider()
    left, right = st.columns(2)
    stop_hours = left.slider("몇 시간 이상 멈추면 '활동 중단'으로 볼까요?", 6, 240, step=6, key=remember("s_stop", 48))
    power_pct = right.slider("세력치가 한 구간에 몇 % 넘게 변하면 알릴까요?", 3, 50, key=remember("s_power", 10))
    guild_of = latest.set_index("member")["guild"].to_dict()
    idle = cached_idle(bundle.key, stop_hours, ds)
    idle = idle[idle["member"].isin(scope.keep(idle["member"], guild_of))]
    never = idle[~idle["active_before"].astype(bool)]
    idle = idle[idle["active_before"].astype(bool)]
    st.subheader(f"⏸️ 활동 중단 {len(idle)}명")
    if idle.empty:
        st.caption("해당하는 사람이 없습니다.")
    else:
        show_table(pd.DataFrame({
            "회원": idle["member"], "문벌": idle["guild"], "멈춘 시각": idle["start"],
            "멈춘 기간": idle["hours"].map(fmt_hours),
            "이유": "공헌·전공·협공·기부 누적값이 모두 그대로",
        }), "활동중단")
    if len(never):
        with st.expander(f"올라온 자료에서 활동이 한 번도 없었던 사람 {len(never)}명"):
            show_table(pd.DataFrame({"회원": never["member"], "문벌": never["guild"], "처음 기록": never["start"],
                                     "기간": never["hours"].map(fmt_hours)}), "계속미활동")

    events = cached_events(bundle.key, stop_hours, power_pct, ds)
    events = events[(events["time"] >= scope.start) & (events["time"] <= scope.end)]
    if scope.filtered:
        guild_then = dict(zip(events["member"], events["guild"]))
        events = events[events["member"].isin(scope.keep(events["member"], guild_then))]
    st.subheader(f"📌 조회 범위의 특이사항 {len(events)}건")
    if len(events):
        kinds = st.multiselect("종류", sorted(events["type"].unique()), key="event_kinds", placeholder="전체")
        rows = events[events["type"].isin(kinds)] if kinds else events
        show_table(pd.DataFrame({"시각": rows["time"], "종류": rows["type"], "회원": rows["member"],
                                 "문벌": rows["guild"], "내용": rows["detail"]}), "특이사항")
    else:
        st.caption("신규·이탈·문벌 변경·데이터 이상 등이 없습니다.")
    candidates = cached_candidates(bundle.key, ds)
    if len(candidates):
        st.info(f"닉네임을 바꾼 것으로 보이는 후보가 {len(candidates)}건 있습니다. '업로드·관리 → 닉네임 연결'에서 확인해 주세요.")
    with st.expander(f"최신 현황 ({fmt(ds.end)})"):
        current_status(ds)


def basis_caption(scope, table: pd.DataFrame) -> None:
    a = table.attrs
    st.caption(f"**{md(scope.view.label)}** · {scope.metric} · 평소값: {md(a['basis'])} · "
               f"동맹 중앙값 변화 {an.fmt_pct(a['ally_change'])} · 최소 변화량 시간당 {an.fmt_num(a['min_change'])}"
               + (" · 경계는 보간한 **추정값**" if table["estimated"].any() else ""))


def empty_text(view: pd.DataFrame) -> str:
    if len(view) and view["verdict"].isin([an.LACK, an.PARTIAL]).all():
        return "판정하지 않았습니다: " + view["note"].mode().iat[0]
    return "해당하는 사람이 없습니다."


def week_reset_notice(bundle: Bundle) -> None:
    check = ev.check_week_reset(bundle.ds, *bundle.week_reset)
    wrong = check[~check["matches"].astype(bool)] if len(check) else check
    if len(wrong):
        last = wrong.iloc[-1]
        st.warning(f"주간 초기화 설정이 실제 데이터와 맞지 않는 것 같습니다. '이번 주' 값이 여러 명에게서 함께 줄어든 때는 "
                   f"{fmt(last['start'])} ~ {fmt(last['end'])} 사이입니다. '업로드·관리 → 설정'에서 고칠 수 있습니다.")


def current_status(ds: an.Dataset) -> None:
    """스냅샷 하나로 알 수 있는 것: 순위, 문벌 분포, 이번 주 0인 사람."""
    latest = ds.latest()
    counts = latest["guild"].value_counts()
    counts = counts.reindex(sorted(counts.index, key=guild_order))
    fig = go.Figure(go.Bar(x=counts.index, y=counts.values, text=counts.values, textposition="outside",
                           marker={"color": palette()[0], "cornerradius": 4}, hovertemplate="%{x}: %{y}명<extra></extra>",
                           width=0.5, cliponaxis=False))
    left, right = st.columns([2, 3])
    with left:
        show_chart(style(fig, "문벌별 인원", height=280), "status_guild")
    with right:
        st.markdown("**이번 주 수급이 0인 사람**")
        zero = {m: latest[latest[c] == 0] for m, c in schema.METRIC_WEEK.items()}
        for column, (metric, rows) in zip(st.columns(4), zero.items()):
            column.metric(metric, f"{len(rows)}명")
        pick = st.radio("명단 보기", ["공헌", "전공", "협공", "기부"], horizontal=True, key="zero_metric")
        rows = zero[pick].sort_values("contrib_total", ascending=False)
        show_table(pd.DataFrame({"회원": rows["member"], "문벌": rows["guild"], "세력치": rows["power"]}),
                   f"이번주_{pick}_0", height=180)
    metric = st.radio("순위 기준", list(schema.METRICS), horizontal=True, key="status_metric")
    total, week = schema.METRICS[metric], schema.METRIC_WEEK[metric]
    ranked = latest.sort_values(total, ascending=False).reset_index(drop=True)
    show_table(pd.DataFrame({"순위": ranked.index + 1, "회원": ranked["member"], "문벌": ranked["guild"],
                             f"{metric}총량": ranked[total], f"{metric} 이번 주": ranked[week], "세력치": ranked["power"]}),
               f"현황_{metric}")
