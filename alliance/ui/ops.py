"""작계 화면: 구간에 꼬리표를 달고, 확정된 작계의 참여를 본다. 꼬리표는 선택 사항이다."""
from __future__ import annotations

import pandas as pd
import streamlit as st

from .. import analysis as an
from .. import events as ev
from ..clock import fmt
from . import access
from .common import Bundle, flash, md, scope_controls, show_flash, show_table
from .periods import need_two


def render(bundle: Bundle) -> None:
    if not need_two(bundle):
        return
    show_flash()
    st.caption("꼬리표를 달지 않아도 모든 구간이 똑같이 분석됩니다. 작계만 따로 보고 싶을 때 구간에 꼬리표를 다세요.")
    scope = scope_controls(bundle)
    if scope is None:
        return
    participation(bundle, scope)
    st.divider()
    if access.gate("upload", bundle.config):
        tagging(bundle, scope)


def participation(bundle: Bundle, scope) -> None:
    ds = bundle.ds
    st.subheader("작계 참여 현황")
    summary, people = ev.participation(ds, bundle.tags, scope.start, scope.end)
    if summary.empty:
        st.info("조회 범위에 확정된 작계가 없습니다. 아래에서 구간을 골라 '작계'로 지정하면 참여율이 나옵니다.")
        return
    newest = summary.iloc[::-1]
    show_table(pd.DataFrame({
        "작계": newest["label"], "시작": newest["start"], "끝": newest["end"], "인원": newest["people"], "참여": newest["joined"],
        "참여율 %": newest["joined"] / newest["people"].clip(lower=1) * 100,
        "수급 0(미참여 추정)": newest["people"] - newest["joined"], "전공 합계": newest["merit"], "공헌 합계": newest["contrib"],
    }), "작계목록")

    st.markdown("**작계 하나 자세히 보기**")
    periods = [an.make_period(r.start, r.end, r.label, an.OP) for r in summary.itertuples()][::-1]
    pick = st.selectbox("작계", range(len(periods)), format_func=lambda i: periods[i].label, key="op_pick")
    detail = pd.DataFrame({"회원": ds.members})
    detail["문벌"] = ds.info_at(periods[pick].end)["guild"].reindex(ds.members).to_numpy()
    for metric in ("전공", "공헌"):
        gain = pd.Series(an.compute_rates(ds, metric, [periods[pick]]).gain[:, 0])
        detail[metric] = gain
        detail[f"{metric} 순위"] = gain.rank(ascending=False, method="min")
    detail = detail.dropna(subset=["전공", "공헌"], how="all")
    detail = detail[detail["회원"].isin(scope.keep(detail["회원"], dict(zip(detail["회원"], detail["문벌"]))))]
    detail["참여"] = ["참여" if a > 0 or b > 0 else "수급 0(미참여 추정)" for a, b in zip(detail["전공"], detail["공헌"])]
    if st.checkbox("수급 0인 사람만 보기", key="op_zero"):
        detail = detail[detail["참여"] != "참여"]
    show_table(detail.sort_values("전공", ascending=False), "작계상세", height=360)

    st.markdown("**개인별 참여율과 활동 유형**")
    st.caption("전공과 공헌이 모두 0이면 미참여로 '추정'합니다. 유형은 확정된 '작계'와 '작계 사이' 구간이 모두 있을 때만 나옵니다.")
    people = people.loc[scope.keep(people.index, people["guild"].to_dict())]
    styles = sorted(people["style"].unique())
    chosen = st.multiselect("유형", styles, key="op_style", placeholder="전체")
    if chosen:
        people = people[people["style"].isin(chosen)]
    people = people.sort_values(["op_share", "op_merit"], ascending=False)
    show_table(pd.DataFrame({
        "회원": people.index, "문벌": people["guild"], "유형": people["style"], "작계 수": people["ops"], "참여 수": people["joined"],
        "작계 참여율 %": people["op_share"], "작계 시간당 전공": people["op_merit"], "작계 시간당 공헌": people["op_contrib"],
        "작계 사이 활동률 %": people["between_share"], "작계 사이 시간당 전공": people["between_merit"],
        "작계 사이 시간당 공헌": people["between_contrib"],
    }), "작계참여율", height=360)
    st.caption("한 사람의 작계별 추이는 '개인 상세'에서 묶음 단위를 '업로드 구간 그대로'로 두고 보세요.")


def tagging(bundle: Bundle, scope) -> None:
    ds = bundle.ds
    st.subheader("구간 꼬리표 달기")
    low, high = bundle.op_minutes
    table = ev.suggest_tags(ds, bundle.tags, low, high)
    table = table[(table["end"] > scope.start) & (table["start"] < scope.end)].reset_index(drop=True)

    st.markdown("**① 연속한 구간을 묶어 하나로 지정**")
    points = [t for t in ds.times if scope.start <= t <= scope.end]
    if len(points) < 2:
        st.info("조회 범위에 스냅샷이 2개 이상 있어야 합니다.")
        return
    with st.form("tag_range"):
        a, b = st.columns(2)
        first = a.selectbox("시작 스냅샷", points, index=len(points) - 2, format_func=fmt)
        last = b.selectbox("끝 스냅샷", points, index=len(points) - 1, format_func=fmt)
        kind = a.selectbox("꼬리표", [an.OP, an.BETWEEN, an.UNTAGGED], format_func=lambda k: an.KIND_LABEL[k] + ("" if k else "으로 되돌리기"))
        name = b.text_input("이름(선택)", max_chars=40, placeholder="예: 저녁 공성")
        if st.form_submit_button("적용", type="primary"):
            if last <= first:
                st.error("끝 스냅샷이 시작 스냅샷보다 뒤여야 합니다.")
            else:
                bundle.storage.set_tag(first, last, kind, name)
                flash(f"{fmt(first)} ~ {fmt(last)}: {an.KIND_LABEL[kind]}(으)로 바꿨습니다.")
                st.rerun()

    st.markdown("**② 자동 추정을 보고 한꺼번에 확정**")
    st.caption(f"자동 추정은 제안일 뿐이며 확정하기 전에는 분석에 쓰이지 않습니다. 구간 길이({low:.0f}~{high:.0f}분)와 "
               "동맹 전체의 시간당 전공 수급량으로 추정합니다. '꼬리표'와 '이름' 칸을 직접 고칠 수도 있습니다.")
    labels = {**an.KIND_LABEL}
    backwards = {v: k for k, v in labels.items()}
    use = st.checkbox("미지정 구간에 자동 추정값을 채워서 보기", key="use_suggestion")
    newest = table.iloc[::-1].reset_index(drop=True)
    filled = [k or (g if use else "") for k, g in zip(newest["kind"], newest["suggestion"])]
    editor = pd.DataFrame({
        "구간": [an.span_label(a, b) for a, b in zip(newest["start"], newest["end"])],
        "꼬리표": [labels[k] for k in filled], "이름": newest["name"],
        "자동 추정": [labels[g] if g else "판단 어려움" for g in newest["suggestion"]], "추정 근거": newest["why"],
    })
    edited = st.data_editor(
        editor, hide_index=True, width="stretch", height=420, disabled=["구간", "자동 추정", "추정 근거"],
        key=f"tag_editor_{hash((bundle.version, scope.key, use))}",
        column_config={"꼬리표": st.column_config.SelectboxColumn(options=list(backwards), required=True)})
    changes = []
    for i, row in edited.iterrows():
        kind, name = backwards[row["꼬리표"]], str(row["이름"] or "")
        if kind != newest.at[i, "kind"] or (kind and name != newest.at[i, "name"]):
            changes.append((newest.at[i, "start"], newest.at[i, "end"], kind, name))
    if st.button(f"바뀐 구간 {len(changes)}개 확정", disabled=not changes, type="primary"):
        bundle.storage.set_tags(changes)
        flash(f"구간 {len(changes)}개의 꼬리표를 저장했습니다.")
        st.rerun()
    if len(bundle.tags):
        st.caption(md(f"현재 저장된 꼬리표: 작계 {int((bundle.tags['kind'] == an.OP).sum())}개, "
                      f"작계 사이 {int((bundle.tags['kind'] == an.BETWEEN).sum())}개"))
