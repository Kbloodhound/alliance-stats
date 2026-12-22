"""업로드·관리 화면: 업로드, 파일 목록과 휴지통, 닉네임 연결, 설정."""
from __future__ import annotations

from datetime import datetime

import pandas as pd
import streamlit as st

from .. import events as ev
from .. import parsing
from ..clock import WEEKDAYS, fmt
from . import access
from .common import Bundle, flash, md, reset_text, show_flash, show_table
from .summary import cached_candidates


def render(bundle: Bundle) -> None:
    show_flash()
    section = st.radio("관리 메뉴", ["업로드", "파일 목록·휴지통", "닉네임 연결", "설정"], horizontal=True, key="admin_menu")
    role, view = {"업로드": ("upload", upload), "파일 목록·휴지통": ("admin", file_list),
                  "닉네임 연결": ("admin", name_links), "설정": ("admin", settings)}[section]
    if access.gate(role, bundle.config):
        view(bundle)


def upload(bundle: Bundle) -> None:
    st.subheader("CSV 올리기")
    st.caption(f"여러 파일을 한 번에 올릴 수 있습니다. 파일명 속 시각(한국 시간)을 그대로 쓰므로 이름을 바꾸지 마세요. "
               f"과거 파일을 나중에 올려도 됩니다. 한 파일은 {parsing.MAX_BYTES // 1024**2}MB, {parsing.MAX_ROWS}명까지입니다.")
    turn = st.session_state.get("_upload_turn", 0)
    files = st.file_uploader("CSV 파일", type=["csv"], accept_multiple_files=True, key=f"upload_{turn}")
    if not files:
        return
    ready: list[tuple] = []
    waiting = 0
    for i, file in enumerate(files):
        taken_at = parsing.parse_filename_time(file.name)
        if taken_at is None:
            text = st.text_input(f"'{md(file.name)}' 파일명에서 시각을 읽지 못했습니다. 이 자료가 만들어진 시각(한국 시간)을 직접 입력하세요.",
                                 key=f"time_{turn}_{i}_{file.name}", placeholder="예: 2026-01-31 21:05:00")
            if text:
                try:
                    taken_at = datetime.strptime(text.strip(), "%Y-%m-%d %H:%M:%S")
                except ValueError:
                    st.error("2026-01-31 21:05:00 처럼 연-월-일 시:분:초로 입력하세요.")
        if taken_at is None:
            waiting += 1
        else:
            ready.append((file, taken_at))
    if waiting:
        st.warning(f"시각을 입력해야 하는 파일이 {waiting}개 있습니다. 입력하지 않은 파일은 저장하지 않습니다.")
    if st.button(f"{len(ready)}개 파일 저장", type="primary", disabled=not ready):
        progress = st.progress(0.0, "저장하는 중…")
        kinds = {"saved": "success", "restored": "success", "duplicate": "info", "conflict": "error", "invalid": "error"}
        for k, (file, taken_at) in enumerate(ready, 1):
            name = md(file.name)
            try:
                result = bundle.storage.save_snapshot(parsing.parse_csv(file.getvalue()), taken_at, file.name)
                flash(f"{name}: {md(result.message)}", kinds[result.status])
                for warning in result.warnings:
                    flash(f"{name}: {md(warning)}", "warning")
            except parsing.ParseError as exc:
                flash(f"{name}: 저장하지 않았습니다.\n\n" + "\n".join(f"- {md(e)}" for e in exc.errors), "error")
            progress.progress(k / len(ready), f"{k}/{len(ready)}")
        st.session_state["_upload_turn"] = turn + 1
        st.rerun()


def _confirm(key: str, question: str, action) -> None:
    """한 번 더 묻고 실행한다."""
    if not st.session_state.get(key):
        return
    st.warning(question)
    yes, no, _ = st.columns([1, 1, 3])
    if yes.button("예, 진행합니다", key=f"{key}_yes", type="primary"):
        action(st.session_state.pop(key))
        st.rerun()
    if no.button("아니요", key=f"{key}_no"):
        st.session_state.pop(key)
        st.rerun()


def file_list(bundle: Bundle) -> None:
    storage, snaps = bundle.storage, bundle.snaps
    st.subheader(f"파일 목록 {len(snaps)}개")
    if snaps.empty:
        st.info("올라온 파일이 없습니다.")
    else:
        newest = snaps.iloc[::-1]
        show_table(pd.DataFrame({"자료 시각": newest["taken_at"], "인원": newest["member_count"], "올린 시각": newest["uploaded_at"],
                                 "파일명": newest["filename"]}), height=260)
        labels = {int(r.id): f"{fmt(r.taken_at, True)} · {r.member_count}명" for r in newest.itertuples()}
        chosen = st.multiselect("삭제할 파일", list(labels), format_func=labels.get, key=f"trash_pick_{bundle.version}",
                                placeholder="파일을 고르세요")
        if st.button("휴지통으로 보내기", disabled=not chosen):
            st.session_state["_trash"] = chosen
        _confirm("_trash", f"파일 {len(st.session_state.get('_trash') or [])}개를 휴지통으로 보낼까요? 모든 분석에서 빠지며, 휴지통에서 복구할 수 있습니다.",
                 lambda ids: flash(f"파일 {storage.trash_snapshots(ids)}개를 휴지통으로 보냈습니다."))
        original = st.selectbox("원본 파일 내려받기", list(labels), index=None, format_func=labels.get, placeholder="파일을 고르세요",
                                key=f"raw_pick_{bundle.version}")
        if original is not None:
            row = snaps[snaps["id"] == original].iloc[0]
            st.download_button("⬇️ 원본 CSV 받기", storage.raw_file(original), row["filename"], "text/csv",
                               help="올린 파일 그대로입니다. 수식 방지 처리가 없으니 엑셀보다 이 앱에 다시 올리는 용도로 쓰세요.")

    trash = storage.list_snapshots(trashed=True)
    st.subheader(f"🗑️ 휴지통 {len(trash)}개")
    if trash.empty:
        st.caption("비어 있습니다.")
        return
    labels = {int(r.id): f"{fmt(r.taken_at, True)} · {r.member_count}명 · {fmt(r.deleted_at)}에 삭제" for r in trash.itertuples()}
    chosen = st.multiselect("휴지통 파일", list(labels), format_func=labels.get, key=f"trash_{bundle.version}", placeholder="파일을 고르세요")
    a, b, _ = st.columns([1, 1, 3])
    if a.button("복구", disabled=not chosen):
        for snapshot_id in chosen:
            result = storage.restore_snapshot(snapshot_id)
            flash(result.message, "success" if result.status == "restored" else "error")
        st.rerun()
    if b.button("완전 삭제", disabled=not chosen):
        st.session_state["_purge"] = chosen
    _confirm("_purge", f"파일 {len(st.session_state.get('_purge') or [])}개를 완전히 삭제할까요? 되돌릴 수 없습니다.",
             lambda ids: flash(f"파일 {storage.purge_snapshots(ids)}개를 완전히 삭제했습니다."))


def name_links(bundle: Bundle) -> None:
    st.subheader("닉네임 연결")
    st.caption("CSV에는 고유 번호가 없어 닉네임이 바뀌면 다른 사람으로 보입니다. 같은 사람이라고 확인해 주면 기록을 이어서 분석합니다.")
    storage, ds = bundle.storage, bundle.ds
    if ds is not None and len(ds.times) > 1:
        candidates = cached_candidates(bundle.key, ds)
        st.markdown(f"**변경 후보 {len(candidates)}건** (이탈 직후 나타난 사람 중 누적값이 이어지는 경우)")
        for i, c in enumerate(candidates.head(20).itertuples()):
            with st.container(border=True):
                st.markdown(f"**{md(c.old_name)}** → **{md(c.new_name)}** · {fmt(c.effective_at)}부터")
                st.caption(md(c.detail))
                if st.button("같은 사람으로 연결", key=f"link_{i}_{bundle.version}"):
                    _link(storage, c.old_name, c.new_name, c.effective_at)
        latest_first = ds.rec.drop_duplicates("name", keep="last").sort_values("taken_at")
        with st.expander("직접 연결하기"):
            gone = latest_first[latest_first["taken_at"] < ds.end]["name"].tolist()[::-1]
            first_seen = ds.rec.drop_duplicates("name").set_index("name")["taken_at"]
            came = first_seen[first_seen > ds.start].sort_values(ascending=False)
            if not gone or came.empty:
                st.caption("이탈한 사람과 새로 나타난 사람이 모두 있어야 합니다.")
            else:
                old = st.selectbox("옛 닉네임(최신 파일에 없는 사람)", gone, index=None, key="link_old", placeholder="고르세요")
                new = st.selectbox("새 닉네임(중간에 나타난 사람)", came.index.tolist(), index=None, key="link_new", placeholder="고르세요")
                if st.button("연결", disabled=not (old and new)):
                    last_old = latest_first.set_index("name")["taken_at"][old]
                    if old == new or came[new] <= last_old:
                        st.error("새 닉네임이 나타나기 전에 옛 닉네임이 사라졌어야 합니다. 두 사람이 함께 있던 때가 있습니다.")
                    else:
                        _link(storage, old, new, came[new])
    st.markdown(f"**연결된 닉네임 {len(bundle.links)}건**")
    for row in bundle.links.itertuples():
        a, b = st.columns([4, 1])
        a.markdown(f"{md(row.old_name)} → {md(row.new_name)} · {fmt(row.effective_at)}부터")
        if b.button("연결 끊기", key=f"unlink_{row.id}"):
            storage.delete_link(row.id)
            flash("연결을 끊었습니다.")
            st.rerun()


def _link(storage, old: str, new: str, when) -> None:
    if storage.add_link(old, new, when):
        flash(f"{md(old)} → {md(new)} 연결했습니다.")
    else:
        flash("이미 연결된 닉네임입니다.", "info")
    st.rerun()


def settings(bundle: Bundle) -> None:
    st.subheader("설정")
    weekday, hour = bundle.week_reset
    low, high = bundle.op_minutes
    with st.form("settings"):
        a, b = st.columns(2)
        new_day = a.selectbox("주간 초기화 요일", range(7), index=weekday, format_func=lambda d: f"{WEEKDAYS[d]}요일")
        new_hour = b.number_input("주간 초기화 시각(시, 한국 시간)", 0, 23, hour)
        new_low = a.number_input("작계 길이 최소(분)", 5, 600, int(low))
        new_high = b.number_input("작계 길이 최대(분)", 5, 600, int(high))
        if st.form_submit_button("저장", type="primary"):
            if new_low >= new_high:
                st.error("작계 길이의 최소가 최대보다 작아야 합니다.")
            else:
                bundle.storage.set_settings({"week_reset_weekday": new_day, "week_reset_hour": new_hour,
                                             "op_min": new_low, "op_max": new_high})
                flash("설정을 저장했습니다.")
                st.rerun()
    st.caption("주간 초기화 시각은 '주' 단위로 묶을 때와 '이번 주' 범위에만 쓰입니다. 수급량은 누적값으로 계산하므로 초기화의 영향을 받지 않습니다.")
    if bundle.ds is None:
        return
    check = ev.check_week_reset(bundle.ds, weekday, hour)
    st.markdown("**실제 데이터에서 찾은 초기화 시점**")
    if check.empty:
        st.caption("아직 '이번 주' 값이 여러 명에게서 함께 줄어든 구간이 없습니다. 초기화 앞뒤로 파일이 올라오면 확인할 수 있습니다.")
        return
    show_table(pd.DataFrame({"이 시각 이후": check["start"], "이 시각 이전": check["end"],
                             f"설정({reset_text((weekday, hour))})과 일치": ["일치" if m else "어긋남" for m in check["matches"]]}))
