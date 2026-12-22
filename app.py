"""동맹 통계 앱의 시작점.  실행: streamlit run app.py"""
import streamlit as st
from sqlalchemy.exc import SQLAlchemyError

from alliance.ui import access, files, guilds, members, ops, periods, summary
from alliance.ui.common import hide_builtin_download, keep_state, load_bundle, open_storage, show_storage_notice

st.set_page_config(page_title="동맹 통계", page_icon="📊", layout="wide", initial_sidebar_state="collapsed")

PAGES = {
    "요약": summary.render,
    "기간별 분석": periods.render,
    "개인 상세": members.render,
    "작계": ops.render,
    "문벌별": guilds.render,
    "업로드·관리": files.render,
}


def main() -> None:
    keep_state()
    hide_builtin_download()
    st.title("동맹 통계")
    config = access.config()
    if not access.gate("view", config):
        return
    try:
        storage = open_storage(config.database_url)
        bundle = load_bundle(storage, config)
    except (SQLAlchemyError, ValueError) as exc:
        # 오류 문장에 접속 주소가 섞일 수 있어 종류만 보여준다.
        st.error("데이터베이스에 연결하지 못했습니다. DATABASE_URL(주소·비밀번호의 특수문자)과 "
                 f"데이터베이스가 일시정지 상태인지 확인하세요. (오류 종류: {type(exc).__name__})")
        return
    show_storage_notice(storage)
    page = st.radio("화면", list(PAGES), horizontal=True, key="page", label_visibility="collapsed")
    PAGES[page](bundle)


main()
