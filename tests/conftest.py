"""테스트 공용 도구. 모든 자료는 합성 데이터다."""
from datetime import datetime, timedelta

import pandas as pd
import pytest

from alliance import schema
from alliance.analysis import build_dataset
from alliance.parsing import parse_csv
from alliance.storage import Storage, store_file
from scripts.make_demo_data import HEADER, simulate

MONDAY = datetime(2026, 3, 2)


def csv_bytes(rows, header=HEADER, encoding="utf-8-sig") -> bytes:
    return ("\n".join([header, *(", ".join(map(str, r)) for r in rows)]) + "\n").encode(encoding)


def row(name, contrib=1000, merit=100, guild="선발대", week=10, power=30000):
    return [name, 1, 2, week, week, 0, 0, contrib, merit, 50, 60, power, "사예", guild, 10, 0, 5, 1, 6, 9]


def table(times, people, *, guild="선발대", column="contrib_total") -> pd.DataFrame:
    """people = {이름: [누적값, ...]} (없던 때는 None). 네 누적값에 모두 같은 수를 넣는다."""
    rows = []
    for name, values in people.items():
        for t, v in zip(times, values):
            if v is None:
                continue
            rows.append({"taken_at": pd.Timestamp(t), "name": name, "guild": guild, "state": "사예", "alliance_rank": 1,
                         "power": 30000, **{c: 0 for c in schema.WEEKLY.values()}, **{c: v for c in schema.TOTALS.values()}})
    return pd.DataFrame(rows)


def every(hours, count, start=MONDAY):
    return [start + timedelta(hours=hours * i) for i in range(count)]


@pytest.fixture
def storage(tmp_path):
    return Storage(f"sqlite:///{(tmp_path / 'test.db').as_posix()}")


@pytest.fixture(scope="session")
def demo():
    """특이자를 심은 21일치 합성 데이터. (Dataset, 작계 목록, 스냅샷 목록)"""
    snaps, ops = simulate()
    frames = [parse_csv(s.text.encode("utf-8")).rows.assign(taken_at=pd.Timestamp(s.time)) for s in snaps]
    return build_dataset(pd.concat(frames, ignore_index=True)), ops, snaps


def fill(storage, count, days=6, members=40):
    """저장소에 합성 스냅샷을 마지막 count개만 넣는다."""
    snaps = simulate(days=days, members=members)[0][-count:] if count else []
    for s in snaps:
        store_file(storage, s.text.encode("utf-8"), s.filename, s.time)
    return snaps
