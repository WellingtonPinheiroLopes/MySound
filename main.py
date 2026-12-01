import hashlib
import hmac
import json
import os
import re
import secrets
import time
import unicodedata

from fastapi import FastAPI, Header, HTTPException
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

import yt_dlp

app = FastAPI()

USERS_FILE = "allowed_users.json"
MAX_USERS = 2
SESSION_TTL_SECONDS = 86400 * 7
CACHE_TTL_SECONDS = 240

cache = {}
sessions = {}

APP_ICON_SVG = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <defs>
    <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#07090d"/>
      <stop offset="50%" stop-color="#111827"/>
      <stop offset="100%" stop-color="#0f172a"/>
    </linearGradient>
    <linearGradient id="badge" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#3b82f6"/>
      <stop offset="100%" stop-color="#10b981"/>
    </linearGradient>
  </defs>
  <rect width="512" height="512" rx="115" fill="url(#bg)"/>
  <circle cx="256" cy="256" r="176" fill="url(#badge)"/>
  <text x="256" y="325" font-family="Segoe UI, Arial, sans-serif" font-size="210" font-weight="bold" fill="#ffffff" text-anchor="middle">♪</text>
</svg>"""

class CredentialsRequest(BaseModel):
    email: str | None = None
    username: str | None = None
    name: str | None = None
    nome: str | None = None
    password: str
    senha: str | None = None

class SearchRequest(BaseModel):
    query: str
    artist_search: bool = False

def hash_password(password: str, salt: str | None = None) -> str:
    salt_hex = salt or secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac(
        "sha256",
        password.encode("utf-8"),
        salt_hex.encode("utf-8"),
        120_000,
    )
    return f"{salt_hex}${digest.hex()}"

def verify_password(password: str, stored_hash: str) -> bool:
    if not stored_hash or "$" not in stored_hash:
        return False

    salt_hex, expected_hex = stored_hash.split("$", 1)
    digest = hashlib.pbkdf2_hmac(
        "sha256",
        password.encode("utf-8"),
        salt_hex.encode("utf-8"),
        120_000,
    )

    return hmac.compare_digest(digest.hex(), expected_hex)

def get_payload_login(payload: CredentialsRequest) -> str:
    return (
        payload.username
        or payload.name
        or payload.nome
        or payload.email
        or ""
    ).strip()

def get_payload_password(payload: CredentialsRequest) -> str:
    if payload.password:
        return payload.password
    return payload.senha or ""

def get_user_login(user: dict) -> str:
    return str(
        user.get("username")
        or user.get("name")
        or user.get("nome")
        or user.get("login")
        or user.get("email")
        or ""
    ).strip()

def normalize_login(value: str) -> str:
    return (value or "").strip().casefold()

def load_users() -> list[dict]:
    if not os.path.exists(USERS_FILE):
        with open(USERS_FILE, "w", encoding="utf-8") as file:
            json.dump({"users": []}, file, indent=2, ensure_ascii=False)
        return []

    with open(USERS_FILE, "r", encoding="utf-8") as file:
        data = json.load(file)

    if isinstance(data, list):
        raw_users = data
    elif isinstance(data, dict) and isinstance(data.get("users"), list):
        raw_users = data["users"]
    elif isinstance(data, dict) and get_user_login(data):
        raw_users = [data]
    else:
        raw_users = []

    users = []

    for item in raw_users[:MAX_USERS]:
        if not isinstance(item, dict):
            continue

        username = get_user_login(item)
        password_hash = item.get("password_hash") or item.get("senha_hash")
        plain_password = item.get("password")

        if plain_password is None:
            plain_password = item.get("senha")

        if not username or (not password_hash and plain_password is None):
            continue

        user = {"username": username}

        if password_hash:
            user["password_hash"] = str(password_hash)
        else:
            user["password"] = str(plain_password)

        users.append(user)

    return users

def save_users(users: list[dict]) -> None:
    safe_users = []

    for user in users[:MAX_USERS]:
        username = user.get("username")
        password_hash = user.get("password_hash")

        if username and password_hash:
            safe_users.append({
                "username": username,
                "password_hash": password_hash,
            })

    with open(USERS_FILE, "w", encoding="utf-8") as file:
        json.dump(
            {"users": safe_users},
            file,
            indent=2,
            ensure_ascii=False,
        )

def create_session(username: str) -> str:
    token = secrets.token_urlsafe(32)
    sessions[token] = {
        "username": username,
        "expires_at": time.time() + SESSION_TTL_SECONDS,
    }
    return token

def require_authorized_user(authorization: str | None) -> str:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(
            status_code=401,
            detail="Autenticação necessária",
        )

    token = authorization.split(" ", 1)[1].strip()
    session = sessions.get(token)

    if not session:
        raise HTTPException(
            status_code=401,
            detail="Sessão inválida",
        )

    if time.time() > session["expires_at"]:
        del sessions[token]
        raise HTTPException(
            status_code=401,
            detail="Sessão expirada",
        )

    return session["username"]

def user_password_matches(user: dict, password: str) -> bool:
    if user.get("password_hash"):
        return verify_password(password, user["password_hash"])

    plain_password = user.get("password")

    return (
        plain_password is not None
        and hmac.compare_digest(password, str(plain_password))
    )

def migrate_legacy_password(users: list[dict], user: dict) -> None:
    if "password" in user:
        user["password_hash"] = hash_password(user.pop("password"))
        save_users(users)

def normalize_search_text(value: str) -> str:
    decomposed = unicodedata.normalize("NFKD", value or "")
    without_marks = "".join(
        char for char in decomposed
        if not unicodedata.combining(char)
    )
    return re.sub(r"[^a-z0-9]+", " ", without_marks.lower()).strip()

def clean_channel_name(creator: str) -> str:
    if not creator:
        return "Artista"
    cleaned = re.sub(r"\s*-\s*Topic$", "", creator, flags=re.IGNORECASE)
    cleaned = re.sub(r"VEVO$", "", cleaned, flags=re.IGNORECASE)
    cleaned = re.sub(r"\s*Oficial$", "", cleaned, flags=re.IGNORECASE)
    return cleaned.strip() or creator.strip()

def extract_artist_name(title: str, creator: str, search_query: str = "") -> str:
    cleaned_creator = clean_channel_name(creator)

    if " - " in title:
        parts = [p.strip() for p in title.split(" - ", 1)]
        left_part, right_part = parts[0], parts[1]

        left_clean = re.sub(r"\s*[|$|$$].*?[$|$$|]", "", left_part).strip()
        right_clean = re.sub(r"\s*[|$|$$].*?[$|$$|]", "", right_part).strip()

        norm_query = normalize_search_text(search_query)
        norm_left = normalize_search_text(left_clean)
        norm_right = normalize_search_text(right_clean)

        if norm_query and norm_query in norm_right and norm_query not in norm_left:
            if 2 <= len(left_clean) <= 45:
                return left_clean

        if norm_query and norm_query in norm_left and norm_query not in norm_right:
            if 2 <= len(right_clean) <= 45:
                return right_clean

        if 2 <= len(left_clean) <= 45:
            return left_clean

    return cleaned_creator

def matches_artist(artist: str, title: str, creator: str) -> bool:
    artist_text = normalize_search_text(artist)
    result_text = normalize_search_text(f"{title} {creator}")

    if not artist_text:
        return False

    if artist_text in result_text:
        return True

    artist_terms = [
        term for term in artist_text.split()
        if len(term) > 1
    ]

    return bool(artist_terms) and all(
        term in result_text for term in artist_terms
    )

def format_duration(seconds):
    if not seconds:
        return ""

    mins = int(seconds) // 60
    secs = int(seconds) % 60

    return f"{mins}:{secs:02d}"

def pick_light_audio_url(info: dict) -> str:
    formats = info.get("formats") or []

    audio_only = [
        item for item in formats
        if item.get("vcodec") == "none"
        and item.get("acodec") != "none"
        and item.get("url")
    ]

    if audio_only:
        under_104k = [
            item for item in audio_only
            if (item.get("abr") or item.get("tbr") or 999) <= 104
        ]

        pool = under_104k if under_104k else audio_only
        best_match = max(
            pool,
            key=lambda item: item.get("abr") or item.get("tbr") or 0,
        )
        return best_match["url"]

    if info.get("url"):
        return info["url"]

    raise HTTPException(
        status_code=404,
        detail="Stream de áudio não encontrado",
    )

@app.get("/")
async def serve_index():
    return FileResponse("index.html")

@app.get("/artista.html")
async def serve_artist_page():
    return FileResponse("artista.html")

@app.get("/icon.svg")
@app.get("/icon-192.png")
@app.get("/icon-512.png")
@app.get("/apple-touch-icon.png")
@app.get("/favicon.ico")
async def serve_app_icon():
    return Response(content=APP_ICON_SVG, media_type="image/svg+xml")

@app.get("/api/auth/status")
async def auth_status():
    users = load_users()
    return {"has_users": len(users) > 0}

@app.post("/api/auth/setup")
async def setup_initial_user(payload: CredentialsRequest):
    users = load_users()

    if len(users) >= MAX_USERS:
        raise HTTPException(
            status_code=403,
            detail="Cadastro inicial indisponível.",
        )

    login = get_payload_login(payload)
    password = get_payload_password(payload)

    if not login or "@" not in login:
        raise HTTPException(
            status_code=400,
            detail="Informe um e-mail válido.",
        )

    if len(password) < 4:
        raise HTTPException(
            status_code=400,
            detail="A senha deve ter pelo menos 4 caracteres.",
        )

    if any(
        normalize_login(user["username"]) == normalize_login(login)
        for user in users
    ):
        raise HTTPException(
            status_code=400,
            detail="Este acesso já está cadastrado.",
        )

    user = {
        "username": login,
        "password_hash": hash_password(password),
    }

    users.append(user)
    save_users(users)

    token = create_session(login)

    return {
        "username": login,
        "email": login,
        "token": token,
    }

@app.post("/api/auth/login")
async def login(payload: CredentialsRequest):
    login_value = get_payload_login(payload)
    password = get_payload_password(payload)
    users = load_users()

    user = next(
        (
            item for item in users
            if normalize_login(item["username"])
            == normalize_login(login_value)
        ),
        None,
    )

    if not user or not user_password_matches(user, password):
        raise HTTPException(
            status_code=401,
            detail="Login ou senha inválidos.",
        )

    migrate_legacy_password(users, user)

    token = create_session(user["username"])

    return {
        "username": user["username"],
        "email": user["username"],
        "token": token,
    }

@app.get("/api/tracks/{track_id}")
async def get_track(
    track_id: str,
    refresh: bool = False,
    authorization: str | None = Header(default=None),
):
    require_authorized_user(authorization)

    now = time.time()
    cached = cache.get(track_id)

    if (
        not refresh
        and cached
        and now - cached["timestamp"] < CACHE_TTL_SECONDS
    ):
        return {"url": cached["url"]}

    if cached:
        del cache[track_id]

    ydl_opts = {
        "format": "bestaudio[abr<=96]/bestaudio/best",
        "quiet": True,
        "no_warnings": True,
        "noplaylist": True,
    }

    try:
        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            info = ydl.extract_info(
                f"https://www.youtube.com/watch?v={track_id}",
                download=False,
            )

        if not info:
            raise HTTPException(
                status_code=404,
                detail="Faixa não encontrada",
            )

        stream_url = pick_light_audio_url(info)
        cache[track_id] = {
            "url": stream_url,
            "timestamp": now,
        }

        return {"url": stream_url}

    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(
            status_code=500,
            detail=f"Erro ao extrair áudio: {exc}",
        )

@app.post("/api/tracks")
async def search_tracks(
    payload: SearchRequest,
    authorization: str | None = Header(default=None),
):
    require_authorized_user(authorization)

    query = payload.query.strip()

    if not query:
        return {"tracks": []}

    ydl_opts = {
        "quiet": True,
        "no_warnings": True,
        "extract_flat": True,
        "noplaylist": True,
    }

    try:
        result_limit = 100 if payload.artist_search else 16
        search_target = f"ytsearch{result_limit}:{query}"

        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            info = ydl.extract_info(search_target, download=False)
            entries = (info or {}).get("entries") or []

        tracks = []

        for entry in entries:
            if not entry or not entry.get("id"):
                continue

            duration_sec = entry.get("duration")
            title = entry.get("title") or "Sem título"
            creator = entry.get("uploader") or entry.get("channel") or "Artista"

            if payload.artist_search:
                if not matches_artist(query, title, creator):
                    continue
                display_artist = query
            else:
                display_artist = extract_artist_name(title, creator, query)

            thumbs = entry.get("thumbnails") or []
            thumb_url = entry.get("thumbnail") or (
                thumbs[-1]["url"] if thumbs else ""
            )

            tracks.append({
                "id": entry["id"],
                "title": title,
                "artist": display_artist,
                "duration": format_duration(duration_sec),
                "thumbnail": thumb_url,
            })

        return {"tracks": tracks}

    except Exception as exc:
        raise HTTPException(
            status_code=500,
            detail=f"Erro na busca: {exc}",
        )

app.mount("/", StaticFiles(directory="."), name="static")