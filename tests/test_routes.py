import json
import time

import main


def test_serves_index_artista_and_icon(client):
    index_response = client.get("/")
    assert index_response.status_code == 200
    assert "MySound" in index_response.text

    artist_response = client.get("/artista.html")
    assert artist_response.status_code == 200

    icon_response = client.get("/icon.svg")
    assert icon_response.status_code == 200
    assert icon_response.headers["content-type"].startswith("image/svg+xml")


def test_auth_status_without_users(client, isolated_users):
    response = client.get("/api/auth/status")

    assert response.status_code == 200
    assert response.json() == {"has_users": False}


def test_setup_creates_user_and_login_works(client, isolated_users):
    setup_response = client.post(
        "/api/auth/setup",
        json={"username": "alice", "password": "secret"},
    )
    assert setup_response.status_code == 200
    assert setup_response.json()["username"] == "alice"
    assert setup_response.json()["token"]

    assert client.get("/api/auth/status").json() == {"has_users": True}

    stored = json.loads(isolated_users.read_text(encoding="utf-8"))
    assert stored["users"][0]["username"] == "alice"
    assert "password_hash" in stored["users"][0]
    assert "password" not in stored["users"][0]

    wrong_login = client.post(
        "/api/auth/login",
        json={"username": "alice", "password": "wrong"},
    )
    assert wrong_login.status_code == 401

    login_response = client.post(
        "/api/auth/login",
        json={"username": "alice", "password": "secret"},
    )
    assert login_response.status_code == 200
    assert login_response.json()["token"]

    duplicate_response = client.post(
        "/api/auth/setup",
        json={"username": "alice", "password": "outra"},
    )
    assert duplicate_response.status_code == 400

    short_password_response = client.post(
        "/api/auth/setup",
        json={"username": "bob", "password": "123"},
    )
    assert short_password_response.status_code == 400


def test_setup_respects_max_users(client, isolated_users):
    for username in ("alice", "bob"):
        response = client.post(
            "/api/auth/setup",
            json={"username": username, "password": "secret"},
        )
        assert response.status_code == 200

    third_response = client.post(
        "/api/auth/setup",
        json={"username": "carol", "password": "secret"},
    )

    assert third_response.status_code == 403


def test_tracks_requires_valid_bearer(client):
    missing = client.post("/api/tracks", json={"query": "lofi"})
    assert missing.status_code == 401

    invalid = client.post(
        "/api/tracks",
        json={"query": "lofi"},
        headers={"Authorization": "Bearer invalid"},
    )
    assert invalid.status_code == 401


def test_expired_session_is_rejected(client):
    token = main.create_session("tester")
    main.sessions[token]["expires_at"] = time.time() - 1

    response = client.post(
        "/api/tracks",
        json={"query": "lofi"},
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 401
    assert response.json()["detail"] == "Sessão expirada"


def test_get_track_returns_url_and_uses_cache(
    client, auth_headers, fake_ytdlp
):
    calls = fake_ytdlp({
        "formats": [
            {
                "url": "https://stream/96",
                "vcodec": "none",
                "acodec": "opus",
                "abr": 96,
            }
        ]
    })

    first = client.get("/api/tracks/abc", headers=auth_headers)
    assert first.status_code == 200
    assert first.json() == {"url": "https://stream/96"}
    assert len(calls) == 1

    second = client.get("/api/tracks/abc", headers=auth_headers)
    assert second.status_code == 200
    assert second.json() == {"url": "https://stream/96"}
    assert len(calls) == 1

    refreshed = client.get("/api/tracks/abc?refresh=1", headers=auth_headers)
    assert refreshed.status_code == 200
    assert len(calls) == 2
    assert calls[0]["target"] == "https://www.youtube.com/watch?v=abc"
    assert calls[0]["download"] is False


def test_get_track_refreshes_expired_cache(
    client, auth_headers, fake_ytdlp
):
    calls = fake_ytdlp({
        "formats": [
            {
                "url": "https://stream/new",
                "vcodec": "none",
                "acodec": "opus",
                "abr": 64,
            }
        ]
    })
    main.cache["abc"] = {
        "url": "https://stream/old",
        "timestamp": time.time() - main.CACHE_TTL_SECONDS - 1,
    }

    response = client.get("/api/tracks/abc", headers=auth_headers)

    assert response.status_code == 200
    assert response.json() == {"url": "https://stream/new"}
    assert len(calls) == 1


def test_get_track_requests_audio_at_most_96_from_ytdlp(
    client, auth_headers, fake_ytdlp
):
    calls = fake_ytdlp({
        "formats": [
            {
                "url": "https://stream/48",
                "vcodec": "none",
                "acodec": "opus",
                "abr": 48,
            }
        ]
    })

    response = client.get("/api/tracks/abc", headers=auth_headers)

    assert response.status_code == 200
    assert calls[0]["opts"]["format"] == "bestaudio[abr<=96]"


def test_get_track_returns_404_when_only_above_96(
    client, auth_headers, fake_ytdlp
):
    fake_ytdlp({
        "formats": [
            {
                "url": "https://stream/128",
                "vcodec": "none",
                "acodec": "opus",
                "abr": 128,
            }
        ]
    })

    response = client.get("/api/tracks/abc", headers=auth_headers)

    assert response.status_code == 404
    assert response.json()["detail"] == "Stream de áudio não encontrado"


def test_get_track_404_when_not_found(client, auth_headers, fake_ytdlp):
    fake_ytdlp(None)

    response = client.get("/api/tracks/abc", headers=auth_headers)

    assert response.status_code == 404
    assert response.json()["detail"] == "Faixa não encontrada"


def test_get_track_500_on_ytdlp_error(client, auth_headers, fake_ytdlp):
    fake_ytdlp(RuntimeError("boom"))

    response = client.get("/api/tracks/abc", headers=auth_headers)

    assert response.status_code == 500
    assert response.json()["detail"] == "Erro ao extrair áudio: boom"
