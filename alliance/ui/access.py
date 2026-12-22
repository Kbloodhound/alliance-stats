"""선택 기능인 비밀번호 확인. secrets에 비밀번호가 없으면 모두 열려 있다."""
from __future__ import annotations

import time

import streamlit as st

from ..config import Config, load_config

ROLE_LABEL = {"view": "보기", "upload": "업로드", "admin": "관리자"}


def config() -> Config:
    try:
        secrets = dict(st.secrets)
    except FileNotFoundError:  # secrets.toml이 없는 로컬 실행
        secrets = {}
    return load_config(secrets)


def allowed(role: str, cfg: Config) -> bool:
    return cfg.role_open(role) or role in st.session_state.get("_roles", set())


def gate(role: str, cfg: Config) -> bool:
    """권한이 있으면 True. 없으면 비밀번호 입력 칸을 보여주고 False."""
    if allowed(role, cfg):
        return True
    with st.form(f"login_{role}"):
        password = st.text_input(f"{ROLE_LABEL[role]} 비밀번호", type="password")
        if st.form_submit_button("확인"):
            granted = cfg.roles_for(password)
            if role in granted:
                st.session_state["_roles"] = st.session_state.get("_roles", set()) | granted
                st.rerun()
            time.sleep(1)  # 마구 넣어 보는 시도를 늦춘다
            st.error("비밀번호가 맞지 않습니다.")
    return False
