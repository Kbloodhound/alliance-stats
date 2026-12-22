"""SQLite로 항상 돌고, TEST_POSTGRES_URL이 있으면 PostgreSQL로도 같은 시험을 한다."""
import os
import threading
from datetime import timedelta

import pandas as pd
import pytest
import sqlalchemy as sa

from alliance.config import load_config
from alliance.parsing import parse_csv
from alliance.storage import Storage, _meta, normalize_url, store_file
from tests.conftest import MONDAY, csv_bytes, row

PG = os.environ.get("TEST_POSTGRES_URL")


@pytest.fixture(params=["sqlite", pytest.param("postgres", marks=pytest.mark.skipif(not PG, reason="TEST_POSTGRES_URL 없음"))])
def db(request, tmp_path):
    if request.param == "sqlite":
        yield Storage(f"sqlite:///{(tmp_path / 't.db').as_posix()}")
        return
    engine = sa.create_engine(normalize_url(PG))
    _meta.drop_all(engine)
    engine.dispose()
    storage = Storage(PG)
    yield storage
    storage.engine.dispose()


def put(db, value=1000, when=MONDAY, name="가상하나"):
    return store_file(db, csv_bytes([row(name, value), row("丶가상둘", 5)]), "합성.csv", when)


def ids(db, trashed=False):
    return db.list_snapshots(trashed)["id"].tolist()


def test_duplicate_conflict_and_future(db):
    assert put(db).status == "saved"
    assert put(db).status == "duplicate"
    result = put(db, 2000)
    assert result.status == "conflict" and "덮어쓰지" in result.message
    assert db.load_records(ids(db)).set_index("name").loc["가상하나", "contrib_total"] == 1000
    late = store_file(db, csv_bytes([row("가")]), "x.csv", MONDAY + timedelta(days=9), now=MONDAY)
    assert late.status == "invalid" and len(ids(db)) == 1
    again = put(db, when=MONDAY + timedelta(hours=1))
    assert again.status == "saved" and any("다른 시각" in w for w in again.warnings)


def test_raw_file_is_preserved(db):
    raw = csv_bytes([[*row("가"), "추가값"]], header=__import__("scripts.make_demo_data", fromlist=["HEADER"]).HEADER + ", 새열")
    store_file(db, raw, "x.csv", MONDAY)
    assert db.raw_file(ids(db)[0]) == raw


def test_trash_restore_purge(db):
    put(db), put(db, 2000, MONDAY + timedelta(hours=1))
    first, second = ids(db)
    versions = {db.version()}
    assert db.trash_snapshots([first]) == 1
    versions.add(db.version())
    assert ids(db) == [second] and ids(db, True) == [first]
    assert db.restore_snapshot(first).status == "restored"
    versions.add(db.version())
    assert ids(db) == [first, second]
    assert len(versions) == 3, "바뀔 때마다 캐시 열쇠가 달라져야 한다"
    assert db.purge_snapshots([first]) == 0, "휴지통 밖의 파일은 완전 삭제할 수 없다"
    db.trash_snapshots([first])
    assert db.purge_snapshots([first]) == 1
    assert ids(db) == [second] and ids(db, True) == []
    assert db.load_records([first]).empty
    assert db.restore_snapshot(first).status == "invalid"


def test_reupload_restores_and_replacement_blocks_restore(db):
    put(db)
    old = ids(db)[0]
    db.trash_snapshots([old])
    assert put(db).status == "restored" and ids(db) == [old] and ids(db, True) == []
    db.trash_snapshots([old])
    assert put(db, 7777).status == "saved", "휴지통에 있는 파일은 같은 시각의 새 파일을 막지 않는다"
    assert db.restore_snapshot(old).status == "conflict"
    assert put(db).status == "conflict"
    assert ids(db, True) == [old]


def test_simultaneous_upload_keeps_one(db):
    results, parsed = [], [parse_csv(csv_bytes([row("가", v)])) for v in (1, 2, 3, 4)]
    threads = [threading.Thread(target=lambda p=p: results.append(db.save_snapshot(p, MONDAY, "x.csv").status)) for p in parsed]
    [t.start() for t in threads], [t.join() for t in threads]
    assert sorted(results) == ["conflict", "conflict", "conflict", "saved"]
    assert len(db.load_records(ids(db))) == 1


def test_tags_trim_overlap(db):
    at = lambda h: pd.Timestamp(MONDAY + timedelta(hours=h))
    db.set_tag(at(0), at(4), "op", "첫 작계")
    db.set_tag(at(1), at(2), "between")
    got = [(r.start_at, r.end_at, r.kind, r.name) for r in db.list_tags().itertuples()]
    assert got == [(at(0), at(1), "op", "첫 작계"), (at(1), at(2), "between", ""), (at(2), at(4), "op", "첫 작계")]
    db.set_tag(at(0), at(4), "")
    assert db.list_tags().empty
    with pytest.raises(ValueError):
        db.set_tag(at(1), at(1), "op")


def test_links_and_settings(db):
    assert db.add_link("옛", "새", MONDAY) and not db.add_link("옛", "또", MONDAY)
    db.delete_link(int(db.list_links()["id"][0]))
    assert db.list_links().empty
    db.set_settings({"op_min": 40}), db.set_settings({"op_min": 45})
    assert db.get_settings()["op_min"] == "45"


@pytest.mark.skipif(not PG, reason="TEST_POSTGRES_URL 없음")
def test_postgres_row_level_security_is_on():
    storage = Storage(PG)
    with storage.engine.connect() as conn:
        rows = conn.execute(sa.text("SELECT relname, relrowsecurity FROM pg_class WHERE relname LIKE 'alliance_%' AND relkind='r'")).all()
    storage.engine.dispose()
    assert len(rows) == 5 and all(r.relrowsecurity for r in rows)


def test_url_normalization():
    url = normalize_url("postgres://u:p%40ss@db.example.com:5432/postgres")
    assert url.drivername == "postgresql+psycopg" and url.query["sslmode"] == "require" and url.password == "p@ss"
    assert "sslmode" not in normalize_url("postgresql://u:p@localhost/x").query


def test_passwords_are_optional():
    open_config = load_config({}, {})
    assert all(open_config.role_open(r) for r in ("view", "upload", "admin"))
    cfg = load_config({"VIEW_PASSWORD": "보기", "ADMIN_PASSWORD": "관리"}, {})
    assert cfg.role_open("upload") and not cfg.role_open("admin") and not cfg.role_open("view")
    assert cfg.roles_for("관리") == {"admin", "upload", "view"} and cfg.roles_for("보기") == {"view"}
    assert cfg.roles_for("") == set() and cfg.roles_for("틀림") == set()
