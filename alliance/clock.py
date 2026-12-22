"""시각은 모두 '시간대 표시 없는 한국 시간(KST)'으로 다룬다."""
from __future__ import annotations

from datetime import datetime
from zoneinfo import ZoneInfo

KST = ZoneInfo("Asia/Seoul")
WEEKDAYS = "월화수목금토일"


def now_kst() -> datetime:
    return datetime.now(KST).replace(tzinfo=None, microsecond=0)


def fmt(ts, seconds: bool = False) -> str:
    text = f"{ts:%Y-%m-%d}({WEEKDAYS[ts.weekday()]}) {ts:%H:%M}"
    return text + f":{ts:%S}" if seconds else text


def fmt_hours(hours: float) -> str:
    """72.0 -> '3일', 5.5 -> '5.5시간'"""
    if hours >= 48:
        return f"{hours / 24:.1f}".removesuffix(".0") + "일"
    return f"{hours:.1f}".removesuffix(".0") + "시간"
