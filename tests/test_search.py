import main


def test_empty_query_returns_empty_list_without_ytdlp(client, authorized, fake_ytdlp):
    calls = fake_ytdlp({"entries": []})

    response = client.post("/api/tracks", json={"query": "   "})

    assert response.status_code == 200
    assert response.json() == {"tracks": []}
    assert calls == []


def test_normal_search_uses_ytsearch12_and_maps_fields(client, authorized, fake_ytdlp):
    calls = fake_ytdlp({
        "entries": [
            {
                "id": "a1",
                "title": "Song One",
                "uploader": "Artist A",
                "duration": 125,
                "thumbnail": "https://img/a1",
            },
            {
                "id": "b2",
                "title": "Song Two",
                "channel": "Channel B",
                "duration": None,
                "thumbnails": [
                    {"url": "https://img/b2-small"},
                    {"url": "https://img/b2-large"},
                ],
            },
        ]
    })

    response = client.post("/api/tracks", json={"query": "lofi"})

    assert response.status_code == 200
    assert response.json() == {
        "tracks": [
            {
                "id": "a1",
                "title": "Song One",
                "artist": "Artist A",
                "duration": "2:05",
                "thumbnail": "https://img/a1",
            },
            {
                "id": "b2",
                "title": "Song Two",
                "artist": "Channel B",
                "duration": "",
                "thumbnail": "https://img/b2-large",
            },
        ]
    }
    assert calls[0]["target"] == "ytsearch12:lofi"
    assert calls[0]["download"] is False
    assert calls[0]["opts"]["extract_flat"] is True
    assert calls[0]["opts"]["noplaylist"] is True


def test_artist_search_uses_ytsearch100_and_filters_non_matching(
    client, authorized, fake_ytdlp
):
    calls = fake_ytdlp({
        "entries": [
            {
                "id": "match1",
                "title": "Wave",
                "channel": "JOAO GILBERTO",
                "duration": 180,
            },
            {
                "id": "other1",
                "title": "Wave",
                "channel": "Outro Artista",
                "duration": 180,
            },
        ]
    })

    response = client.post(
        "/api/tracks",
        json={"query": "João Gilberto", "artist_search": True},
    )

    assert response.status_code == 200
    assert [track["id"] for track in response.json()["tracks"]] == ["match1"]
    assert calls[0]["target"] == "ytsearch100:João Gilberto"


def test_artist_search_ignores_entries_without_id(
    client, authorized, fake_ytdlp
):
    fake_ytdlp({
        "entries": [
            None,
            {"title": "Sem id", "channel": "Artista"},
            {
                "id": "ok1",
                "title": "Musica",
                "uploader": "Artista",
                "duration": 61,
            },
        ]
    })

    response = client.post(
        "/api/tracks",
        json={"query": "Artista", "artist_search": True},
    )

    assert response.status_code == 200
    assert response.json()["tracks"] == [
        {
            "id": "ok1",
            "title": "Musica",
            "artist": "Artista",
            "duration": "1:01",
            "thumbnail": "",
        }
    ]


def test_search_returns_500_on_ytdlp_error(client, authorized, fake_ytdlp):
    fake_ytdlp(RuntimeError("falha externa"))

    response = client.post("/api/tracks", json={"query": "lofi"})

    assert response.status_code == 500
    assert response.json()["detail"] == "Erro na busca: falha externa"


def test_matches_artist_normalizes_accents_and_requires_all_terms():
    assert main.matches_artist("João Gilberto", "Wave", "Joao Gilberto") is True
    assert main.matches_artist("Fred & Fabrício", "Titulo", "Fred apenas") is False
