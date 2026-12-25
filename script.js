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

function syncAuthFromStorage() {
  const storedToken =
    localStorage.getItem('mysound_token') ||
    sessionStorage.getItem('mysound_token') ||
    '';
  const storedEmail =
    localStorage.getItem('mysound_email') ||
    sessionStorage.getItem('mysound_email') ||
    '';

  if (storedToken) {
    authToken = storedToken;
  }
  if (storedEmail) {
    loggedEmail = storedEmail;
  }
}

window.addEventListener('storage', (event) => {
  if (event.key === 'mysound_token' || event.key === 'mysound_email') {
    syncAuthFromStorage();
  }
});

document.addEventListener('visibilitychange', () => {
  syncAuthFromStorage();
  recordPlayerDebug('visibilitychange');
});

let queue = [];
let currentIndex = 0;
let activeTrackId = null;
let lastKnownTime = 0;
let isSeeking = false;
let advancingTrack = false;
let initialSearchDone = false;
let recoveringAudio = false;

const sessionUrlCache = new Map();
audio.preload = 'auto';
audio.loop = false;

// --- Motor YouTube IFrame Fallback (Reprodução contínua 1 -> 100 -> 1) ---
let ytPlayer = null;
let ytReady = false;
let usingYtEngine = false;
let ytProgressTimer = null;
let pendingYtRequest = null;

function initYoutubeEngine() {
  if (document.getElementById('ytHiddenWrap')) return;

  const wrap = document.createElement('div');
  wrap.id = 'ytHiddenWrap';
  wrap.style.cssText =
    'position:fixed;bottom:0;right:0;width:1px;height:1px;opacity:0.01;pointer-events:none;z-index:-1;overflow:hidden;';
  const target = document.createElement('div');
  target.id = 'ytHiddenPlayer';
  wrap.appendChild(target);
  document.body.appendChild(wrap);

  const scriptTag = document.createElement('script');
  scriptTag.src = 'https://www.youtube.com/iframe_api';
  document.head.appendChild(scriptTag);
}

function advanceToNextTrackSafely() {
  if (advancingTrack || queue.length === 0) return;
  advancingTrack = true;
  stopYtProgressUpdater();
  lastKnownTime = 0;
  currentIndex = (currentIndex + 1) % queue.length;
  loadNextTrack(currentIndex).finally(() => {
    setTimeout(() => {
      advancingTrack = false;
    }, 800);
  });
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
        if (pendingYtRequest) {
          const req = pendingYtRequest;
          pendingYtRequest = null;
          startYoutubePlayback(req.videoId, req.startSeconds);
        }
      },
      onStateChange: (event) => {
        if (!usingYtEngine) return;
        const track = queue[currentIndex];

        if (event.data === YT.PlayerState.PLAYING) {
          recordPlayerDebug('youtube-playing');
          advancingTrack = false;
          playBtn.textContent = '⏸️';
          updateMediaSessionState(track, 'playing');
          startYtProgressUpdater();
        } else if (event.data === YT.PlayerState.BUFFERING) {
          playBtn.textContent = '⏳';
        } else if (event.data === YT.PlayerState.CUED) {
          ytPlayer.playVideo();
        } else if (event.data === YT.PlayerState.PAUSED) {
          recordPlayerDebug('youtube-paused');
          const cur = ytPlayer.getCurrentTime ? ytPlayer.getCurrentTime() : 0;
          const dur = ytPlayer.getDuration ? ytPlayer.getDuration() : 0;
          if (dur > 0 && dur - cur <= 1.2) {
            advanceToNextTrackSafely();
            return;
          }
          playBtn.textContent = '▶️';
          updateMediaSessionState(track, 'paused');
        } else if (event.data === YT.PlayerState.ENDED) {
          advanceToNextTrackSafely();
        }
      },
      onError: () => {
        if (usingYtEngine) {
          advanceToNextTrackSafely();
        }
      }
    }
  });
};

function startYtProgressUpdater() {
  stopYtProgressUpdater();
  ytProgressTimer = setInterval(() => {
    if (!usingYtEngine || !ytReady || !ytPlayer) return;

    const state = ytPlayer.getPlayerState ? ytPlayer.getPlayerState() : -1;
    const cur = ytPlayer.getCurrentTime ? ytPlayer.getCurrentTime() : 0;
    const dur = ytPlayer.getDuration ? ytPlayer.getDuration() : 0;

    if (state === YT.PlayerState.ENDED || (dur > 0 && cur >= dur - 0.5)) {
      advanceToNextTrackSafely();
      return;
    }

    if (isSeeking) return;

    if (cur > 0) {
      lastKnownTime = cur;
    }
    if (dur > 0) {
      seekBar.value = (cur / dur) * 100;
      currentTimeEl.textContent = formatTime(cur);
      totalTimeEl.textContent = formatTime(dur);
    }
  }, 500);
}

function stopYtProgressUpdater() {
  if (ytProgressTimer) {
    clearInterval(ytProgressTimer);
    ytProgressTimer = null;
  }
}

function startYoutubePlayback(videoId, startSeconds = 0) {
  recordPlayerDebug('youtube-fallback-start', { videoId, startSeconds });
  usingYtEngine = true;
  audio.pause();
  audio.removeAttribute('src');

  if (!ytReady || !ytPlayer || typeof ytPlayer.loadVideoById !== 'function') {
    pendingYtRequest = { videoId, startSeconds };
    initYoutubeEngine();
    return;
  }

  ytPlayer.setVolume(Number(volumeBar.value) * 100);
  ytPlayer.loadVideoById({
    videoId: videoId,
    startSeconds: startSeconds > 2 ? startSeconds : 0
  });
  setTimeout(() => {
    if (usingYtEngine && ytReady && ytPlayer && typeof ytPlayer.playVideo === 'function') {
      ytPlayer.playVideo();
    }
  }, 300);
}

function stopYoutubePlayback() {
  usingYtEngine = false;
  pendingYtRequest = null;
  stopYtProgressUpdater();
  if (ytReady && ytPlayer && typeof ytPlayer.stopVideo === 'function') {
    ytPlayer.stopVideo();
  }
}

const playerDebugEnabled = new URLSearchParams(window.location.search).get('debug') === 'player';
const playerDebugLog = [];
function recordPlayerDebug(event, details = {}) {
  if (!playerDebugEnabled) return;
  const entry = {
    at: new Date().toISOString(),
    event,
    engine: usingYtEngine ? 'youtube-iframe' : 'html-audio',
    audioPaused: audio.paused,
    audioReadyState: audio.readyState,
    audioSrcPresent: !!audio.src,
    mediaSessionState: navigator.mediaSession ? navigator.mediaSession.playbackState : 'unavailable',
    visibility: document.visibilityState,
    ...details,
  };
  playerDebugLog.push(entry);
  try {
    sessionStorage.setItem('mysound_player_debug', JSON.stringify(playerDebugLog));
  } catch (e) {}
}

if (playerDebugEnabled) {
  window.mysoundPlayerDebug = {
    read() {
      return playerDebugLog.slice();
    },
    clear() {
      playerDebugLog.length = 0;
      try {
        sessionStorage.removeItem('mysound_player_debug');
      } catch (e) {}
    },
  };
}

initYoutubeEngine();

// --- MediaSession Nativa ---
function setMediaActionHandler(action, handler) {
  try {
    navigator.mediaSession.setActionHandler(action, handler);
  } catch (e) {}
}

function updateMediaSessionState(track, state = 'paused') {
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
  } catch (e) {}
  try {
    navigator.mediaSession.playbackState = state;
  } catch (e) {}
  setMediaActionHandler('play', playTrack);
  setMediaActionHandler('pause', pauseTrack);
  setMediaActionHandler('previoustrack', prevTrack);
  setMediaActionHandler('nexttrack', nextTrack);
  setMediaActionHandler('seekto', handleMediaSeek);
}

function seekToTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return;

  if (usingYtEngine && ytReady && ytPlayer && typeof ytPlayer.seekTo === 'function') {
    lastKnownTime = seconds;
    ytPlayer.seekTo(seconds, true);
  } else if (audio.duration && Number.isFinite(audio.duration)) {
    lastKnownTime = seconds;
    audio.currentTime = seconds;
  }
}

function handleMediaSeek(details) {
  if (!details || details.seekTime === undefined || details.seekTime === null) return;
  seekToTime(Number(details.seekTime));
}

// --- Autenticação (Intocada) ---

function authHeaders(extra = {}) {
  syncAuthFromStorage();
  const headers = { ...extra };

  if (authToken) {
    headers.Authorization = `Bearer ${authToken}`;
  }

  return headers;
}

function makeAuthError(message = 'Sessão inválida.') {
  const error = new Error(message);
  error.isAuthError = true;
  return error;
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
  stopYoutubePlayback();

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

function highlightActiveCard(index) {
  const cards = resultsGrid.querySelectorAll('.music-card');
  cards.forEach((card, i) => {
    card.style.borderColor = i === index ? '#3b82f6' : '';
  });
}

function renderResults(tracks) {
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
        <h3 class="music-title">${index + 1}. ${title}</h3>
        <p class="artist-name">${artist}</p>
        <div style="display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px;">
          <button type="button" class="artist-more-btn btn-same-page" style="margin-top: 0;">Ver músicas deste artista</button>
          <a href="${artistPageUrl}" class="artist-more-btn btn-100-page" style="margin-top: 0; text-decoration: none; display: inline-block;">Abrir 100 músicas →</a>
        </div>
      </div>
    `;

    card.addEventListener('click', () => {
      currentIndex = index;
      loadNextTrack(currentIndex);
    });

    card.querySelector('.btn-same-page').addEventListener('click', (event) => {
      event.stopPropagation();
      // Passa autoPlay = true para já tocar as 100 músicas em sequência contínua
      searchTrack(artist, true, true);
    });

    card.querySelector('.btn-100-page').addEventListener('click', (event) => {
      event.stopPropagation();
      pauseTrack();
    });

    resultsGrid.appendChild(card);
  });
}

async function fetchTrack(id, forceFresh = false, silentAuth = false) {
  if (!forceFresh && sessionUrlCache.has(id)) {
    return sessionUrlCache.get(id);
  }

  const refreshQuery = forceFresh ? '?refresh=1' : '';
  const response = await fetch(
    `/api/tracks/${encodeURIComponent(id)}${refreshQuery}`,
    { headers: authHeaders() }
  );

  if (response.status === 401 || response.status === 403) {
    if (!silentAuth && !document.hidden) {
      showAuthScreen('Sessão expirada. Entre novamente.');
    }
    throw makeAuthError('Sessão inválida.');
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

function prefetchNextTrack(index) {
  if (queue.length <= 1) return;
  const nextIdx = (index + 1) % queue.length;
  const nextItem = queue[nextIdx];
  if (nextItem && !sessionUrlCache.has(nextItem.id)) {
    fetchTrack(nextItem.id, false, true).catch(() => {});
  }
}

async function loadNextTrack(index = 0) {
  if (queue.length === 0) return;

  currentIndex = ((index % queue.length) + queue.length) % queue.length;
  const track = queue[currentIndex];

  if (!track) {
    return;
  }

  activeTrackId = track.id;
  lastKnownTime = 0;
  stopYoutubePlayback();
  highlightActiveCard(currentIndex);

  seekBar.value = 0;
  currentTimeEl.textContent = '0:00';
  totalTimeEl.textContent = track.duration || '0:00';

  currentTitle.textContent = `${currentIndex + 1}/${queue.length} • ${track.title || 'Carregando faixa...'}`;
  currentArtist.textContent = track.artist || '';
  currentThumb.innerHTML = track.thumbnail
    ? `<img src="${track.thumbnail}" alt="" style="width:100%;height:100%;object-fit:cover;">`
    : '♪';

  playBtn.textContent = '⏳';
  updateMediaSessionState(track, 'paused');

  try {
    const audioUrl = await fetchTrack(track.id);

    if (activeTrackId !== track.id) return;

    if (!audioUrl) {
      throw new Error('O servidor não retornou o endereço do áudio.');
    }

    audio.src = audioUrl;
    audio.volume = Number(volumeBar.value);
    await audio.play();

    playBtn.textContent = '⏸️';
    prefetchNextTrack(currentIndex);
  } catch (error) {
    if (error && error.isAuthError) {
      if (!audio.src) {
        playBtn.textContent = '▶️';
      }
      return;
    }

    if (activeTrackId !== track.id) return;

    startYoutubePlayback(track.id, 0);
    prefetchNextTrack(currentIndex);
  }
}

async function recoverAudioPlayback(track, startSeconds) {
  if (!track || usingYtEngine || recoveringAudio) return false;
  if (activeTrackId !== track.id) return false;

  recoveringAudio = true;

  try {
    const freshUrl = await fetchTrack(track.id, true, true);

    if (!freshUrl || activeTrackId !== track.id || usingYtEngine) return false;

    await new Promise((resolve, reject) => {
      const cleanup = () => {
        audio.removeEventListener('loadedmetadata', onLoaded);
        audio.removeEventListener('error', onError);
      };
      const onLoaded = () => {
        cleanup();
        try {
          if (startSeconds > 0) audio.currentTime = startSeconds;
        } catch (e) {}
        resolve();
      };
      const onError = () => {
        cleanup();
        reject(new Error('Falha ao recarregar áudio.'));
      };

      audio.addEventListener('loadedmetadata', onLoaded, { once: true });
      audio.addEventListener('error', onError, { once: true });
      audio.src = freshUrl;
      audio.volume = Number(volumeBar.value);
      if (typeof audio.load === 'function') audio.load();
    });

    if (usingYtEngine || activeTrackId !== track.id) return false;

    await audio.play();
    playBtn.textContent = '⏸️';
    lastKnownTime = startSeconds;
    return true;
  } catch (error) {
    return false;
  } finally {
    recoveringAudio = false;
  }
}

audio.addEventListener('error', () => {
  if (usingYtEngine || recoveringAudio) return;
  const track = queue[currentIndex];

  if (!track) {
    playBtn.textContent = '▶️';
    return;
  }

  recoverAudioPlayback(track, lastKnownTime).then((recovered) => {
    if (recovered || usingYtEngine) return;
    startYoutubePlayback(track.id, lastKnownTime);
  });
});

audio.addEventListener('play', () => {
  recordPlayerDebug('audio-play');
  if (!usingYtEngine) {
    advancingTrack = false;
    playBtn.textContent = '⏸️';
    updateMediaSessionState(queue[currentIndex], 'playing');
  }
});

audio.addEventListener('pause', () => {
  recordPlayerDebug('audio-pause', { ended: audio.ended });
  if (!usingYtEngine && !audio.ended) {
    if (audio.duration && audio.duration - audio.currentTime <= 0.8) {
      advanceToNextTrackSafely();
      return;
    }
    playBtn.textContent = '▶️';
    updateMediaSessionState(queue[currentIndex], 'paused');
  }
});

function playTrack() {
  const track = queue[currentIndex];
  if (usingYtEngine && ytReady && ytPlayer) {
    ytPlayer.playVideo();
    playBtn.textContent = '⏸️';
    return;
  }

  if (!audio.src) {
    if (queue.length > 0) {
      loadNextTrack(currentIndex);
    }
    return;
  }

  audio.play().catch(() => {
    if (track) startYoutubePlayback(track.id, lastKnownTime);
  });
  playBtn.textContent = '⏸️';
}

function pauseTrack() {
  if (usingYtEngine && ytReady && ytPlayer) {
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
  if (!usingYtEngine && audio.duration && !isSeeking) {
    if (audio.currentTime > 0) {
      lastKnownTime = audio.currentTime;
    }
    seekBar.value = (audio.currentTime / audio.duration) * 100;
    currentTimeEl.textContent = formatTime(audio.currentTime);
    totalTimeEl.textContent = formatTime(audio.duration);

    if (audio.duration > 0 && audio.currentTime >= audio.duration - 0.35) {
      advanceToNextTrackSafely();
    }
  }
});

seekBar.addEventListener('mousedown', () => {
  isSeeking = true;
});

seekBar.addEventListener('touchstart', () => {
  isSeeking = true;
}, { passive: true });

seekBar.addEventListener('change', () => {
  const pct = Number(seekBar.value) / 100;
  if (usingYtEngine && ytReady && ytPlayer && ytPlayer.getDuration) {
    const dur = ytPlayer.getDuration();
    if (dur > 0) {
      seekToTime(pct * dur);
    }
  } else if (audio.duration) {
    seekToTime(pct * audio.duration);
  }
  isSeeking = false;
});

audio.addEventListener('ended', () => {
  if (!usingYtEngine) {
    advanceToNextTrackSafely();
  }
});

volumeBar.addEventListener('input', () => {
  const vol = Number(volumeBar.value);
  audio.volume = vol;
  if (ytReady && ytPlayer && typeof ytPlayer.setVolume === 'function') {
    ytPlayer.setVolume(vol * 100);
  }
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

    const foundTracks = data.tracks || [];

    queue = artistSearch
      ? shuffleTracks(foundTracks)
      : foundTracks;

    currentIndex = 0;

    const topArtist = foundTracks.length > 0 ? foundTracks[0].artist : query;
    const artist100Url = `/artista.html?cantor=${encodeURIComponent(topArtist)}`;

    sectionTitle.innerHTML = artistSearch
      ? `${queue.length} músicas encontradas de "${query}" — sequência contínua &nbsp;•&nbsp; <a href="${artist100Url}" style="color: #60a5fa; text-decoration: underline; font-size: 0.92rem;">Abrir página de 100 músicas de "${topArtist}" →</a>`
      : `${queue.length} intérpretes encontrados para "${query}" &nbsp;•&nbsp; <a href="${artist100Url}" style="color: #60a5fa; text-decoration: underline; font-size: 0.92rem;">Abrir 100 músicas de "${topArtist}" →</a>`;

    renderResults(queue);

    if ((autoPlay || artistSearch) && queue.length > 0) {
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
  if (usingYtEngine && ytReady && ytPlayer) {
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