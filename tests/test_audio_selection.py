import pytest
from fastapi import HTTPException

import main


def audio_format(url, abr=None, tbr=None):
    item = {
        "url": url,
        "vcodec": "none",
        "acodec": "opus",
    }
    if abr is not None:
        item["abr"] = abr
    if tbr is not None:
        item["tbr"] = tbr
    return item


def video_format(url, abr=128):
    return {
        "url": url,
        "vcodec": "avc1",
        "acodec": "mp4a",
        "abr": abr,
    }


def test_prefers_highest_audio_only_at_or_below_96():
    info = {
        "formats": [
            audio_format("https://example/48", abr=48),
            audio_format("https://example/96", abr=96),
            audio_format("https://example/128", abr=128),
        ]
    }

    assert main.pick_light_audio_url(info) == "https://example/96"


def test_ignores_video_formats():
    info = {
        "formats": [
            video_format("https://example/video", abr=128),
            audio_format("https://example/64", tbr=64),
        ]
    }

    assert main.pick_light_audio_url(info) == "https://example/64"


def test_raises_404_when_no_url():
    with pytest.raises(HTTPException) as excinfo:
        main.pick_light_audio_url({"formats": []})

    assert excinfo.value.status_code == 404


def test_ignores_audio_formats_without_url():
    info = {
        "formats": [
            {"vcodec": "none", "acodec": "opus", "abr": 64},
        ]
    }

    with pytest.raises(HTTPException) as excinfo:
        main.pick_light_audio_url(info)

    assert excinfo.value.status_code == 404


def test_never_selects_above_96():
    info = {
        "formats": [
            audio_format("https://example/48", abr=48),
            audio_format("https://example/101", abr=101),
        ]
    }

    assert main.pick_light_audio_url(info) == "https://example/48"


def test_returns_404_when_only_above_96():
    info = {
        "formats": [
            audio_format("https://example/128", abr=128),
        ]
    }

    with pytest.raises(HTTPException) as excinfo:
        main.pick_light_audio_url(info)

    assert excinfo.value.status_code == 404


def test_rejects_unknown_bitrate_when_only_option():
    info = {
        "formats": [
            audio_format("https://example/unknown"),
        ]
    }

    with pytest.raises(HTTPException) as excinfo:
        main.pick_light_audio_url(info)

    assert excinfo.value.status_code == 404


def test_info_url_fallback_respects_limit():
    info = {"formats": [], "url": "https://example/info-url", "abr": 128}

    with pytest.raises(HTTPException) as excinfo:
        main.pick_light_audio_url(info)

    assert excinfo.value.status_code == 404


def test_info_url_fallback_allows_96_bitrate():
    info = {"formats": [], "url": "https://example/info-url", "abr": 96}

    assert main.pick_light_audio_url(info) == "https://example/info-url"
