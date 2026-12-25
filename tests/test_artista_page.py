import json
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
HARNESS = Path(__file__).with_name("artista_harness.mjs")


def run_artista(search=""):
    node = shutil.which("node")
    if not node:
        pytest.skip("node indisponível para executar o JS de artista.html")

    result = subprocess.run(
        [node, str(HARNESS), str(ROOT / "artista.html"), search],
        capture_output=True,
        text=True,
        check=True,
    )
    return json.loads(result.stdout)


def test_artista_page_without_cantor_does_not_auto_load():
    result = run_artista("")

    assert result["error"] is None
    assert result["fetchCalls"] == []
    assert "Fred & Fabrício" not in result["pageArtistTitle"]
    assert result["sectionTitle"].strip() != ""
    assert "Fred & Fabrício" not in result["sectionTitle"]


def test_artista_page_with_cantor_loads_requested_artist():
    result = run_artista("?cantor=Artista%20X")

    assert result["error"] is None
    assert result["pageArtistTitle"] == "Artista X"
    assert len(result["fetchCalls"]) == 1

    call = result["fetchCalls"][0]
    assert call["url"] == "/api/tracks"
    assert call["method"] == "POST"
    assert json.loads(call["body"]) == {
        "query": "Artista X",
        "artist_search": True,
    }
