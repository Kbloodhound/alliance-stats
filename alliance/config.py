"""설정값(secrets / 환경변수) 읽기와 권한 판단."""
from __future__ import annotations

import hmac
import os
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_SQLITE = f"sqlite:///{(ROOT / 'data' / 'alliance.db').as_posix()}"


@dataclass(frozen=True)
class Config:
    database_url: str
    view_password: str
    upload_password: str
    admin_password: str
    week_reset_weekday: int
    week_reset_hour: int

    def role_open(self, role: str) -> bool:
        """비밀번호는 선택 기능이다. 설정하지 않은 권한은 링크를 아는 누구나 쓴다."""
        return not self._password(role)

    def roles_for(self, password: str) -> set[str]:
        """이 비밀번호로 얻는 권한. 관리자는 업로드·보기, 업로더는 보기를 포함한다."""
        granted: set[str] = set()
        includes = {"admin": {"admin", "upload", "view"}, "upload": {"upload", "view"}, "view": {"view"}}
        for role, roles in includes.items():
            expected = self._password(role)
            if expected and hmac.compare_digest(password.encode("utf-8"), expected.encode("utf-8")):
                granted |= roles
        return granted

    def _password(self, role: str) -> str:
        return getattr(self, f"{role}_password")


def on_streamlit_cloud() -> bool:
    """Community Cloud는 저장소를 /mount/src 아래에 둔다. SQLite 경고 문구를 고르는 데만 쓴다."""
    return str(ROOT).replace("\\", "/").startswith("/mount/")


def _clamp(value, low: int, high: int) -> int:
    try:
        return min(max(int(value), low), high)
    except (TypeError, ValueError):
        return low


def load_config(secrets: Mapping | None = None, env: Mapping | None = None) -> Config:
    secrets = secrets or {}
    env = os.environ if env is None else env

    def get(key: str, default="") -> str:
        value = secrets.get(key, env.get(key, default))
        return str(value).strip()

    return Config(
        database_url=get("DATABASE_URL") or DEFAULT_SQLITE,
        view_password=get("VIEW_PASSWORD"),
        upload_password=get("UPLOAD_PASSWORD"),
        admin_password=get("ADMIN_PASSWORD"),
        week_reset_weekday=_clamp(get("WEEK_RESET_WEEKDAY", 0), 0, 6),
        week_reset_hour=_clamp(get("WEEK_RESET_HOUR", 0), 0, 23),
    )
