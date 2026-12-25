# Plano de testes do MySound

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Criar uma suíte de testes com `pytest` que congele o comportamento atual de seleção de áudio, busca e rotas, e implemente com TDD a remoção do artista padrão de `artista.html`.

**Architecture:** Testes de backend em Python usando `pytest` e `fastapi.testclient.TestClient` (o `httpx` necessário já está em `requirements.txt`). Testes dependentes do `yt-dlp` substituem `yt_dlp.YoutubeDL` por monkeypatch. Testes de `artista.html` verificam o HTML/JS entregue pelo app sem navegador. Nenhum teste toca `allowed_users.json` real nem a rede.

**Tech Stack:** Python 3.10+, `pytest`, FastAPI `TestClient`, `httpx`, monkeypatch.

**Spec:** Decisões do usuário nesta conversa + `CLAUDE.md` (regras do projeto).

## Global Constraints

- Teto de qualidade: 96 kbps; nunca selecionar nem oferecer áudio acima disso.
- Não alterar a tolerância de 104 kbps (`main.py:278`) nem os fallbacks sem autorização explícita do usuário.
- Manter `render.yaml` e `httpx` em `requirements.txt`; não quebrar o deploy no Render/GitHub.
- Não restaurar `artista_old.html` nem `index _old.html`.
- `StaticFiles` servindo a raiz é decisão consciente: não restringir.
- Não mudar comportamento do app além das decisões do usuário.
- Não ler nem expor `.env`, chaves ou credenciais; testes nunca leem `allowed_users.json` real.
- Dependências de teste só serão instaladas após confirmação do usuário.
- Sem commits sem pedido explícito.

## Review Focus

- Formatos somente-áudio com bitrate ausente ou apenas acima de 96 kbps: não podem resultar em stream >96; definir 404 quando não houver opção válida.
- Entradas de busca nulas, sem `id` ou sem thumbnail: devem ser ignoradas/preenchidas sem quebrar a resposta.
- Sessão ausente, inválida ou expirada em `/api/tracks*`: deve continuar retornando 401.
- Persistência de usuários em testes: precisa usar `tmp_path`, nunca o `allowed_users.json` real.
- `artista.html` sem `?cantor=`: não deve disparar `POST /api/tracks` automaticamente nem exibir artista fixo.

---

## Estrutura de arquivos

- Criar: `requirements-dev.txt` — dependência de teste `pytest` (instalação somente após confirmação).
- Criar: `tests/conftest.py` — fixtures compartilhadas: `TestClient`, `USERS_FILE` temporário, limpeza de `main.sessions`/`main.cache`, autenticação mockada quando necessário.
- Criar: `tests/test_audio_selection.py` — `pick_light_audio_url` e teto de bitrate.
- Criar: `tests/test_search.py` — `POST /api/tracks` e filtragem de artista.
- Criar: `tests/test_routes.py` — páginas, autenticação e `GET /api/tracks/{id}`.
- Criar: `tests/test_artista_page.py` — `artista.html` sem `?cantor=`.
- Modificar (somente Task 4): `artista.html` — remover artista padrão.

## Task 1: Seleção de áudio e teto de 96 kbps

**Files:**
- Create: `tests/test_audio_selection.py`
- Modify: `main.py` (somente se o usuário autorizar ajustar 104/fallbacks)

**Interfaces:**
- Consumes: `main.pick_light_audio_url(info: dict) -> str` (define `main.py:265`).
- Produces: nada para tarefas seguintes.

**Gate de aprovação:** os testes de teto estrito (Step 3) vão falhar hoje por causa da tolerância de 104 e dos fallbacks. Antes do Step 4, confirmar com o usuário se a autorização para alterar `main.py:278` e os fallbacks é concedida e qual deve ser o comportamento sem opção válida (proposta: 404).

- [x] **Step 1: Criar `tests/test_audio_selection.py` com os testes de comportamento atual**

Testes:
- `test_prefers_highest_audio_only_at_or_below_96`: formatos somente-áudio 48k, 96k e 128k → retorna URL de 96k.
- `test_ignores_video_formats`: formato com vídeo e áudio 128k + somente-áudio 64k → retorna 64k.
- `test_uses_under_104_tolerance_currently`: formatos 48k e 101k → hoje retorna 101k (documenta a contradição).
- `test_falls_back_to_any_audio_currently`: apenas 128k → hoje retorna 128k (documenta o fallback).
- `test_raises_404_when_no_url`: sem formatos e sem `info["url"]` → `HTTPException` 404.
- `test_ignores_none_codecs_when_url_missing`: formatos com `vcodec == "none"` mas sem `url` não são selecionados.

- [x] **Step 2: Rodar e registrar o resultado atual**

Run: `venv/bin/python -m pytest tests/test_audio_selection.py -v`
Expected: todos PASS (pinam o comportamento atual, inclusive a tolerância de 104 e o fallback para 128k).

- [x] **Step 3: Adicionar testes do teto estrito (TDD vermelho)**

Testes (devem refletir a regra "nunca acima de 96"):
- `test_never_selects_above_96`: formatos 48k e 101k → espera 48k.
- `test_returns_404_when_only_above_96`: apenas 128k → espera 404.
- `test_rejects_unknown_bitrate_when_only_option`: somente-áudio sem `abr`/`tbr` → espera 404 (ou regra que o usuário confirmar).
- `test_info_url_fallback_respects_limit`: sem somente-áudio e `info["url"]` com bitrate conhecido >96 → espera 404.

Run: `venv/bin/python -m pytest tests/test_audio_selection.py -v`
Expected: os novos testes falham (a implementação ainda usa 104/fallbacks).

- [x] **Step 4: Implementar a seleção estrita somente após autorização**

Alterar `pick_light_audio_url` e/ou `main.py:434` para selecionar apenas streams com bitrate conhecido `<= 96`, preferindo o maior; sem opção válida, lançar `HTTPException(404, "Stream de áudio não encontrado")`. Não alterar mais nada.

Run: `venv/bin/python -m pytest tests/test_audio_selection.py -v`
Expected: todos PASS.

---

## Task 2: Fluxo de busca

**Files:**
- Create: `tests/test_search.py`
- Modify: nenhum

**Interfaces:**
- Consumes: `POST /api/tracks` (`main.py:470`), `SearchRequest(query, artist_search)`, `main.matches_artist(artist, title, creator)`.
- Produces: fixture de `FakeYoutubeDL` reutilizada em `tests/test_routes.py`.

- [x] **Step 1: Escrever testes com `yt_dlp.YoutubeDL` substituído**

Testes:
- `test_empty_query_returns_empty_list_sem_ytdlp`: query `"   "` → `{"tracks": []}` e `YoutubeDL` não é chamado.
- `test_normal_search_uses_ytsearch12_and_maps_fields`: captura `opts` e argumento de `extract_info`; espera `ytsearch12:consulta` e `extract_flat=True`; verifica `id`, `title`, `artist` (`uploader`/`channel`), `duration` formatada e `thumbnail`.
- `test_artist_search_uses_ytsearch100_and_filters_non_matching`: `artist_search=True` → `ytsearch100:...`; entrada de outro artista é filtrada por `matches_artist`.
- `test_search_returns_500_on_ytdlp_error`: exceção do `yt-dlp` → HTTP 500 com `detail` começando por `"Erro na busca"`.
- `test_artist_search_ignores_entries_without_id`: entradas `None` ou sem `id` não aparecem.

Run: `venv/bin/python -m pytest tests/test_search.py -v`
Expected: PASS (testes pinam o comportamento atual).

---

## Task 3: Rotas principais e autenticação

**Files:**
- Create: `tests/test_routes.py`
- Create: `tests/conftest.py`
- Modify: nenhum

**Interfaces:**
- Consumes: `main.app`, `USERS_FILE`, `sessions`, `cache`, `CACHE_TTL_SECONDS`, `GET /`, `GET /artista.html`, `GET /icon.svg`, `/api/auth/*`, `GET /api/tracks/{track_id}`.
- Produces: fixture `client` e `tmp_users_file` para a Task 4.

- [x] **Step 1: Criar `tests/conftest.py`**

Fixtures:
- `isolated_state`: aponta `main.USERS_FILE` para `tmp_path / "allowed_users.json"`, limpa `main.sessions` e `main.cache`, restaura ao final.
- `client`: `TestClient(main.app)` com `isolated_state`.
- `auth_headers`: cria token válido via `main.create_session("teste")`.

- [x] **Step 2: Escrever testes das rotas**

Testes:
- `test_serves_index_artista_and_icon`: `/` contém `MySound`; `/artista.html` retorna 200; `/icon.svg` retorna `image/svg+xml`.
- `test_auth_status_without_users`: arquivo temporário ausente → `has_users` é `False`.
- `test_setup_creates_user_and_login_works`: `POST /api/auth/setup` retorna token; `status` passa a `has_users: true`; login com a senha funciona e login errado retorna 401; duplicate é rejeitado (400); senha curta (400).
- `test_setup_respects_max_users`: após `MAX_USERS` usuários, novo setup retorna 403.
- `test_tracks_requires_valid_bearer`: sem header e com token inválido/expirado → 401.
- `test_get_track_returns_url_and_uses_cache`: com `YoutubeDL` falso, primeira chamada a `/api/tracks/{id}` retorna `{"url": ...}`; segunda idêntica não chama `YoutubeDL` de novo; `?refresh=1` chama de novo.
- `test_get_track_404_when_not_found`: `extract_info` retorna `None` → 404.
- `test_get_track_500_on_ytdlp_error`: exceção → 500 com `detail` começando por `"Erro ao extrair áudio"`.

Run: `venv/bin/python -m pytest tests/test_routes.py -v`
Expected: PASS.

---

## Task 4: Remover artista padrão de `artista.html` (decisão 6)

**Files:**
- Create: `tests/test_artista_page.py`
- Modify: `artista.html`

**Interfaces:**
- Consumes: arquivo `artista.html` servido por `GET /artista.html`; parâmetro `?cantor=`.
- Produces: nada para outras tarefas.

- [x] **Step 1: Escrever teste vermelho**

Testes em `tests/test_artista_page.py`:
- `test_artista_page_has_no_default_artist`: conteúdo de `artista.html` não contém `"Fred & Fabrício"`.
- `test_artista_page_without_cantor_does_not_auto_load`: o bootstrap só chama `loadArtist100` se `params.get('cantor')` estiver presente; sem parâmetro, o título da seção orienta a buscar um artista/termo e nenhum `loadArtist100(...)` é chamado automaticamente.
- `test_artista_page_with_cantor_still_loads`: quando `?cantor=Artista X` é informado, o bootstrap chama `loadArtist100("Artista X")`.

Run: `venv/bin/python -m pytest tests/test_artista_page.py -v`
Expected: os dois primeiros FAIL (artista fixo existe hoje); o terceiro PASS.

- [x] **Step 2: Implementar a menor mudança em `artista.html`**

Substituir o trecho final que usa `params.get('cantor') || 'Fred & Fabrício'` por: ler `const initialArtist = params.get('cantor')`; se existir e não estiver vazio, chamar `loadArtist100(initialArtist)`; caso contrário, exibir mensagem pedindo que o usuário pesquise um artista/termo, sem chamar a API.

Run: `venv/bin/python -m pytest tests/test_artista_page.py -v`
Expected: todos PASS.

- [x] **Step 3: Rodar a suíte inteira**

Run: `venv/bin/python -m pytest -v`
Expected: todos PASS.

---

## Dependência pendente de confirmação

- Adicionar `pytest` em `requirements-dev.txt` (ou em `requirements.txt`, se você preferir) e instalar no `venv` somente após sua aprovação.
- `httpx` já está instalado no `venv` e em `requirements.txt`; não é necessário instalar nada para `TestClient` além do `pytest`.
