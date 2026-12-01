const authGate = document.getElementById('authGate');
const appShell = document.getElementById('appShell');
const loginForm = document.getElementById('loginForm');
const loginEmailInput = document.getElementById('loginEmail');
const loginPasswordInput = document.getElementById('loginPassword');
const authStatus = document.getElementById('authStatus');

const initialSetupBox = document.getElementById('initialSetupBox');
const setupForm = document.getElementById('setupForm');
const setupEmailInput = document.getElementById('setupEmail');
const setupPasswordInput = document.getElementById('setupPassword');
const setupStatus = document.getElementById('setupStatus');

const loggedUserEmailEl = document.getElementById('loggedUserEmail');
const logoutBtn = document.getElementById('logoutBtn');

const audio = document.getElementById('audio');
const playBtn = document.getElementById('playBtn');
const prevBtn = document.getElementById('prevBtn');
const nextBtn = document.getElementById('nextBtn');
const seekBar = document.getElementById('seekBar');
const volumeBar = document.getElementById('volumeBar');

const searchForm = document.getElementById('searchForm');
const searchInput = document.getElementById('searchInput');
const resultsGrid = document.getElementById('resultsGrid');
const sectionTitle = document.getElementById('sectionTitle');
const currentTitle = document.getElementById('currentTitle');
const currentArtist = document.getElementById('currentArtist');
const currentThumb = document.getElementById('currentThumb');
const currentTimeEl = document.getElementById('currentTime');
const totalTimeEl = document.getElementById('totalTime');

let authToken =
  localStorage.getItem('mysound_token') ||
  sessionStorage.getItem('mysound_token') ||
  '';
let loggedEmail =
  localStorage.getItem('mysound_email') ||
  sessionStorage.getItem('mysound_email') ||
  '';

if (authToken) {
  localStorage.setItem('mysound_token', authToken);
  sessionStorage.setItem('mysound_token', authToken);
}
if (loggedEmail) {
  localStorage.setItem('mysound_email', loggedEmail);
  sessionStorage.setItem('mysound_email', loggedEmail);
}

let queue = [];
let currentIndex = 0;
let retriedCurrentTrack = false;
let initialSearchDone = false;
let activeTrackId = null;
let lastKnownTime = 0;
let isSeeking = false;

const sessionUrlCache = new Map();

// Garante carregamento contínuo de buffer em segundo plano
audio.preload = 'auto';

// --- Integração Nativa com Sistema Mobile (MediaSession) ---
// Permite tocar minimizado, aceita beeps de apps (99, iFood, WhatsApp)
// e pausa automaticamente se o Instagram/YouTube pedir foco total de áudio.
function setupMediaSession(track) {
  if (!('mediaSession' in navigator) || !track) return;

  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: track.title || 'MySound',
      artist: track.artist || 'Artista',
      album: 'MySound Estúdio Pessoal',
      artwork: track.thumbnail
        ? [{ src: track.thumbnail, sizes: '512x512', type: 'image/jpeg' }]
        : [{ src: '/icon.svg', sizes: '512x512', type: 'image/svg+xml' }]
    });

    navigator.mediaSession.setActionHandler('play', () => {
      playTrack();
    });

    navigator.mediaSession.setActionHandler('pause', () => {
      pauseTrack();
    });

    navigator.mediaSession.setActionHandler('previoustrack', () => {
      prevTrack();
    });

    navigator.mediaSession.setActionHandler('nexttrack', () => {
      nextTrack();
    });

    navigator.mediaSession.setActionHandler('seekto', (details) => {
      if (details.seekTime !== undefined && audio.duration) {
        audio.currentTime = details.seekTime;
        lastKnownTime = details.seekTime;
      }
    });
  } catch (err) {}
}

function authHeaders(extra = {}) {
  const headers = { ...extra };

  if (authToken) {
    headers.Authorization = `Bearer ${authToken}`;
  }

  return headers;
}

function getErrorMessage(data, fallback) {
  const detail = data && data.detail;

  if (typeof detail === 'string' && detail.trim()) {
    return detail;
  }

  if (Array.isArray(detail)) {
    const messages = detail.map((item) => {
      if (typeof item === 'string') {
        return item;
      }

      if (item && typeof item === 'object') {
        return item.msg || item.message || item.error || JSON.stringify(item);
      }

      return String(item);
    }).filter(Boolean);

    return messages.length ? messages.join(' | ') : fallback;
  }

  if (detail && typeof detail === 'object') {
    return detail.message || detail.msg || detail.error || JSON.stringify(detail);
  }

  return fallback;
}

async function readResponseJson(response) {
  try {
    return await response.json();
  } catch (error) {
    return {};
  }
}

async function checkAuthStatus() {
  try {
    const response = await fetch('/api/auth/status');
    const data = await readResponseJson(response);

    if (!response.ok) {
      throw new Error('Não foi possível verificar o acesso.');
    }

    const hasUsers = data.has_users === true;

    loginForm.classList.toggle('hidden', !hasUsers);
    if (initialSetupBox) {
      initialSetupBox.classList.toggle('hidden', hasUsers);
    }
  } catch (error) {
    console.error('Erro ao verificar o estado do acesso:', error);
    loginForm.classList.remove('hidden');
    if (initialSetupBox) {
      initialSetupBox.classList.add('hidden');
    }
    authStatus.textContent = 'Não foi possível conectar ao servidor.';
  }
}

function showAuthScreen(message = '') {
  appShell.classList.add('hidden');
  authGate.classList.remove('hidden');
  authStatus.textContent = message;
  checkAuthStatus();
}

function showAppScreen(email) {
  loggedEmail = email;
  loggedUserEmailEl.textContent = email;

  authGate.classList.add('hidden');
  appShell.classList.remove('hidden');

  if (!initialSearchDone) {
    initialSearchDone = true;
    searchTrack('lofi hip hop beats', false);
  }
}

loginForm.addEventListener('submit', async (event) => {
  event.preventDefault();

  const login = loginEmailInput.value.trim();
  const password = loginPasswordInput.value;

  authStatus.textContent = 'Entrando...';

  try {
    const response = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: login, password })
    });

    const data = await readResponseJson(response);

    if (!response.ok) {
      authStatus.textContent = getErrorMessage(
        data,
        'Login ou senha inválidos.'
      );
      return;
    }

    authToken = data.token;
    loggedEmail = data.username || data.email || login;

    localStorage.setItem('mysound_token', authToken);
    localStorage.setItem('mysound_email', loggedEmail);
    sessionStorage.setItem('mysound_token', authToken);
    sessionStorage.setItem('mysound_email', loggedEmail);

    loginPasswordInput.value = '';
    authStatus.textContent = '';

    showAppScreen(loggedEmail);
  } catch (error) {
    console.error('Erro ao entrar:', error);
    authStatus.textContent = 'Erro de conexão ao tentar entrar.';
  }
});

if (setupForm) {
  setupForm.addEventListener('submit', async (event) => {
    event.preventDefault();

    const email = setupEmailInput.value.trim();
    const password = setupPasswordInput.value;

    setupStatus.textContent = 'Criando acesso...';

    try {
      const response = await fetch('/api/auth/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password })
      });

      const data = await readResponseJson(response);

      if (!response.ok) {
        setupStatus.textContent = getErrorMessage(
          data,
          'Não foi possível criar o acesso.'
        );
        return;
      }

      authToken = data.token;
      loggedEmail = data.username || data.email || email;

      localStorage.setItem('mysound_token', authToken);
      localStorage.setItem('mysound_email', loggedEmail);
      sessionStorage.setItem('mysound_token', authToken);
      sessionStorage.setItem('mysound_email', loggedEmail);

      setupEmailInput.value = '';
      setupPasswordInput.value = '';
      setupStatus.textContent = '';

      showAppScreen(loggedEmail);
    } catch (error) {
      console.error('Erro ao criar o acesso:', error);
      setupStatus.textContent = 'Erro de conexão ao criar o acesso.';
    }
  });
}

logoutBtn.addEventListener('click', () => {
  audio.pause();

  authToken = '';
  loggedEmail = '';
  loggedUserEmailEl.textContent = '';

  localStorage.removeItem('mysound_token');
  localStorage.removeItem('mysound_email');
  sessionStorage.removeItem('mysound_token');
  sessionStorage.removeItem('mysound_email');

  showAuthScreen('Você saiu da sua sessão.');
});

// --- Player e Busca ---

function formatTime(seconds) {
  if (!seconds || isNaN(seconds)) {
    return '0:00';
  }

  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = Math.floor(seconds % 60);

  return `${minutes}:${remainingSeconds < 10 ? '0' : ''}${remainingSeconds}`;
}

function shuffleTracks(tracks) {
  const shuffled = [...tracks];

  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }

  return shuffled;
}

function renderResults(tracks, searchedQuery = '') {
  resultsGrid.innerHTML = '';

  if (!tracks || tracks.length === 0) {
    resultsGrid.innerHTML =
      '<p style="color: #94a3b8;">Nenhuma música encontrada para essa busca.</p>';
    return;
  }

  tracks.forEach((track, index) => {
    const card = document.createElement('div');
    card.className = 'music-card';

    const title = track.title || 'Sem título';
    const artist = track.artist || 'Artista';
    const duration = track.duration || '';

    const thumbHtml = track.thumbnail
      ? `<img src="${track.thumbnail}" alt="${title}" loading="lazy">`
      : '<div class="thumb-placeholder">♪</div>';

    const artistPageUrl = `/artista.html?cantor=${encodeURIComponent(artist)}`;

    card.innerHTML = `
      <div class="thumb-wrapper">
        ${thumbHtml}
        ${duration ? `<span class="duration">${duration}</span>` : ''}
      </div>
      <div class="music-info">
        <h3 class="music-title">${title}</h3>
        <p class="artist-name">${artist}</p>
        <div style="display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px;">
          <button type="button" class="artist-more-btn btn-same-page" style="margin-top: 0;">Ver músicas deste artista</button>
          <a href="${artistPageUrl}" class="artist-more-btn btn-100-page" style="margin-top: 0; text-decoration: none; display: inline-block;">100 músicas →</a>
        </div>
      </div>
    `;

    card.addEventListener('click', () => {
      currentIndex = index;
      loadNextTrack(currentIndex);
    });

    card.querySelector('.btn-same-page').addEventListener('click', (event) => {
      event.stopPropagation();
      searchTrack(artist, false, true);
    });

    card.querySelector('.btn-100-page').addEventListener('click', (event) => {
      event.stopPropagation();
      audio.pause();
    });

    resultsGrid.appendChild(card);
  });
}

async function fetchTrack(id, forceFresh = false) {
  if (!forceFresh && sessionUrlCache.has(id)) {
    return sessionUrlCache.get(id);
  }

  const refreshQuery = forceFresh ? '?refresh=1' : '';
  const response = await fetch(
    `/api/tracks/${encodeURIComponent(id)}${refreshQuery}`,
    { headers: authHeaders() }
  );

  if (response.status === 401 || response.status === 403) {
    showAuthScreen('Sessão expirada. Entre novamente.');
    throw new Error('Sessão inválida.');
  }

  if (!response.ok) {
    throw new Error(`Erro HTTP ${response.status}`);
  }

  const data = await response.json();

  if (data.url) {
    sessionUrlCache.set(id, data.url);
  }

  return data.url;
}

// Pré-carrega a próxima música da fila em segundo plano enquanto a atual toca
function prefetchNextTrack(index) {
  if (queue.length <= 1) return;
  const nextIndex = (index + 1) % queue.length;
  const nextItem = queue[nextIndex];
  if (nextItem && !sessionUrlCache.has(nextItem.id)) {
    fetchTrack(nextItem.id).catch(() => {});
  }
}

async function loadNextTrack(index = 0) {
  const track = queue[index];

  if (!track) {
    return;
  }

  activeTrackId = track.id;
  retriedCurrentTrack = false;
  lastKnownTime = 0;

  seekBar.value = 0;
  currentTimeEl.textContent = '0:00';
  totalTimeEl.textContent = track.duration || '0:00';

  currentTitle.textContent = track.title || 'Carregando faixa...';
  currentArtist.textContent = track.artist || '';
  currentThumb.innerHTML = track.thumbnail
    ? `<img src="${track.thumbnail}" alt="" style="width:100%;height:100%;object-fit:cover;">`
    : '♪';

  playBtn.textContent = '⏳';
  setupMediaSession(track);

  try {
    const audioUrl = await fetchTrack(track.id);

    if (activeTrackId !== track.id) {
      return;
    }

    if (!audioUrl) {
      throw new Error('O servidor não retornou o endereço do áudio.');
    }

    audio.src = audioUrl;
    audio.volume = Number(volumeBar.value);
    audio.load();
    await audio.play();

    playBtn.textContent = '⏸️';
    prefetchNextTrack(index);
  } catch (error) {
    console.error('Erro ao reproduzir áudio:', error);
    playBtn.textContent = '▶️';
  }
}

// Se o stream precisar reconectar enquanto baixa em segundo plano,
// retoma exatamente do segundo onde estava (lastKnownTime) sem voltar para o início!
audio.addEventListener('error', async () => {
  const track = queue[currentIndex];

  if (!track || retriedCurrentTrack) {
    playBtn.textContent = '▶️';
    return;
  }

  retriedCurrentTrack = true;
  const resumeSecond = lastKnownTime;
  sessionUrlCache.delete(track.id);

  try {
    const freshUrl = await fetchTrack(track.id, true);

    if (freshUrl && activeTrackId === track.id) {
      audio.src = freshUrl;
      audio.load();

      if (resumeSecond > 1) {
        audio.addEventListener(
          'loadedmetadata',
          () => {
            if (resumeSecond < (audio.duration || Infinity)) {
              audio.currentTime = resumeSecond;
            }
          },
          { once: true }
        );
      }

      await audio.play();
      playBtn.textContent = '⏸️';
    }
  } catch (error) {
    console.error('Falha ao renovar o áudio:', error);
    playBtn.textContent = '▶️';
  }
});

// Sincroniza o botão e o MediaSession quando outro app (Instagram/YouTube) pausa o áudio
audio.addEventListener('play', () => {
  playBtn.textContent = '⏸️';
  if ('mediaSession' in navigator) {
    navigator.mediaSession.playbackState = 'playing';
  }
});

audio.addEventListener('pause', () => {
  if (!audio.ended) {
    playBtn.textContent = '▶️';
    if ('mediaSession' in navigator) {
      navigator.mediaSession.playbackState = 'paused';
    }
  }
});

audio.addEventListener('waiting', () => {
  playBtn.textContent = '⏳';
});

audio.addEventListener('playing', () => {
  playBtn.textContent = '⏸️';
});

function playTrack() {
  audio.play().catch(() => {});
  playBtn.textContent = '⏸️';
}

function pauseTrack() {
  audio.pause();
  playBtn.textContent = '▶️';
}

function nextTrack() {
  if (queue.length === 0) {
    return;
  }

  currentIndex = (currentIndex + 1) % queue.length;
  loadNextTrack(currentIndex);
}

function prevTrack() {
  if (queue.length === 0) {
    return;
  }

  currentIndex = (currentIndex - 1 + queue.length) % queue.length;
  loadNextTrack(currentIndex);
}

audio.addEventListener('timeupdate', () => {
  if (audio.duration && !isSeeking) {
    if (audio.currentTime > 0) {
      lastKnownTime = audio.currentTime;
    }
    seekBar.value = (audio.currentTime / audio.duration) * 100;
    currentTimeEl.textContent = formatTime(audio.currentTime);
    totalTimeEl.textContent = formatTime(audio.duration);
  }
});

seekBar.addEventListener('mousedown', () => {
  isSeeking = true;
});

seekBar.addEventListener('touchstart', () => {
  isSeeking = true;
}, { passive: true });

seekBar.addEventListener('change', () => {
  if (audio.duration) {
    const newTime = (Number(seekBar.value) / 100) * audio.duration;
    lastKnownTime = newTime;
    audio.currentTime = newTime;
  }
  isSeeking = false;
});

audio.addEventListener('ended', () => {
  lastKnownTime = 0;
  nextTrack();
});

volumeBar.addEventListener('input', () => {
  audio.volume = Number(volumeBar.value);
});

async function searchTrack(query, autoPlay = false, artistSearch = false) {
  sectionTitle.textContent = artistSearch
    ? `Buscando músicas de "${query}"...`
    : `Buscando intérpretes de "${query}"...`;

  resultsGrid.innerHTML =
    '<p style="color: #94a3b8;">Carregando faixas...</p>';

  try {
    const response = await fetch('/api/tracks', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        query,
        artist_search: artistSearch
      })
    });

    if (response.status === 401 || response.status === 403) {
      showAuthScreen('Sessão expirada. Entre novamente.');
      return;
    }

    if (!response.ok) {
      throw new Error(`Erro HTTP ${response.status}`);
    }

    const data = await response.json();

    if (artistSearch) {
      audio.pause();
      audio.removeAttribute('src');
      audio.load();

      playBtn.textContent = '▶️';
      currentTitle.textContent = 'Escolha uma apresentação';
      currentArtist.textContent = `Músicas de ${query}`;
      currentThumb.textContent = '♪';
    }

    const foundTracks = data.tracks || [];

    queue = artistSearch
      ? shuffleTracks(foundTracks)
      : foundTracks;

    currentIndex = 0;

    const topArtistName = foundTracks.length > 0 ? foundTracks[0].artist : query;
    const artist100Url = `/artista.html?cantor=${encodeURIComponent(query)}`;

    sectionTitle.innerHTML = artistSearch
      ? `${queue.length} músicas encontradas de "${query}" — ordem aleatória &nbsp;•&nbsp; <a href="${artist100Url}" style="color: #60a5fa; text-decoration: underline; font-size: 0.92rem;">Abrir página exclusiva de 100 músicas →</a>`
      : `${queue.length} intérpretes encontrados para "${query}" &nbsp;•&nbsp; <a href="${artist100Url}" style="color: #60a5fa; text-decoration: underline; font-size: 0.92rem;">Ver 100 músicas de "${topArtistName}" →</a>`;

    renderResults(queue, query);

    if (autoPlay && queue.length > 0) {
      loadNextTrack(0);
    }
  } catch (error) {
    console.error('Erro na busca:', error);
    sectionTitle.textContent = 'Não foi possível concluir a busca';
    resultsGrid.innerHTML =
      '<p style="color: #94a3b8;">Tente novamente em alguns instantes.</p>';
  }
}

searchForm.addEventListener('submit', (event) => {
  event.preventDefault();

  const query = searchInput.value.trim();

  if (query) {
    searchTrack(query, false);
  }
});

playBtn.addEventListener('click', () => {
  if (!audio.src) {
    if (queue.length > 0) {
      loadNextTrack(currentIndex);
    }
    return;
  }

  if (audio.paused) {
    playTrack();
  } else {
    pauseTrack();
  }
});

prevBtn.addEventListener('click', prevTrack);
nextBtn.addEventListener('click', nextTrack);

if (authToken && loggedEmail) {
  showAppScreen(loggedEmail);
} else {
  showAuthScreen();
}