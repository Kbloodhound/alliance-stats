"""화면을 실제로 그려 본다(Streamlit AppTest)."""
from pathlib import Path

import pytest
from streamlit.testing.v1 import AppTest

from alliance.storage import Storage
from tests.conftest import fill

APP = str(Path(__file__).resolve().parent.parent / "app.py")
PAGES = ["요약", "기간별 분석", "개인 상세", "작계", "문벌별", "업로드·관리"]
MENUS = ["업로드", "파일 목록·휴지통", "닉네임 연결", "설정"]


@pytest.fixture
def make_app(tmp_path, monkeypatch):
    def make(count, **env):
        url = f"sqlite:///{(tmp_path / 'app.db').as_posix()}"
        storage = Storage(url)
        fill(storage, count)
        monkeypatch.setenv("DATABASE_URL", url)
        for key in ("VIEW_PASSWORD", "UPLOAD_PASSWORD", "ADMIN_PASSWORD"):
            monkeypatch.delenv(key, raising=False)
        for key, value in env.items():
            monkeypatch.setenv(key, value)
        return AppTest.from_file(APP, default_timeout=60), storage
    return make


def ok(at):
    assert not at.exception, [e.value for e in at.exception]
    assert not at.error, [e.value for e in at.error]
    return at


@pytest.mark.parametrize("count", [0, 1, 2, 45])
def test_every_page_renders(make_app, count):
    at, _ = make_app(count)
    ok(at.run())
    for page in PAGES:
        ok(at.radio(key="page").set_value(page).run())
        if page == "업로드·관리":
            for menu in MENUS:
                ok(at.radio(key="admin_menu").set_value(menu).run())


def test_ranges_units_and_people(make_app):
    at, _ = make_app(45)
    ok(at.run())
    ok(at.radio(key="page").set_value("개인 상세").run())
    ok(at.multiselect(key="s_people").set_value(["가상급증", "가상급감"]).run())
    for choice in ["최근 24시간", "이번 주", "이번 달", "전체", "날짜·시각 직접 지정", "스냅샷 두 개 선택"]:
        ok(at.selectbox(key="s_range").set_value(choice).run())
    ok(at.selectbox(key="s_range").set_value("전체").run())
    for unit in ["N시간", "N일", "주", "월", "범위 전체를 하나로"]:
        ok(at.selectbox(key="s_unit").set_value(unit).run())
    ok(at.selectbox(key="s_unit").set_value("N일").run())
    ok(at.number_input(key="s_n_day").set_value(3).run())
    ok(at.radio(key="s_align").set_value("조회 시작 시각 기준").run())
    ok(at.radio(key="s_compare").set_value("직접 지정한 기간").run())
    ok(at.radio(key="page").set_value("기간별 분석").run())
    assert at.selectbox(key="s_unit").value == "N일" and at.number_input(key="s_n_day").value == 3, "화면을 옮겨도 선택이 남는다"


def test_trash_restore_updates_immediately(make_app):
    at, storage = make_app(3)
    ok(at.run())
    count = lambda: next(m.value for m in at.metric if m.label == "올라온 파일")
    assert count() == "3개"
    ok(at.radio(key="page").set_value("업로드·관리").run())
    ok(at.radio(key="admin_menu").set_value("파일 목록·휴지통").run())
    box = next(m for m in at.multiselect if m.label == "삭제할 파일")
    newest = storage.list_snapshots()["id"].iloc[-1]
    ok(box.set_value([int(newest)]).run())
    ok(next(b for b in at.button if b.label == "휴지통으로 보내기").click().run())
    assert len(storage.list_snapshots()) == 3, "확인하기 전에는 지우지 않는다"
    ok(at.button(key="_trash_yes").click().run())
    assert len(storage.list_snapshots()) == 2
    ok(at.radio(key="page").set_value("요약").run())
    assert count() == "2개"
    ok(at.radio(key="page").set_value("업로드·관리").run())
    ok(at.radio(key="admin_menu").set_value("파일 목록·휴지통").run())
    ok(next(m for m in at.multiselect if m.label == "휴지통 파일").set_value([int(newest)]).run())
    ok(next(b for b in at.button if b.label == "복구").click().run())
    ok(at.radio(key="page").set_value("요약").run())
    assert count() == "3개"


def test_tag_and_link_from_screen(make_app):
    at, storage = make_app(70)
    ok(at.run())
    ok(at.radio(key="page").set_value("작계").run())
    ok(at.selectbox(key="s_range").set_value("전체").run())
    ok(at.checkbox(key="use_suggestion").check().run())
    ok(next(b for b in at.button if b.label.startswith("바뀐 구간")).click().run())
    assert len(storage.list_tags()) > 10
    ok(at.radio(key="page").set_value("업로드·관리").run())
    ok(at.radio(key="admin_menu").set_value("닉네임 연결").run())
    ok(next(b for b in at.button if b.label == "같은 사람으로 연결").click().run())
    assert storage.list_links()["new_name"].tolist() == ["가상새이름"]


def test_optional_passwords(make_app):
    at, _ = make_app(1, VIEW_PASSWORD="보기암호", ADMIN_PASSWORD="관리암호")
    at.run()
    assert not at.radio and len(at.text_input) == 1
    at.text_input[0].set_value("보기암호")
    ok(at.button[0].click().run())
    ok(at.radio(key="page").set_value("업로드·관리").run())
    ok(at.radio(key="admin_menu").set_value("파일 목록·휴지통").run())
    assert [t.label for t in at.text_input] == ["관리자 비밀번호"]
