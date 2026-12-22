"""CSV 열 이름과 내부 이름의 대응표. 게임 쪽 열 이름이 바뀌면 여기만 고친다."""
from __future__ import annotations

NAME = "회원"
GUILD = "문벌"
STATE = "소속 주"
NO_GUILD = "없음"

# (CSV 열 이름, DB 열 이름)
WEEKLY = {
    "공헌이번 주": "contrib_week",
    "전공이번 주": "merit_week",
    "협공이번 주": "assist_week",
    "기부이번 주": "donate_week",
}
TOTALS = {
    "공헌총량": "contrib_total",
    "전공총량": "merit_total",
    "협공총량": "assist_total",
    "기부총량": "donate_total",
}
RANKS = {"동맹 공헌 랭킹": "alliance_rank", "본 서버 공헌 랭킹": "server_rank"}
POWER = {"세력치": "power"}
SCORES = {
    "공성평점": "siege_score",
    "토벌평점": "subdue_score",
    "전공평점": "merit_score",
    "점령평점": "occupy_score",
    "철거평점": "demolish_score",
    "세력평점": "power_score",
}
TEXTS = {NAME: "name", STATE: "state", GUILD: "guild"}

INT_COLUMNS = {**RANKS, **WEEKLY, **TOTALS, **POWER}
ALL_COLUMNS = {**TEXTS, **INT_COLUMNS, **SCORES}

# 분석에 꼭 필요한 열. 나머지(랭킹·평점·소속 주)는 없어도 저장하되 알려준다.
REQUIRED = [NAME, GUILD, *WEEKLY, *TOTALS, *POWER]

# 화면에 보일 지표 이름 -> 누적 열 / 이번 주 열
METRICS = {
    "공헌": "contrib_total",
    "전공": "merit_total",
    "협공": "assist_total",
    "기부": "donate_total",
}
METRIC_WEEK = {
    "공헌": "contrib_week",
    "전공": "merit_week",
    "협공": "assist_week",
    "기부": "donate_week",
}
