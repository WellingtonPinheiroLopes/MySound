import json
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
HARNESS = Path(__file__).with_name("player_harness.mjs")
APPS = ["index", "artista"]
TRACK_TITLES = {"Track One", "Track Two"}


def run_player(app, scenario):
    node = shutil.which("node")
    if not node:
        pytest.skip("node indisponível para executar os testes de frontend")

    result = subprocess.run(
        [node, str(HARNESS), app, scenario],
        capture_output=True,
        text=True,
        check=True,
        timeout=20,
    )
    return json.loads(result.stdout)


@pytest.mark.parametrize("app", APPS)
def test_background_prefetch_auth_does_not_block_or_pause_player(app):
    data = run_player(app, "background_auth_visibility")

    assert data["error"] is None
    assert data["prefetchDeferred"] is True

    playing = data["playing"]
    assert playing["audioPaused"] is False
    assert playing["usingYtEngine"] is False

    after_failure = data["afterBackgroundAuthFailure"]
    assert after_failure["audioPaused"] is False
    assert after_failure["usingYtEngine"] is False
    assert after_failure["mediaState"] == "playing"
    if app == "index":
        assert after_failure["appShellHidden"] is False
        assert after_failure["authGateHidden"] is True
    else:
        assert after_failure["redirects"] == []

    after_next = data["afterNextWithSyncedToken"]
    assert after_next["audioPaused"] is False
    assert after_next["mediaTitle"] != playing["mediaTitle"]
    assert any("new-token" in entry["auth"] for entry in after_next["fetchLog"])
    if app == "artista":
        assert after_next["redirects"] == []


@pytest.mark.parametrize("app", APPS)
def test_media_session_controls_real_audio_player(app):
    data = run_player(app, "media_controls")

    assert data["error"] is None
    for action in ("play", "pause", "previoustrack", "nexttrack", "seekto"):
        assert action in data["initial"]["mediaHandlers"]

    initial = data["initial"]
    assert initial["audioPaused"] is False
    assert initial["mediaState"] == "playing"
    assert initial["mediaTitle"] in TRACK_TITLES

    assert data["paused"]["audioPaused"] is True
    assert data["paused"]["mediaState"] == "paused"

    assert data["played"]["audioPaused"] is False
    assert data["played"]["mediaState"] == "playing"

    assert data["seeked"]["audioCurrentTime"] == 42

    assert data["next"]["mediaTitle"] != initial["mediaTitle"]
    assert data["next"]["audioPaused"] is False
    assert data["next"]["mediaState"] == "playing"

    assert data["prev"]["mediaTitle"] == initial["mediaTitle"]


@pytest.mark.parametrize("app", APPS)
def test_media_session_does_not_report_playing_before_audio_starts(app):
    data = run_player(app, "media_loading_state")

    assert data["error"] is None
    loading = data["loading"]
    assert loading["mediaTitle"] in TRACK_TITLES
    assert loading["audioPaused"] is True
    assert loading["mediaState"] in ("paused", "none")


@pytest.mark.parametrize("app", APPS)
def test_player_debug_mode_is_opt_in_and_records_lifecycle_events(app):
    source = (
        (ROOT / "script.js").read_text()
        if app == "index"
        else (ROOT / "artista.html").read_text()
    )

    assert "get('debug') === 'player'" in source
    assert "recordPlayerDebug('visibilitychange')" in source
    assert "recordPlayerDebug('audio-pause'" in source
    assert "recordPlayerDebug('youtube-paused')" in source
    assert "mysound_player_debug" in source


@pytest.mark.parametrize("app", APPS)
def test_hidden_audio_failure_uses_playback_fallback(app):
    data = run_player(app, "hidden_audio_failure")

    assert data["error"] is None
    after = data["afterFailure"]
    assert after["usingYtEngine"] is True
    assert after["ytCurrentVideoId"] in {"t1", "t2"}
    assert after["mediaTitle"] in TRACK_TITLES
    assert after["mediaState"] == "playing"


@pytest.mark.parametrize("app", APPS)
def test_audio_error_recovers_direct_stream_without_switching_to_youtube(app):
    data = run_player(app, "audio_error_recovery")

    assert data["error"] is None
    assert data["beforeError"]["audioPaused"] is False
    assert data["refreshRequested"] is True

    after = data["afterRecovery"]
    assert after["usingYtEngine"] is False
    assert after["audioPaused"] is False
    assert after["audioSrc"].endswith("-fresh")
    assert after["audioCurrentTime"] == 15
    assert after["mediaState"] == "playing"


@pytest.mark.parametrize("app", APPS)
def test_media_session_controls_youtube_fallback_without_auto_resume(app):
    data = run_player(app, "youtube_fallback_media")

    assert data["error"] is None
    initial = data["initial"]
    assert initial["usingYtEngine"] is True
    assert initial["mediaState"] == "playing"
    assert initial["mediaTitle"] in TRACK_TITLES

    assert data["autoResumedOnSystemPause"] is False
    assert data["afterSystemPause"]["mediaState"] == "paused"

    assert data["afterPlay"]["mediaState"] == "playing"
    assert data["afterPause"]["mediaState"] == "paused"
    assert data["afterSeek"]["ytCurrentTime"] == 30

    assert data["afterNext"]["ytCurrentVideoId"] != initial["ytCurrentVideoId"]
    assert data["afterNext"]["mediaTitle"] != initial["mediaTitle"]
