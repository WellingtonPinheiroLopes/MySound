// --- Proteção para Celular: Impede que o navegador pause ao minimizar ou bloquear a tela ---
(function enableBackgroundAudioProtection() {
  try {
    Object.defineProperty(document, 'hidden', {
      configurable: true,
      get: function () { return false; }
    });
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: function () { return 'visible'; }
    });
    Object.defineProperty(document, 'webkitHidden', {
      configurable: true,
      get: function () { return false; }
    });

    const blockVisibilityEvents = (event) => {
      event.stopImmediatePropagation();
    };

    document.addEventListener('visibilitychange', blockVisibilityEvents, true);
    document.addEventListener('webkitvisibilitychange', blockVisibilityEvents, true);
    window.addEventListener('pagehide', blockVisibilityEvents, true);
    window.addEventListener('blur', blockVisibilityEvents, true);
  } catch (err) {}
})();

let bgAudioCtx = null;
let wakeLockSentinel = null;

async function keepMobileAudioChannelAwake() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (AudioCtx) {
      if (!bgAudioCtx) {
        bgAudioCtx = new AudioCtx();
        const osc = bgAudioCtx.createOscillator();
        const gain = bgAudioCtx.createGain();
        gain.gain.value = 0.0001;
        osc.connect(gain);
        gain.connect(bgAudioCtx.destination);
        osc.start();
      }
      if (bgAudioCtx.state === 'suspended') {
        await bgAudioCtx.resume();
      }
    }
    if ('wakeLock' in navigator && !wakeLockSentinel) {
      wakeLockSentinel = await navigator.wakeLock.request('screen').catch(() => null);
    }
  } catch (e) {}
}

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
}
if (loggedEmail) {
  localStorage.setItem('mysound_email', loggedEmail);
}

let queue = [];
let currentIndex = 0;
let retriedCurrentTrack = false;
let initialSearchDone = false;
let userPausedManually = false;

const sessionUrlCache = new Map();

function updateLockScreenControls(track, isPlaying = true) {
  if (!('mediaSession' in navigator) || !track) return;
  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: track.title || 'MySound',
      artist: track.artist || 'Artista',
      album: 'MySound Player',
      artwork: track.thumbnail
        ? [{ src: track.thumbnail, sizes: '512x512', type: 'image/jpeg' }]
        : [{ src: '/icon.svg', sizes: '512x512', type: 'image/svg+xml' }]
    });
    navigator.mediaSession.playbackState = isPlaying ? 'playing' : 'paused';
    navigator.mediaSession.setActionHandler('play', playTrack);
    navigator.mediaSession.setActionHandler('pause', pauseTrack);
    navigator.mediaSession.setActionHandler('previoustrack', prevTrack);
    navigator.mediaSession.setActionHandler('nexttrack', nextTrack);
  } catch (e) {}
}

// --- Motor de Contingência (Só entra se o stream nativo não responder) ---
let ytPlayer = null;
let ytReady = false;
let usingYtFallback = false;
let ytTimer = null;
let pendingYtVideoId = null;

function initYoutubeFallbackEngine() {
  if (document.getElementById('ytHiddenContainer')) return;

  const hiddenDiv = document.createElement('div');
  hiddenDiv.id = 'ytHiddenContainer';
  hiddenDiv.style.cssText =
    'position:fixed;bottom:0;right:0;width:1px;height:1px;opacity:0.01;pointer-events:none;z-index:-1;overflow:hidden;';
  const playerTarget = document.createElement('div');
  playerTarget.id = 'ytHiddenPlayer';
  hiddenDiv.appendChild(playerTarget);
  document.body.appendChild(hiddenDiv);

  const tag = document.createElement('script');
  tag.src = 'https://www.youtube.com/iframe_api';
  document.head.appendChild(tag);
}

window.onYouTubeIframeAPIReady = function () {
  ytPlayer = new YT.Player('ytHiddenPlayer', {
    height: '1',
    width: '1',
    playerVars: {
      autoplay: 1,
      controls: 0,
      disablekb: 1,
      fs: 0,
      modestbranding: 1,
      playsinline: 1,
      rel: 0
    },
    events: {
      onReady: () => {
        ytReady = true;
        ytPlayer.setVolume(Number(volumeBar.value) * 100);
        if (pendingYtVideoId) {
          const vid = pendingYtVideoId;
          pendingYtVideoId = null;
          playViaYoutubeFallback(vid);
        }
      },
      onStateChange: (event) => {
        if (!usingYtFallback) return;
        const track = queue[currentIndex];
        if (event.data === YT.PlayerState.PLAYING) {
          playBtn.textContent = '⏸️';
          keepMobileAudioChannelAwake();
          updateLockScreenControls(track, true);
          startYtProgressLoop();
        } else if (event.data === YT.PlayerState.PAUSED) {
          if (!userPausedManually) {
            setTimeout(() => {
              if (!userPausedManually && usingYtFallback && ytReady && ytPlayer) {
                ytPlayer.playVideo();
              }
            }, 150);
            return;
          }
          playBtn.textContent = '▶️';
          updateLockScreenControls(track, false);
        } else if (event.data === YT.PlayerState.ENDED) {
          stopYtProgressLoop();
          nextTrack();
        }
      },
      onError: () => {
        if (usingYtFallback) {
          nextTrack();
        }
      }
    }
  });
};

function startYtProgressLoop() {
  stopYtProgressLoop();
  ytTimer = setInterval(() => {
    if (!usingYtFallback || !ytPlayer || !ytReady) return;
    const cur = ytPlayer.getCurrentTime ? ytPlayer.getCurrentTime() : 0;
    const dur = ytPlayer.getDuration ? ytPlayer.getDuration() : 0;
    if (dur > 0) {
      seekBar.value = (cur / dur) * 100;
      currentTimeEl.textContent = formatTime(cur);
      totalTimeEl.textContent = formatTime(dur);
    }
  }, 500);
}

function stopYtProgressLoop() {
  if (ytTimer) {
    clearInterval(ytTimer);
    ytTimer = null;
  }
}

function playViaYoutubeFallback(videoId) {
  usingYtFallback = true;
  userPausedManually = false;
  audio.pause();
  audio.removeAttribute('src');

  if (!ytReady || !ytPlayer || typeof ytPlayer.loadVideoById !== 'function') {
    pendingYtVideoId = videoId;
    initYoutubeFallbackEngine();
    return;
  }

  ytPlayer.setVolume(Number(volumeBar.value) * 100);
  ytPlayer.loadVideoById(videoId);
  ytPlayer.playVideo();
}

function stopYoutubeFallback() {
  usingYtFallback = false;
  stopYtProgressLoop();
  if (ytReady && ytPlayer && typeof ytPlayer.stopVideo === 'function') {
    ytPlayer.stopVideo();
  }
}

initYoutubeFallbackEngine();

// --- Autenticação ---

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
  userPausedManually = true;
  audio.pause();
  stopYoutubeFallback();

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

    const targetArtist = searchedQuery || artist;
    const artistUrl = `/artista.html?cantor=${encodeURIComponent(artist)}`;
    const queryUrl = `/artista.html?cantor=${encodeURIComponent(targetArtist)}`;

    card.innerHTML = `
      <div class="thumb-wrapper">
        ${thumbHtml}
        ${duration ? `<span class="duration">${duration}</span>` : ''}
      </div>
      <div class="music-info">
        <h3 class="music-title">${title}</h3>
        <p class="artist-name">${artist}</p>
        <a href="${artistUrl}" target="_blank" class="artist-more-btn" style="display: inline-block; text-decoration: none;">
          Abrir 100 músicas de ${artist}
        </a>
        ${
          searchedQuery && searchedQuery.toLowerCase() !== artist.toLowerCase()
            ? `<a href="${queryUrl}" target="_blank" class="artist-more-btn" style="display: inline-block; text-decoration: none; margin-top: 6px;">
                Abrir 100 de "${searchedQuery}"
              </a>`
            : ''
        }
      </div>
    `;

    card.addEventListener('click', () => {
      currentIndex = index;
      keepMobileAudioChannelAwake();
      loadNextTrack(currentIndex);
    });

    card.querySelectorAll('.artist-more-btn').forEach((btn) => {
      btn.addEventListener('click', (event) => {
        event.stopPropagation();
        pauseTrack();
      });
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

async function loadNextTrack(index = 0) {
  const track = queue[index];

  if (!track) {
    return;
  }

  userPausedManually = false;
  stopYoutubeFallback();
  retriedCurrentTrack = false;
  seekBar.value = 0;
  currentTimeEl.textContent = '0:00';
  totalTimeEl.textContent = track.duration || '0:00';

  currentTitle.textContent = track.title || 'Carregando faixa...';
  currentArtist.textContent = track.artist || '';
  currentThumb.innerHTML = track.thumbnail
    ? `<img src="${track.thumbnail}" alt="" style="width:100%;height:100%;object-fit:cover;">`
    : '♪';

  playBtn.textContent = '⏳';
  updateLockScreenControls(track, true);

  // Tenta sempre o <audio> nativo primeiro para continuar tocando com tela minimizada/bloqueada no celular
  try {
    const audioUrl = await fetchTrack(track.id);

    if (!audioUrl) {
      throw new Error('O servidor não retornou o endereço do áudio.');
    }

    audio.src = audioUrl;
    audio.volume = Number(volumeBar.value);
    await audio.play();

    playBtn.textContent = '⏸️';
    keepMobileAudioChannelAwake();
    updateLockScreenControls(track, true);
  } catch (error) {
    playViaYoutubeFallback(track.id);
  }
}

audio.addEventListener('pause', () => {
  if (usingYtFallback) return;
  if (!userPausedManually && !audio.ended && audio.src) {
    setTimeout(() => {
      if (!userPausedManually && audio.paused && !audio.ended) {
        audio.play().catch(() => {});
      }
    }, 150);
  }
});

audio.addEventListener('error', async () => {
  if (usingYtFallback) return;

  const track = queue[currentIndex];

  if (!track) {
    playBtn.textContent = '▶️';
    return;
  }

  if (!retriedCurrentTrack) {
    retriedCurrentTrack = true;
    sessionUrlCache.delete(track.id);

    try {
      const freshUrl = await fetchTrack(track.id, true);

      if (freshUrl) {
        audio.src = freshUrl;
        await audio.play();
        playBtn.textContent = '⏸️';
        return;
      }
    } catch (error) {}
  }

  playViaYoutubeFallback(track.id);
});

function playTrack() {
  userPausedManually = false;
  keepMobileAudioChannelAwake();
  updateLockScreenControls(queue[currentIndex], true);
  if (usingYtFallback && ytReady && ytPlayer) {
    ytPlayer.playVideo();
    playBtn.textContent = '⏸️';
    return;
  }
  audio.play();
  playBtn.textContent = '⏸️';
}

function pauseTrack() {
  userPausedManually = true;
  updateLockScreenControls(queue[currentIndex], false);
  if (usingYtFallback && ytReady && ytPlayer) {
    ytPlayer.pauseVideo();
    playBtn.textContent = '▶️';
    return;
  }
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
  if (!usingYtFallback && audio.duration) {
    seekBar.value = (audio.currentTime / audio.duration) * 100;
    currentTimeEl.textContent = formatTime(audio.currentTime);
    totalTimeEl.textContent = formatTime(audio.duration);
  }
});

seekBar.addEventListener('input', () => {
  if (usingYtFallback && ytReady && ytPlayer && ytPlayer.getDuration) {
    const dur = ytPlayer.getDuration();
    if (dur > 0) {
      ytPlayer.seekTo((Number(seekBar.value) / 100) * dur, true);
    }
    return;
  }
  if (audio.duration) {
    audio.currentTime = (Number(seekBar.value) / 100) * audio.duration;
  }
});

audio.addEventListener('ended', () => {
  if (!usingYtFallback) {
    nextTrack();
  }
});

volumeBar.addEventListener('input', () => {
  const vol = Number(volumeBar.value);
  audio.volume = vol;
  if (ytReady && ytPlayer && typeof ytPlayer.setVolume === 'function') {
    ytPlayer.setVolume(vol * 100);
  }
});

async function searchTrack(query, autoPlay = false) {
  sectionTitle.textContent = `Buscando intérpretes e músicas para "${query}"...`;

  resultsGrid.innerHTML =
    '<p style="color: #94a3b8;">Carregando faixas...</p>';

  try {
    const response = await fetch('/api/tracks', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        query,
        artist_search: false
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
    queue = data.tracks || [];
    currentIndex = 0;

    const directArtistUrl = `/artista.html?cantor=${encodeURIComponent(query)}`;
    sectionTitle.innerHTML = `${queue.length} resultados para "${query}" &nbsp;•&nbsp; <a href="${directArtistUrl}" target="_blank" style="color: #60a5fa; text-decoration: underline; font-size: 0.95rem;">Abrir 100 músicas de "${query}" →</a>`;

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
  keepMobileAudioChannelAwake();
  if (usingYtFallback && ytReady && ytPlayer) {
    const state = ytPlayer.getPlayerState();
    if (state === YT.PlayerState.PLAYING) {
      pauseTrack();
    } else {
      playTrack();
    }
    return;
  }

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