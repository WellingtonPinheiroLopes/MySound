import hashlib
import hmac
import json
import os
import re
import secrets
import time
import unicodedata

import httpx
from fastapi import FastAPI, Header, HTTPException, Request
from fastapi.responses import FileResponse, StreamingResponse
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

# Servidores públicos que extraem áudio do YouTube sem precisar de login/conta
PIPED_APIS = [
    "https://pipedapi.kavin.rocks",
    "https://pipedapi.tokhmi.xyz",
    "https://pipedapi.moomoo.me",
    "https://api.piped.projectsegfau.lt",
    "https://pipedapi.adminforge.de",
]

INVIDIOUS_APIS = [
    "https://inv.tux.pizza",
    "https://invidious.nerdvpn.de",
    "https://invidious.privacyredirect.com",
    "https://iv.ggtyler.dev",
    "https://invidious.perennialte.ch",
]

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
        and not str(item.get("protocol") or "").startswith("m3u8")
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

def extract_with_ytdlp_clients(track_id: str) -> str | None:
    # Testa múltiplos clientes internos que não exigem login no YouTube
    client_profiles = [
        ["android_vr"],
        ["ios"],
        ["tv_embedded"],
        ["mweb"],
        ["web_creator"],
    ]

    for profile in client_profiles:
        ydl_opts = {
            "format": "bestaudio[abr<=96]/bestaudio/best",
            "quiet": True,
            "no_warnings": True,
            "noplaylist": True,
            "nocheckcertificate": True,
            "extractor_args": {
                "youtube": {
                    "player_client": profile
                }
            },
        }
        try:
            with yt_dlp.YoutubeDL(ydl_opts) as ydl:
                info = ydl.extract_info(
                    f"https://www.youtube.com/watch?v={track_id}",
                    download=False,
                )
            if info:
                url = pick_light_audio_url(info)
                if url:
                    return url
        except Exception:
            continue

    return None

def extract_with_public_mirrors(track_id: str) -> str | None:
    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"
    }
    with httpx.Client(timeout=8.0, follow_redirects=True, headers=headers) as client:
        # 1. Tenta via instâncias Piped (sem login)
        for base in PIPED_APIS:
            try:
                resp = client.get(f"{base}/streams/{track_id}")
                if resp.status_code == 200:
                    data = resp.json()
                    streams = data.get("audioStreams") or []
                    valid = [s for s in streams if s.get("url")]
                    if valid:
                        valid.sort(key=lambda s: s.get("bitrate") or 999999)
                        return valid[0]["url"]
            except Exception:
                continue

        # 2. Tenta via instâncias Invidious (sem login) with local=true (proxy embutido)
        for base in INVIDIOUS_APIS:
            try:
                resp = client.get(f"{base}/api/v1/videos/{track_id}")
                if resp.status_code == 200:
                    data = resp.json()
                    streams = data.get("adaptiveFormats") or []
                    audio_streams = [
                        s for s in streams
                        if str(s.get("type") or "").startswith("audio/") and s.get("url")
                    ]
                    if audio_streams:
                        itag = audio_streams[0].get("itag")
                        if itag:
                            return f"{base}/latest_version?id={track_id}&itag={itag}&local=true"
                        return audio_streams[0]["url"]
            except Exception:
                continue

    return None

def resolve_audio_stream(track_id: str, refresh: bool = False) -> str:
    now = time.time()
    cached = cache.get(track_id)

    if (
        not refresh
        and cached
        and now - cached["timestamp"] < CACHE_TTL_SECONDS
    ):
        return cached["raw_url"]

    if cached:
        del cache[track_id]

    # 1º tenta extrair direto com clientes sem login do yt-dlp
    raw_url = extract_with_ytdlp_clients(track_id)

    # 2º se o IP do Render for bloqueado pelo YouTube, usa os mirrors públicos sem login
    if not raw_url:
        raw_url = extract_with_public_mirrors(track_id)

    if not raw_url:
        raise HTTPException(
            status_code=500,
            detail="Não foi possível carregar o áudio desta faixa no momento.",
        )

    cache[track_id] = {
        "raw_url": raw_url,
        "timestamp": now,
    }
    return raw_url

@app.get("/")
async def serve_index():
    return FileResponse("index.html")

@app.get("/artista.html")
async def serve_artist_page():
    return FileResponse("artista.html")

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

    resolve_audio_stream(track_id, refresh=refresh)
    stream_proxy_url = f"/api/stream/{track_id}?t={int(time.time())}"
    return {"url": stream_proxy_url}

@app.get("/api/stream/{track_id}")
async def proxy_audio_stream(track_id: str, request: Request):
    raw_url = resolve_audio_stream(track_id, refresh=False)

    req_headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"
    }
    if "range" in request.headers:
        req_headers["Range"] = request.headers["range"]

    client = httpx.AsyncClient(follow_redirects=True, timeout=30.0)
    upstream_req = client.build_request("GET", raw_url, headers=req_headers)
    upstream_resp = await client.send(upstream_req, stream=True)

    if upstream_resp.status_code >= 400:
        await upstream_resp.aclose()
        raw_url = resolve_audio_stream(track_id, refresh=True)
        upstream_req = client.build_request("GET", raw_url, headers=req_headers)
        upstream_resp = await client.send(upstream_req, stream=True)

    resp_headers = {
        "Accept-Ranges": "bytes",
        "Content-Type": upstream_resp.headers.get("content-type", "audio/mp4"),
    }
    if "content-length" in upstream_resp.headers:
        resp_headers["Content-Length"] = upstream_resp.headers["content-length"]
    if "content-range" in upstream_resp.headers:
        resp_headers["Content-Range"] = upstream_resp.headers["content-range"]

    async def iter_audio():
        try:
            async for chunk in upstream_resp.aiter_bytes(chunk_size=65536):
                yield chunk
        finally:
            await upstream_resp.aclose()
            await client.aclose()

    return StreamingResponse(
        iter_audio(),
        status_code=upstream_resp.status_code,
        headers=resp_headers,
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
        result_limit = 100 if payload.artist_search else 12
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