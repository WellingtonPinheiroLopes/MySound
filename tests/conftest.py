import pytest
from fastapi.testclient import TestClient

import main


@pytest.fixture(autouse=True)
def clear_in_memory_state():
    main.sessions.clear()
    main.cache.clear()
    yield
    main.sessions.clear()
    main.cache.clear()


@pytest.fixture
def client():
    return TestClient(main.app)


@pytest.fixture
def isolated_users(monkeypatch, tmp_path):
    users_path = tmp_path / "allowed_users.json"
    monkeypatch.setattr(main, "USERS_FILE", str(users_path))
    return users_path


@pytest.fixture
def auth_headers():
    token = main.create_session("tester")
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture
def authorized(monkeypatch):
    monkeypatch.setattr(
        main,
        "require_authorized_user",
        lambda authorization: "tester",
    )


@pytest.fixture
def fake_ytdlp(monkeypatch):
    def install(result):
        calls = []

        class FakeYoutubeDL:
            def __init__(self, opts):
                self.opts = opts
                calls.append({"opts": opts, "target": None, "download": None})

            def __enter__(self):
                return self

            def __exit__(self, exc_type, exc, tb):
                return False

            def extract_info(self, target, download=False):
                calls[-1]["target"] = target
                calls[-1]["download"] = download
                if isinstance(result, Exception):
                    raise result
                return result

        monkeypatch.setattr(main.yt_dlp, "YoutubeDL", FakeYoutubeDL)
        return calls

    return install
