"""데이터베이스 코드는 모두 이 모듈에 있다. PostgreSQL과 SQLite를 함께 지원한다."""
from __future__ import annotations

import gzip
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from pathlib import Path

import pandas as pd
import sqlalchemy as sa
from sqlalchemy.engine import URL, make_url
from sqlalchemy.exc import IntegrityError

from . import schema
from .clock import fmt, now_kst
from .parsing import ParsedFile, parse_csv

_meta = sa.MetaData()

snapshots = sa.Table(
    "alliance_snapshots", _meta,
    sa.Column("id", sa.Integer, primary_key=True, autoincrement=True),
    sa.Column("taken_at", sa.DateTime, nullable=False),
    sa.Column("uploaded_at", sa.DateTime, nullable=False),
    sa.Column("deleted_at", sa.DateTime),  # 값이 있으면 휴지통에 있는 파일
    sa.Column("filename", sa.Text, nullable=False),
    sa.Column("content_hash", sa.String(64), nullable=False, index=True),
    sa.Column("member_count", sa.Integer, nullable=False),
    # 원본 파일 그대로(gzip). 나중에 처음 보는 열이 생겨도 잃지 않는다.
    sa.Column("raw_gz", sa.LargeBinary, nullable=False),
    sqlite_autoincrement=True,  # 삭제한 번호를 다시 쓰지 않는다(화면 캐시가 헷갈리지 않게)
)
# 휴지통 밖에서는 같은 시각의 스냅샷이 하나만 존재한다. 두 사람이 동시에 올려도 DB가 막아 준다.
sa.Index("alliance_snapshots_active_time", snapshots.c.taken_at, unique=True,
         postgresql_where=snapshots.c.deleted_at.is_(None), sqlite_where=snapshots.c.deleted_at.is_(None))

records = sa.Table(
    "alliance_records", _meta,
    sa.Column("snapshot_id", sa.Integer, sa.ForeignKey("alliance_snapshots.id", ondelete="CASCADE"), primary_key=True),
    sa.Column("name", sa.Text, primary_key=True),
    sa.Column("state", sa.Text),
    sa.Column("guild", sa.Text),
    *[sa.Column(c, sa.BigInteger) for c in schema.INT_COLUMNS.values()],
    *[sa.Column(c, sa.Float) for c in schema.SCORES.values()],
)

links = sa.Table(
    "alliance_name_links", _meta,
    sa.Column("id", sa.Integer, primary_key=True, autoincrement=True),
    sa.Column("old_name", sa.Text, nullable=False),
    sa.Column("new_name", sa.Text, nullable=False),
    # 이 시각보다 앞선 old_name 기록을 new_name과 같은 사람으로 본다.
    sa.Column("effective_at", sa.DateTime, nullable=False),
    sa.UniqueConstraint("old_name", "effective_at"),
    sqlite_autoincrement=True,
)

tags = sa.Table(
    "alliance_tags", _meta,
    # 스냅샷 번호가 아니라 시각 범위로 저장한다. 나중에 그 사이의 파일이 올라와도 꼬리표가 유지된다.
    sa.Column("id", sa.Integer, primary_key=True, autoincrement=True),
    sa.Column("start_at", sa.DateTime, nullable=False),
    sa.Column("end_at", sa.DateTime, nullable=False),
    sa.Column("kind", sa.String(16), nullable=False),  # op(작계) | between(작계 사이)
    sa.Column("name", sa.Text, nullable=False),
    sqlite_autoincrement=True,
)

settings = sa.Table(
    "alliance_settings", _meta,
    sa.Column("key", sa.String(64), primary_key=True),
    sa.Column("value", sa.Text, nullable=False),
)


@dataclass
class SaveResult:
    status: str  # saved | restored | duplicate | conflict | invalid
    message: str
    warnings: list[str] = field(default_factory=list)


def normalize_url(url: str) -> URL:
    """postgres:// 형태를 psycopg3 드라이버 주소로 바꾸고, 외부 서버에는 암호화 연결을 요구한다."""
    parsed = make_url(url)
    if parsed.drivername in {"postgres", "postgresql"}:
        parsed = parsed.set(drivername="postgresql+psycopg")
    if parsed.get_backend_name() == "postgresql" and "sslmode" not in parsed.query:
        if parsed.host not in {None, "localhost", "127.0.0.1", "::1"}:
            parsed = parsed.update_query_dict({"sslmode": "require"})
    return parsed


class Storage:
    def __init__(self, url: str):
        parsed = normalize_url(url)
        self.is_sqlite = parsed.get_backend_name() == "sqlite"
        options: dict = {"pool_pre_ping": True}
        if self.is_sqlite:
            if parsed.database and parsed.database != ":memory:":
                Path(parsed.database).parent.mkdir(parents=True, exist_ok=True)
        else:
            # prepare_threshold=None: 트랜잭션 풀러(예: Supabase 6543 포트)에서도 동작하게 한다.
            options |= {"pool_size": 3, "max_overflow": 2, "pool_recycle": 300,
                        "connect_args": {"prepare_threshold": None, "connect_timeout": 10}}
        self.engine = sa.create_engine(parsed, **options)
        _meta.create_all(self.engine)
        if not self.is_sqlite:
            self._enable_rls()
        with self.engine.begin() as conn:
            if conn.scalar(sa.select(settings.c.value).where(settings.c.key == "revision")) is None:
                try:
                    with conn.begin_nested():
                        conn.execute(sa.insert(settings).values(key="revision", value=uuid.uuid4().hex))
                except IntegrityError:
                    pass  # 동시에 켜진 다른 프로세스가 먼저 넣었다

    @staticmethod
    def _touch(conn) -> None:
        """데이터가 바뀔 때마다 새 값을 적는다. 화면 캐시가 이 값을 보고 바로 갱신된다."""
        conn.execute(sa.update(settings).where(settings.c.key == "revision").values(value=uuid.uuid4().hex))

    def version(self) -> str:
        with self.engine.connect() as conn:
            return conn.scalar(sa.select(settings.c.value).where(settings.c.key == "revision"))

    def _enable_rls(self) -> None:
        """Supabase는 public 스키마의 표를 웹 API로도 노출할 수 있다.
        정책 없는 RLS를 켜면 그 경로는 막히고, 표 주인인 이 앱은 그대로 쓸 수 있다."""
        with self.engine.begin() as conn:
            for table in _meta.sorted_tables:
                enabled = conn.scalar(sa.text("SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass(:t)"),
                                      {"t": table.name})
                if not enabled:
                    conn.execute(sa.text(f'ALTER TABLE "{table.name}" ENABLE ROW LEVEL SECURITY'))

    # ---- 스냅샷 -------------------------------------------------------------
    def save_snapshot(self, parsed: ParsedFile, taken_at: datetime, filename: str,
                      now: datetime | None = None) -> SaveResult:
        now = now or now_kst()
        taken_at = taken_at.replace(microsecond=0)
        if taken_at > now + timedelta(hours=1):
            return SaveResult("invalid", f"파일 시각 {fmt(taken_at, True)}이(가) 현재보다 미래입니다. 저장하지 않았습니다.")
        warnings = list(parsed.warnings)
        try:
            with self.engine.begin() as conn:
                found = self._same_time(conn, taken_at, parsed.content_hash)
                if found:
                    return found
                trashed = conn.scalar(sa.select(snapshots.c.id).where(
                    snapshots.c.taken_at == taken_at, snapshots.c.content_hash == parsed.content_hash).limit(1))
                if trashed:
                    conn.execute(sa.update(snapshots).where(snapshots.c.id == trashed).values(deleted_at=None))
                    self._touch(conn)
                    return SaveResult("restored", f"{fmt(taken_at, True)} 자료를 휴지통에서 복구했습니다.")
                other = conn.scalar(sa.select(snapshots.c.taken_at)
                                    .where(snapshots.c.content_hash == parsed.content_hash,
                                           snapshots.c.deleted_at.is_(None)).limit(1))
                if other:
                    warnings.append(f"내용이 완전히 같은 파일이 다른 시각({fmt(other, True)})에도 있습니다. "
                                    "시각을 잘못 입력했다면 파일 목록에서 삭제하세요.")
                snapshot_id = conn.execute(sa.insert(snapshots).values(
                    taken_at=taken_at, uploaded_at=now, filename=filename[:300],
                    content_hash=parsed.content_hash, member_count=len(parsed.rows),
                    raw_gz=gzip.compress(parsed.raw, mtime=0),
                )).inserted_primary_key[0]
                rows = parsed.rows.astype(object).where(parsed.rows.notna(), None).to_dict("records")
                conn.execute(sa.insert(records), [{**r, "snapshot_id": snapshot_id} for r in rows])
                self._touch(conn)
        except IntegrityError:
            # 검사와 저장 사이에 다른 사람이 같은 시각을 먼저 저장한 경우
            with self.engine.connect() as conn:
                found = self._same_time(conn, taken_at, parsed.content_hash)
            if found:
                return found
            raise
        return SaveResult("saved", f"{fmt(taken_at, True)} · {len(parsed.rows)}명 저장", warnings)

    @staticmethod
    def _same_time(conn, taken_at: datetime, content_hash: str) -> SaveResult | None:
        existing = conn.scalar(sa.select(snapshots.c.content_hash).where(
            snapshots.c.taken_at == taken_at, snapshots.c.deleted_at.is_(None)))
        if existing is None:
            return None
        if existing == content_hash:
            return SaveResult("duplicate", f"{fmt(taken_at, True)} 자료가 이미 있어 건너뛰었습니다.")
        return SaveResult("conflict", f"{fmt(taken_at, True)} 자료가 이미 있는데 내용이 다릅니다. 덮어쓰지 않았습니다. "
                                      "새 파일이 맞다면 기존 파일을 삭제한 뒤 다시 올리세요.")

    def list_snapshots(self, trashed: bool = False) -> pd.DataFrame:
        columns = [snapshots.c[c] for c in ("id", "taken_at", "uploaded_at", "deleted_at", "filename", "member_count")]
        where = snapshots.c.deleted_at.is_not(None) if trashed else snapshots.c.deleted_at.is_(None)
        with self.engine.connect() as conn:
            frame = pd.read_sql(sa.select(*columns).where(where).order_by(snapshots.c.taken_at), conn)
        for column in ("taken_at", "uploaded_at", "deleted_at"):
            frame[column] = pd.to_datetime(frame[column])
        return frame

    def load_records(self, snapshot_ids: list[int], columns: list[str] | None = None) -> pd.DataFrame:
        """지정한 스냅샷들의 회원 기록. 저장된 스냅샷 내용은 바뀌지 않으므로 번호별로 캐시해도 된다."""
        chosen = [records.c[c] for c in ["snapshot_id", *(columns or [c.name for c in records.c][1:])]]
        parts = []
        with self.engine.connect() as conn:
            for i in range(0, max(len(snapshot_ids), 1), 200):
                ids = [int(x) for x in snapshot_ids[i:i + 200]]
                result = conn.execute(sa.select(*chosen).where(records.c.snapshot_id.in_(ids)))
                parts.append(pd.DataFrame(result.fetchall(), columns=[c.name for c in chosen]))
        return pd.concat(parts, ignore_index=True)

    def raw_file(self, snapshot_id: int) -> bytes:
        with self.engine.connect() as conn:
            return gzip.decompress(conn.scalar(sa.select(snapshots.c.raw_gz).where(snapshots.c.id == int(snapshot_id))))

    def trash_snapshots(self, ids: list[int], now: datetime | None = None) -> int:
        """휴지통으로 보낸다. 분석에서는 바로 빠지고, 복구할 수 있다."""
        with self.engine.begin() as conn:
            count = conn.execute(sa.update(snapshots).where(
                snapshots.c.id.in_([int(i) for i in ids]), snapshots.c.deleted_at.is_(None),
            ).values(deleted_at=now or now_kst())).rowcount
            self._touch(conn)
        return count

    def restore_snapshot(self, snapshot_id: int) -> SaveResult:
        try:
            with self.engine.begin() as conn:
                taken_at = conn.scalar(sa.select(snapshots.c.taken_at).where(
                    snapshots.c.id == int(snapshot_id), snapshots.c.deleted_at.is_not(None)))
                if taken_at is None:
                    return SaveResult("invalid", "이미 복구되었거나 완전히 삭제된 파일입니다.")
                conn.execute(sa.update(snapshots).where(snapshots.c.id == int(snapshot_id)).values(deleted_at=None))
                self._touch(conn)
        except IntegrityError:
            return SaveResult("conflict", f"{fmt(taken_at, True)}에 다른 파일이 이미 있어 복구하지 않았습니다. "
                                          "그 파일을 먼저 삭제하세요.")
        return SaveResult("restored", f"{fmt(taken_at, True)} 자료를 복구했습니다.")

    def purge_snapshots(self, ids: list[int]) -> int:
        """휴지통에 있는 파일만 완전히 삭제한다. 되돌릴 수 없다."""
        with self.engine.begin() as conn:
            trashed = list(conn.scalars(sa.select(snapshots.c.id).where(
                snapshots.c.id.in_([int(i) for i in ids]), snapshots.c.deleted_at.is_not(None))))
            conn.execute(sa.delete(records).where(records.c.snapshot_id.in_(trashed)))
            conn.execute(sa.delete(snapshots).where(snapshots.c.id.in_(trashed)))
            self._touch(conn)
        return len(trashed)

    # ---- 구간 꼬리표 ---------------------------------------------------------
    def list_tags(self) -> pd.DataFrame:
        with self.engine.connect() as conn:
            frame = pd.read_sql(sa.select(tags).order_by(tags.c.start_at), conn)
        for column in ("start_at", "end_at"):
            frame[column] = pd.to_datetime(frame[column])
        return frame

    def set_tag(self, start: datetime, end: datetime, kind: str, name: str = "") -> None:
        """[start, end]에 꼬리표를 단다. kind=""이면 지운다. 겹치는 기존 꼬리표는 겹친 만큼만 잘라낸다."""
        self.set_tags([(start, end, kind, name)])

    def set_tags(self, items: list[tuple]) -> None:
        with self.engine.begin() as conn:
            for start, end, kind, name in items:
                start, end = pd.Timestamp(start).to_pydatetime(), pd.Timestamp(end).to_pydatetime()
                if end <= start:
                    raise ValueError("끝 시각이 시작 시각보다 뒤여야 합니다.")
                if kind not in {"", "op", "between"}:
                    raise ValueError(f"알 수 없는 꼬리표: {kind}")
                overlap = conn.execute(sa.select(tags).where(tags.c.start_at < end, tags.c.end_at > start)).all()
                for old in overlap:
                    conn.execute(sa.delete(tags).where(tags.c.id == old.id))
                    for a, b in ((old.start_at, start), (end, old.end_at)):
                        if a < b:
                            conn.execute(sa.insert(tags).values(start_at=a, end_at=b, kind=old.kind, name=old.name))
                if kind:
                    conn.execute(sa.insert(tags).values(start_at=start, end_at=end, kind=kind, name=name.strip()[:100]))
            self._touch(conn)

    # ---- 닉네임 연결 ---------------------------------------------------------
    def list_links(self) -> pd.DataFrame:
        with self.engine.connect() as conn:
            frame = pd.read_sql(sa.select(links).order_by(links.c.effective_at, links.c.id), conn)
        frame["effective_at"] = pd.to_datetime(frame["effective_at"])
        return frame

    def add_link(self, old_name: str, new_name: str, effective_at: datetime) -> bool:
        """이미 있는 연결이면 False."""
        if old_name == new_name:
            raise ValueError("같은 닉네임끼리는 연결할 수 없습니다.")
        try:
            with self.engine.begin() as conn:
                conn.execute(sa.insert(links).values(
                    old_name=old_name, new_name=new_name, effective_at=pd.Timestamp(effective_at).to_pydatetime()))
                self._touch(conn)
            return True
        except IntegrityError:
            return False

    def delete_link(self, link_id: int) -> None:
        with self.engine.begin() as conn:
            conn.execute(sa.delete(links).where(links.c.id == int(link_id)))
            self._touch(conn)

    # ---- 설정 ---------------------------------------------------------------
    def get_settings(self) -> dict[str, str]:
        with self.engine.connect() as conn:
            return {row.key: row.value for row in conn.execute(sa.select(settings))}

    def set_settings(self, values: dict[str, str]) -> None:
        with self.engine.begin() as conn:
            for key, value in values.items():
                conn.execute(sa.delete(settings).where(settings.c.key == key))
                conn.execute(sa.insert(settings).values(key=key, value=str(value)))
            self._touch(conn)


def store_file(storage: Storage, raw: bytes, filename: str, taken_at: datetime, now: datetime | None = None) -> SaveResult:
    """읽기부터 저장까지 한 번에. 형식 오류는 ParseError로 올라간다."""
    return storage.save_snapshot(parse_csv(raw), taken_at, filename, now)
