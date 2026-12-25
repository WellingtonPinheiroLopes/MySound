# CLAUDE.md

## Visão geral e objetivo

MySound é um player de áudio pessoal e privado (não publicado). O usuário pesquisa músicas/artistas e ouve as faixas no navegador; o app **não baixa arquivos** — apenas resolve e reproduz streams de áudio. Há autenticação própria com até 2 usuários (`MAX_USERS = 2`).

## Stack e estrutura

- **Backend:** Python + FastAPI (`main.py`), servido por Uvicorn (`uvicorn`). Dependências em `requirements.txt`: `fastapi`, `uvicorn`, `yt-dlp`, `pydantic`, `httpx` (`httpx` é necessário por decisão do projeto; manter). Dependência de teste em `requirements-dev.txt`: `pytest`.
- **Frontend:** HTML/CSS/JS puro, sem framework nem build.
  - `index.html` + `script.js`: app principal (login/cadastro, busca, player, fila).
  - `artista.html`: página "100 músicas do artista", com CSS compartilhado (`styles.css`) e JS inline próprio.
  - `manifest.json`: PWA; ícone SVG servido por `/icon.svg` em `main.py`.
- **Persistência/autenticação:** `allowed_users.json` (usuários com hash PBKDF2-SHA256). Sessões e cache ficam em memória do processo (`sessions`, `cache`).
- **Deploy:** hospedado no **GitHub e no Render**. Manter `render.yaml` (Render, plano free; `uvicorn main:app --host 0.0.0.0 --port $PORT`) e não quebrar o deploy.

## Comandos

- Instalar: `pip install -r requirements.txt` (README pede Python 3.10+).
- Executar localmente: `uvicorn main:app --host 0.0.0.0 --port 8000` e abrir `http://localhost:8000`.
- Testes: `pip install -r requirements-dev.txt` e `venv/bin/python -m pytest -v` (ou `pytest -v`). A suíte usa `tests/conftest.py` e mocks de `yt-dlp`; `tests/test_artista_page.py` executa o JS inline com Node e é pulado se `node` não estiver disponível.
- Lint/build: **não há lint, formatador ou etapa de build**.

## Fluxo de busca e reprodução

1. Usuário autentica via `/api/auth/setup` (primeiro acesso) ou `/api/auth/login`; o token Bearer fica em `localStorage`/`sessionStorage` (`mysound_token`, `mysound_email`).
2. Busca: `POST /api/tracks` com `{ query, artist_search }` e `Authorization: Bearer <token>`.
   - Usa `yt-dlp` com `ytsearch12:<query>` (busca normal) ou `ytsearch100:<query>` (`artist_search: true`), em modo `extract_flat`.
   - Em busca de artista, filtra resultados cujo título+canal contenham o nome pesquisado (`matches_artist`), e o front embaralha a fila e inicia reprodução automática.
3. Reprodução: ao tocar uma faixa, o front chama `GET /api/tracks/{track_id}`.
   - O backend usa `yt-dlp` (`download=False`) em `https://www.youtube.com/watch?v=<id>` e devolve `{ url }` de um stream de áudio.
   - Cache no servidor por `CACHE_TTL_SECONDS = 240`; `?refresh=1` força renovação. O front também guarda URLs por sessão e faz prefetch da próxima faixa.
4. Player: usa `<audio>` com a URL extraída. Se a busca da URL, o `play()` ou o `<audio>` falhar, cai para o **YouTube IFrame API** oculto, reproduzindo pelo `videoId` (retomando `lastKnownTime`). Ao terminar/errar, avança na fila em loop; controles Próxima/Anterior e MediaSession seguem a fila.

## Integrações e configuração

- **YouTube** via `yt-dlp` (busca e resolução do stream) e `https://www.youtube.com/iframe_api` (fallback de reprodução no cliente).
- Endpoints internos: `/api/auth/status`, `/api/auth/setup`, `/api/auth/login`, `POST /api/tracks`, `GET /api/tracks/{track_id}`, páginas `/`, `/artista.html`, `/icon.svg`.
- **Variáveis de ambiente:** nenhuma é lida pelo código. `render.yaml` usa apenas `$PORT` no comando de start.
- Configuração local relevante: `allowed_users.json` (não imprimir conteúdo; contém hashes de senha).

## Convenções e cuidados antes de mudar busca, reprodução ou qualidade do áudio

- **Qualidade "96k":** regra do projeto: o teto é **96 kbps**; nunca selecionar nem oferecer áudio acima disso. A opção do `yt-dlp` é `"format": "bestaudio[abr<=96]"` (`main.py:443`), sem fallback `/bestaudio/best`. `pick_light_audio_url` (`main.py:272`) escolhe, entre formatos somente-áudio com `url` e bitrate conhecido (`abr` ou `tbr`) **≤ 96**, o de maior bitrate; se não houver, só aceita `info["url"]` com bitrate conhecido ≤ 96; caso contrário retorna 404. A antiga tolerância de 104 kbps e os fallbacks acima de 96 foram removidos com autorização explícita do usuário — não reintroduzir sem perguntar. Os rótulos "~96 kbps" estão em `index.html:115`, `index.html:144` e `artista.html:40` — ao mudar qualidade, ajuste código, seleção, testes e rótulos juntos.
- **Sem bitrate conhecido:** formatos somente-áudio sem `abr`/`tbr` são rejeitados (`tests/test_audio_selection.py`); qualquer mudança nessa política precisa de teste e aprovação.
- **Artista padrão:** `artista.html` não usa artista padrão. Sem `?cantor=`, a página só exibe orientação para buscar um artista/termo e **não** chama `/api/tracks`; com `?cantor=`, carrega normalmente o artista informado (coberto por `tests/test_artista_page.py`).
- **Lógica duplicada:** `script.js` (página principal) e o `<script>` inline de `artista.html` repetem player, fila, fallback do YouTube, autenticação e busca. Mudanças de comportamento precisam ser espelhadas nos dois arquivos.
- **Autenticação:** `/api/tracks` e `/api/tracks/{id}` exigem `Bearer` token válido. Sessões e cache são em memória (somem ao reiniciar; não há compartilhamento entre workers). O frontend sincroniza o token do `localStorage` em `storage`/`visibilitychange`/`authHeaders`; prefetch em segundo plano trata 401/403 como falha silenciosa (sem tela de login, redirect ou pausa do áudio) e não aciona o fallback do YouTube.
- **Reprodução em segundo plano e Media Session:** o `<audio>` é o motor principal e compatível com segundo plano; em erro, o app tenta renovar a URL (`refresh=1`) e retomar no mesmo `<audio>` antes de considerar o IFrame do YouTube. O fallback do YouTube só é iniciado quando a página está visível; se o sistema pausar o IFrame, o Media Session reflete `paused` e não há retomada automática. Os handlers `play`, `pause`, `previoustrack`, `nexttrack` e `seekto` controlam o player real, e `playbackState` só vira `playing` em evento real de reprodução (não antes de `audio.play()` resolver).
- **URLs do YouTube expiram:** respeite o cache de 240 s e o `refresh=1`; não trate a URL extraída como permanente.
- **Dependência do yt-dlp/YouTube:** a busca e a extração dependem do contrato atual do YouTube; falhas externas retornam 500 com o texto do erro. Evite mudar opções do `yt-dlp` sem testar busca, extração e fallback.
- **Exposição de arquivos:** `app.mount("/", StaticFiles(directory="."))` no fim de `main.py` serve a raiz do repositório, incluindo `allowed_users.json` e `main.py`. **Decisão consciente do projeto: isso é aceitável; não restrinja.** Ainda assim, não imprimir nem expor conteúdo de credenciais ao mexer no código.
- **Idioma e estilo:** textos da interface e mensagens de erro em português (pt-BR); JS sem framework/build; contratos do front/back trocam `{ tracks }`, `{ url }` e `{ token }`.
- `README.md` documenta o comportamento esperado (12 resultados na busca inicial, até 100 na busca por artista, filtragem por artista).
- **Arquivos antigos:** as exclusões de `artista_old.html` e `index _old.html` são intencionais; não restaurá-los. `__pycache__/main.cpython-314.pyc` está versionado apesar do `.gitignore`.
- **Verificação:** a suíte fica em `tests/` (`test_audio_selection.py`, `test_search.py`, `test_routes.py`, `test_artista_page.py`, `test_frontend_playback.py`), usando `pytest` e `fastapi.testclient.TestClient`; toda mudança deve vir acompanhada de teste. Os testes de frontend executam o JS real com Node (`tests/artista_harness.mjs`, `tests/player_harness.mjs`) e são pulados se `node` não estiver disponível. Os testes nunca leem o `allowed_users.json` real (usam `tmp_path`).

## Pontos em aberto

- Nenhum ponto funcional em aberto no momento. Há um aviso de depreciação do `TestClient` do FastAPI sobre `httpx` (dependência do ambiente, não falha).
- Limitação de ambiente: se o navegador bloquear `audio.play()` ou o sistema suspender o IFrame do YouTube em segundo plano/tela bloqueada, a continuidade depende do navegador/SO; o app não simula toques nem contorna políticas de autoplay.
