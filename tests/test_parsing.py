import unicodedata
from datetime import datetime

import pandas as pd
import pytest

from alliance.export import to_csv_bytes
from alliance.parsing import MAX_ROWS, ParseError, parse_csv, parse_filename_time
from scripts.make_demo_data import HEADER
from tests.conftest import csv_bytes, row

WHEN = datetime(2026, 3, 7, 18, 0, 55)
NAME = "동맹 통계2026年03月07日18时00分55秒"


@pytest.mark.parametrize("name", [
    NAME + ".csv", NAME + " (1).csv", NAME + "(12).CSV", unicodedata.normalize("NFD", NAME + ".csv"),
    "동맹 통계2026년03월07일18시00분55초.csv", "2026年3月7日 18時0分55秒.csv", "동맹통계_2026年03月07日_18时.csv".replace("_18时", "18时00分55秒"),
])
def test_filename_variants(name):
    assert parse_filename_time(name) == WHEN


@pytest.mark.parametrize("name", [
    "동맹 통계.csv", "동맹 통계20260307180055.csv", "동맹 통계2026年13月07日18时00分55秒.csv",
    "동맹 통계2026年03月07日25时00分55秒.csv", "동맹 통계2026年03月07日18时00分.csv",
    NAME + NAME.replace("55秒", "56秒") + ".csv",
])
def test_filename_unreadable_is_not_guessed(name):
    assert parse_filename_time(name) is None


def test_parses_all_columns_and_special_names():
    parsed = parse_csv(csv_bytes([row("丶가상ㆍ하나"), row("๓가상丷둘", guild="")]) + b"\n\n")
    assert list(parsed.rows["name"]) == ["丶가상ㆍ하나", "๓가상丷둘"]
    assert parsed.rows["guild"][1] == "없음"
    assert parsed.rows["contrib_total"][0] == 1000
    assert parsed.rows["power_score"][0] == 9
    assert parsed.rows.shape == (2, 20)
    assert parsed.warnings == []


def test_encoding_and_order_do_not_change_hash():
    rows = [row("가나다"), row("라마바", 5)]
    a = parse_csv(csv_bytes(rows))
    b = parse_csv(csv_bytes(rows[::-1], encoding="cp949").replace(b"\n", b"\r\n"))
    assert b.encoding == "cp949" and a.content_hash == b.content_hash
    assert a.content_hash != parse_csv(csv_bytes([rows[0], row("라마바", 6)])).content_hash


def test_header_spacing_is_forgiven_and_extra_column_reported():
    header = HEADER.replace("공헌이번 주", " 공헌  이번주 ") + ", 새열"
    parsed = parse_csv(csv_bytes([[*row("가"), "x"]], header))
    assert parsed.rows["contrib_week"][0] == 10
    assert any("새열" in w for w in parsed.warnings)


def errors_of(raw):
    with pytest.raises(ParseError) as e:
        parse_csv(raw)
    return "\n".join(e.value.errors)


def test_errors_point_to_row_and_column():
    bad = row("나")
    bad[7] = "12만"
    text = errors_of(csv_bytes([row("가"), bad, row("가"), row("라")[:-1], row("")]))
    assert "3행 '공헌총량'" in text and "12만" in text
    assert "4행 '회원'" in text and "2행과 겹칩니다" in text
    assert "5행: 칸 수가 19개" in text
    assert "6행" in text and "비어" in text


def test_missing_required_duplicate_header_and_limits():
    assert "전공총량" in errors_of(csv_bytes([row("가")], HEADER.replace("전공총량", "딴이름")))
    assert "두 번" in errors_of(csv_bytes([[*row("가"), 1]], HEADER + ", 전공총량"))
    assert "빈 파일" in errors_of(b"")
    assert "회원 자료가 없습니다" in errors_of(csv_bytes([]))
    assert "너무 많습니다" in errors_of(csv_bytes([row(f"가{i}") for i in range(MAX_ROWS + 1)]))
    assert "너무 큽니다" in errors_of(b"a" * (1024 * 1024 + 1))
    assert "인코딩" in errors_of(b"\xff\xff\x00\x01")
    negative = row("가")
    negative[7] = -5
    assert "공헌총량" in errors_of(csv_bytes([negative]))


def test_unbalanced_quote_in_nickname():
    assert list(parse_csv(csv_bytes([row('"가'), row('나"')])).rows["name"]) == ['"가', '나"']


def test_export_blocks_formulas_and_keeps_korean():
    raw = to_csv_bytes(pd.DataFrame({"회원": ["=1+1", "+가", "-나", "@다", "라"], "변화 %": [-5.0, 1, 2, 3, 4]}))
    assert raw.startswith(b"\xef\xbb\xbf")
    lines = raw.decode("utf-8-sig").splitlines()
    assert lines[1:6] == ["'=1+1,-5.0", "'+가,1.0", "'-나,2.0", "'@다,3.0", "라,4.0"]
