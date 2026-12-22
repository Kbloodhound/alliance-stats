"""합성(가짜) 데모 데이터를 만든다. 실제 동맹 자료는 쓰지 않는다.

  python scripts/make_demo_data.py                        # demo_data/ 폴더에 CSV 생성
  python scripts/make_demo_data.py --db data/demo.db      # 데모용 SQLite DB까지 생성
"""
from __future__ import annotations

import argparse
import sys
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

HEADER = ("회원, 동맹 공헌 랭킹, 본 서버 공헌 랭킹, 공헌이번 주, 전공이번 주, 협공이번 주, 기부이번 주, "
          "공헌총량, 전공총량, 협공총량, 기부총량, 세력치, 소속 주, 문벌, 공성평점, 토벌평점, 전공평점, 점령평점, 철거평점, 세력평점")
GUILDS = ["선발대", "일군단", "이군단", "삼군단"]
END = datetime(2026, 11, 30, 23, 0, 12)

# 심어 둔 특이자. 테스트가 이 사람들을 찾아내는지 확인한다.
PLANTED = {
    "가상급증": "마지막 이틀 동안 수급량 4배",
    "가상급감": "마지막 이틀 동안 수급량 5%",
    "가상중단": "마지막 나흘 동안 활동 없음",
    "가상재개": "중간에 닷새 쉬었다가 재개",
    "가상신규": "마지막 사흘 전 가입",
    "가상이탈": "마지막 이틀 전 탈퇴",
    "가상옛이름": "닷새 전 '가상새이름'으로 변경",
    "가상문벌이동": "사흘 전 문벌 이동",
    "가상작계만": "작계 때만 활동",
    "가상틈새만": "작계 사이에만 활동",
}


@dataclass
class Snapshot:
    time: datetime
    rows: list[list]
    text: str = field(repr=False, default="")

    @property
    def filename(self) -> str:
        # 한자를 strftime 형식에 넣으면 윈도우에서 오류가 나므로 숫자만 따로 만든다.
        t = self.time
        return f"동맹 통계{t.year}年{t.month:02d}月{t.day:02d}日{t.hour:02d}时{t.minute:02d}分{t.second:02d}秒.csv"


def make_times(rng, days: int, end: datetime) -> tuple[list[datetime], list[tuple[datetime, datetime]]]:
    """하루 두세 번의 작계 전후와, 그와 무관한 업로드를 섞은 불규칙한 시각."""
    times: set[datetime] = {end}
    ops = []
    first = (end - timedelta(days=days)).replace(hour=0, minute=0, second=0)
    for d in range(days + 1):
        day = first + timedelta(days=d)
        for hour in (12, 19, 21.5):
            if rng.random() < 0.12:
                continue
            a = day + timedelta(hours=hour, minutes=int(rng.integers(0, 20)), seconds=int(rng.integers(0, 60)))
            b = a + timedelta(minutes=int(rng.integers(45, 90)))
            if b < end:
                ops.append((a, b))
                times |= {a, b}
                if rng.random() < 0.2:  # 작계 도중에 한 번 더 올라온 경우
                    times.add(a + (b - a) / 2)
        for hour in (0.7, 8, 10.5, 15.5, 17.5):
            if rng.random() < 0.8:
                t = day + timedelta(hours=hour, minutes=int(rng.integers(0, 40)), seconds=int(rng.integers(0, 60)))
                if t < end:
                    times.add(t)
    return sorted(t.replace(microsecond=0) for t in times), ops


def simulate(days: int = 21, members: int = 200, seed: int = 7, end: datetime = END, noise: float = 0.35,
             plant: bool = True) -> tuple[list[Snapshot], list[tuple[datetime, datetime]]]:
    rng = np.random.default_rng(seed)
    times, ops = make_times(rng, days, end)
    decorations = ["", "丶", "ㆍ", "靑", "★"]
    names = [f"{decorations[i % 5]}가상회원{i:03d}" for i in range(members - (len(PLANTED) if plant else 0))]
    names += list(PLANTED) if plant else []
    n = len(names)
    who = {name: i for i, name in enumerate(names)}
    level = rng.lognormal(0, 0.6, n)
    level[rng.random(n) < 0.08] = 0  # 거의 접속하지 않는 회원
    for name in PLANTED if plant else ():
        level[who[name]] = 1.0
    op_weight = rng.uniform(0.6, 1.4, n)
    guild = np.array([GUILDS[i % 4] for i in range(n)], dtype=object)
    guild[: min(2, n)] = "없음"
    state = np.where(rng.random(n) < 0.93, "사예", "형주")
    totals = np.column_stack([rng.lognormal(19.2, 0.5, n), rng.lognormal(14.6, 0.6, n),
                              rng.lognormal(11, 0.4, n), rng.lognormal(15.2, 0.6, n)]).round()
    week = np.zeros((n, 4))
    power = rng.normal(37000, 6000, n).clip(3000, 50000).round()
    donors = rng.random(n) < 0.05
    result: list[Snapshot] = []

    def ago(d: float) -> datetime:
        return end - timedelta(days=d)

    for k, now in enumerate(times):
        if k:
            before = times[k - 1]
            span = (now - before).total_seconds() / 3600
            in_op = sum(max((min(now, b) - max(before, a)).total_seconds(), 0) for a, b in ops) / 3600
            in_op = min(in_op, span)
            middle = before + (now - before) / 2
            calm = 0.12 if 1 <= middle.hour < 8 else 0.5  # 새벽에는 활동이 적다
            mult = np.ones(n)
            op_part, calm_part = np.ones(n), np.ones(n)
            if plant:
                if middle > ago(2):
                    mult[who["가상급증"]], mult[who["가상급감"]] = 4.0, 0.05
                if middle > ago(4):
                    mult[who["가상중단"]] = 0
                if ago(11) < middle < ago(6):
                    mult[who["가상재개"]] = 0
                calm_part[who["가상작계만"]] = 0
                op_part[who["가상틈새만"]] = 0
                calm_part[who["가상틈새만"]] = 3
            work = level * mult * (in_op * 4 * op_weight * op_part + (span - in_op) * calm * calm_part)
            shake = rng.lognormal(0, noise, (n, 4)) if noise else np.ones((n, 4))
            gain = (work[:, None] * np.array([45000, 900, 9, 0]) * shake).round()
            gain[:, 3] = np.where(donors & (rng.random(n) < 0.1), 50000, 0) * (work > 0)
            monday = now.replace(hour=0, minute=0, second=0) - timedelta(days=now.weekday())
            if before < monday <= now:
                week[:] = 0
            week += gain
            totals += gain
            power += (work > 0) * rng.integers(0, 4, n)
        rank = (-totals[:, 0]).argsort().argsort() + 1
        rows = []
        for i, name in enumerate(names):
            if plant:
                if name == "가상신규" and now < ago(3) or name == "가상이탈" and now > ago(2):
                    continue
                if name == "가상옛이름" and now > ago(5):
                    name = "가상새이름"
            g = "선발대" if plant and name == "가상문벌이동" and now > ago(3) else guild[i]
            if plant and name == "가상문벌이동" and now <= ago(3):
                g = "삼군단"
            rows.append([name, rank[i], rank[i] * 2, *week[i].astype(int), *totals[i].astype(int), int(power[i]),
                         state[i], g, 10, 0, 7, 1, 6, 9])
        snap = Snapshot(now, rows)
        snap.text = "\n".join([HEADER, *(", ".join(map(str, r)) for r in rows)]) + "\n"
        result.append(snap)
    return result, ops


def main() -> None:
    parser = argparse.ArgumentParser(description="합성 데모 데이터 생성")
    parser.add_argument("--out", default="demo_data", help="CSV를 둘 폴더")
    parser.add_argument("--db", help="함께 만들 데모용 SQLite 파일 경로")
    parser.add_argument("--days", type=int, default=21)
    parser.add_argument("--members", type=int, default=200)
    parser.add_argument("--seed", type=int, default=7)
    args = parser.parse_args()
    snaps, _ = simulate(args.days, args.members, args.seed)
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    for s in snaps:
        (out / s.filename).write_bytes(b"\xef\xbb\xbf" + s.text.encode("utf-8"))
    print(f"{out}에 합성 CSV {len(snaps)}개를 만들었습니다.")
    if args.db:
        from alliance.storage import Storage, store_file
        storage = Storage(f"sqlite:///{Path(args.db).resolve().as_posix()}")
        for s in snaps:
            store_file(storage, s.text.encode("utf-8"), s.filename, s.time)
        print(f"{args.db}에 스냅샷 {len(snaps)}개를 저장했습니다.")


if __name__ == "__main__":
    main()
