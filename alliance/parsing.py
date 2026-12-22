"""파일명과 CSV 내용을 읽는다. 문제가 하나라도 있으면 파일 전체를 거부한다."""
from __future__ import annotations

import csv
import hashlib
import io
import json
import re
import unicodedata
from dataclasses import dataclass, field
from datetime import datetime

import pandas as pd

from . import schema

# 누구나 올릴 수 있으므로 상한을 둔다. 200명짜리 파일은 약 25KB다.
MAX_BYTES = 1024 * 1024
MAX_ROWS = 1000
MAX_ERRORS = 20
MAX_NUMBER = 10**15  # DB의 정수 범위를 넘는 값은 데이터 오류로 본다

_TIME_RE = re.compile(
    r"(?<![0-9])([0-9]{4})\s*[年년]\s*([0-9]{1,2})\s*[月월]\s*([0-9]{1,2})\s*[日일]"
    r"\s*([0-9]{1,2})\s*[时時시]\s*([0-9]{1,2})\s*[分분]\s*([0-9]{1,2})\s*[秒초]"
)
_INT_RE = re.compile(r"^[0-9]+(\.0+)?$")
_FLOAT_RE = re.compile(r"^[0-9]+(\.[0-9]+)?$")
_COMMA_RE = re.compile(r"^[0-9]{1,3}(,[0-9]{3})+(\.[0-9]+)?$")


class ParseError(ValueError):
    """사용자에게 그대로 보여줄 수 있는 오류 목록."""

    def __init__(self, errors: list[str]):
        super().__init__("\n".join(errors))
        self.errors = errors


@dataclass
class ParsedFile:
    rows: pd.DataFrame  # DB 열 이름을 쓰는 표
    content_hash: str
    raw: bytes
    encoding: str
    warnings: list[str] = field(default_factory=list)


def parse_filename_time(filename: str) -> datetime | None:
    """파일명에서 생성 시각을 읽는다. 확실하지 않으면 None (추측하지 않는다)."""
    text = unicodedata.normalize("NFKC", filename)
    found = {m.groups() for m in _TIME_RE.finditer(text)}
    if len(found) != 1:
        return None
    try:
        return datetime(*(int(x) for x in found.pop()))
    except ValueError:  # 13월, 25시 같은 값
        return None


def _decode(raw: bytes) -> tuple[str, str]:
    for encoding in ("utf-8-sig", "cp949"):
        try:
            return raw.decode(encoding), encoding
        except UnicodeDecodeError:
            continue
    raise ParseError(["글자 인코딩을 읽을 수 없습니다. UTF-8 또는 CP949(엑셀 한글) CSV만 받습니다."])


def _read_rows(text: str) -> list[tuple[int, list[str]]]:
    def read(**options):
        reader = csv.reader(io.StringIO(text, newline=""), skipinitialspace=True, **options)
        return [(reader.line_num, [c.strip() for c in row]) for row in reader]

    try:
        rows = read(strict=True)
        if any("\n" in cell or "\r" in cell for _, row in rows for cell in row):
            raise csv.Error("따옴표가 여러 줄에 걸쳐 있음")
    except csv.Error:
        # 닉네임에 짝이 맞지 않는 따옴표가 있는 경우: 따옴표를 보통 글자로 읽는다.
        try:
            rows = read(quoting=csv.QUOTE_NONE)
        except csv.Error as exc:
            raise ParseError([f"CSV 형식을 읽을 수 없습니다: {exc}"]) from exc
    return [(line, row) for line, row in rows if any(row)]


def _header_key(text: str) -> str:
    return re.sub(r"\s+", "", unicodedata.normalize("NFKC", text))


_CANONICAL = {_header_key(c): c for c in schema.ALL_COLUMNS}


def _number(text: str, integer: bool) -> int | float | None:
    if _COMMA_RE.match(text):
        text = text.replace(",", "")
    if not (_INT_RE if integer else _FLOAT_RE).match(text):
        return None
    value = float(text)
    if value > MAX_NUMBER:
        return None
    return int(text.split(".")[0]) if integer else value


def parse_csv(raw: bytes) -> ParsedFile:
    if len(raw) > MAX_BYTES:
        raise ParseError([f"파일이 너무 큽니다({len(raw) / 1e6:.1f}MB). 최대 {MAX_BYTES // 1024**2}MB입니다."])
    text, encoding = _decode(raw)
    if "\x00" in text:
        raise ParseError(["CSV가 아닌 파일이거나 손상된 파일입니다."])
    rows = _read_rows(text)
    if not rows:
        raise ParseError(["빈 파일입니다."])

    header = [_CANONICAL.get(_header_key(c), c) for c in rows[0][1]]
    errors = [
        f"1행(제목): '{c}' 열이 두 번 이상 있습니다."
        for c in dict.fromkeys(header) if c and header.count(c) > 1
    ]
    missing = [c for c in schema.REQUIRED if c not in header]
    if missing:
        errors.append(f"1행(제목): 필수 열이 없습니다: {', '.join(missing)}")
    if errors:
        raise ParseError(errors)
    if len(rows) < 2:
        raise ParseError(["제목 줄만 있고 회원 자료가 없습니다."])
    if len(rows) - 1 > MAX_ROWS:
        raise ParseError([f"회원 수가 너무 많습니다({len(rows) - 1}명). 최대 {MAX_ROWS}명입니다."])

    index = {c: i for i, c in enumerate(header)}
    records: list[dict] = []
    first_line: dict[str, int] = {}
    for line, cells in rows[1:]:
        if len(cells) != len(header):
            errors.append(f"{line}행: 칸 수가 {len(cells)}개입니다(제목은 {len(header)}개).")
            continue
        record: dict = {}
        for column, db_column in schema.ALL_COLUMNS.items():
            if column not in index:
                record[db_column] = None
                continue
            value = cells[index[column]]
            if column in schema.TEXTS:
                value = unicodedata.normalize("NFC", value)
                if column == schema.GUILD and not value:
                    value = schema.NO_GUILD
                record[db_column] = value
                continue
            number = _number(value, integer=column in schema.INT_COLUMNS)
            if number is None:
                shown = f"'{value[:30]}'" if value else "빈칸"
                errors.append(f"{line}행 '{column}' 열: 숫자가 아니거나 범위를 벗어났습니다({shown}).")
            record[db_column] = number
        name = record["name"]
        if not name:
            errors.append(f"{line}행 '{schema.NAME}' 열: 닉네임이 비어 있습니다.")
        elif name in first_line:
            errors.append(f"{line}행 '{schema.NAME}' 열: 닉네임 '{name}'이(가) {first_line[name]}행과 겹칩니다.")
        else:
            first_line[name] = line
        records.append(record)
    if errors:
        if len(errors) > MAX_ERRORS:
            errors = errors[:MAX_ERRORS] + [f"… 외 {len(errors) - MAX_ERRORS}건"]
        raise ParseError(errors)

    warnings = []
    optional = [c for c in schema.ALL_COLUMNS if c not in index]
    if optional:
        warnings.append(f"없는 열: {', '.join(optional)} (빈 값으로 저장)")
    extra = [c for c in header if c not in schema.ALL_COLUMNS]
    if extra:
        warnings.append(f"처음 보는 열: {', '.join(extra)} (원본 파일 안에 보존)")

    # 인코딩·줄바꿈·행 순서가 달라도 내용이 같으면 같은 해시가 나온다.
    canonical = [header, *sorted(cells for _, cells in rows[1:])]
    digest = hashlib.sha256(json.dumps(canonical, ensure_ascii=False).encode("utf-8")).hexdigest()
    return ParsedFile(pd.DataFrame(records), digest, raw, encoding, warnings)
