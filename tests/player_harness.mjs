import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = process.argv[2];
const scenario = process.argv[3];

if (!['index', 'artista'].includes(app) || !scenario) {
  throw new Error('Uso: node player_harness.mjs <index|artista> <scenario>');
}

const elementsMap = new Map();

function makeElement(id = '') {
  const listeners = new Map();
  const classes = new Set();
  const children = [];
  const selectors = new Map();

  const element = {
    id,
    children,
    className: '',
    textContent: '',
    innerHTML: '',
    value: '1',
    style: {},
    classList: {
      add(name) {
        classes.add(name);
      },
      remove(name) {
        classes.delete(name);
      },
      toggle(name, force) {
        if (force === undefined) {
          if (classes.has(name)) classes.delete(name);
          else classes.add(name);
          return classes.has(name);
        }
        if (force) classes.add(name);
        else classes.delete(name);
        return force;
      },
      contains(name) {
        return classes.has(name);
      },
    },
    addEventListener(type, handler, options = {}) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push({ handler, once: !!options.once });
    },
    removeEventListener(type, handler) {
      const list = listeners.get(type);
      if (!list) return;
      listeners.set(
        type,
        list.filter((entry) => entry.handler !== handler)
      );
    },
    dispatch(type, event = {}) {
      const list = (listeners.get(type) || []).slice();
      const payload = {
        type,
        target: element,
        currentTarget: element,
        stopPropagation() {},
        preventDefault() {},
        ...event,
      };
      for (const entry of list) {
        if (entry.once) element.removeEventListener(type, entry.handler);
        entry.handler(payload);
      }
    },
    appendChild(child) {
      children.push(child);
      if (child && child.id) elementsMap.set(child.id, child);
      return child;
    },
    querySelector(selector) {
      if (!selectors.has(selector)) selectors.set(selector, makeElement(selector));
      return selectors.get(selector);
    },
    querySelectorAll() {
      return [];
    },
    removeAttribute(name) {
      if (name === 'src') {
        element._src = '';
        element.paused = true;
      }
    },
    setAttribute() {},
  };

  return element;
}

function getElement(id) {
  if (!elementsMap.has(id)) elementsMap.set(id, makeElement(id));
  return elementsMap.get(id);
}

const audio = getElement('audio');
audio._src = '';
audio.paused = true;
audio.ended = false;
audio.duration = 200;
audio.currentTime = 0;
audio.volume = 1;
audio.readyState = 4;
audio.preload = '';
audio.loop = false;
Object.defineProperty(audio, 'src', {
  configurable: true,
  get() {
    return audio._src;
  },
  set(value) {
    audio._src = value;
    queueMicrotask(() => audio.dispatch('loadedmetadata'));
  },
});

const state = {
  audioPlayRejects: false,
  documentHidden: false,
};

audio.play = function play() {
  if (state.audioPlayRejects || (scenario === 'hidden_audio_failure' && state.documentHidden)) {
    return Promise.reject(new Error('NotAllowedError'));
  }
  audio.paused = false;
  audio.dispatch('play');
  return Promise.resolve();
};
audio.pause = function pause() {
  if (!audio.paused) {
    audio.paused = true;
    audio.dispatch('pause');
  }
};
audio.removeAttribute = function removeAttribute(name) {
  if (name === 'src') {
    audio._src = '';
    audio.paused = true;
  }
};
audio.load = function load() {};

const storageData = new Map([
  ['mysound_token', 'old-token'],
  ['mysound_email', 'tester'],
]);
const sessionData = new Map(storageData);

function makeStorage(map) {
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
  };
}

const localStorage = makeStorage(storageData);
const sessionStorage = makeStorage(sessionData);

const documentListeners = new Map();
const document = {
  get hidden() {
    return state.documentHidden;
  },
  get visibilityState() {
    return state.documentHidden ? 'hidden' : 'visible';
  },
  getElementById: getElement,
  createElement: (tag) => makeElement(tag),
  head: makeElement('head'),
  body: makeElement('body'),
  querySelectorAll: () => [],
  addEventListener(type, handler, options = {}) {
    if (!documentListeners.has(type)) documentListeners.set(type, []);
    documentListeners.get(type).push({ handler, once: !!options.once });
  },
  removeEventListener(type, handler) {
    const list = documentListeners.get(type);
    if (!list) return;
    documentListeners.set(
      type,
      list.filter((entry) => entry.handler !== handler)
    );
  },
  dispatch(type, event = {}) {
    const list = (documentListeners.get(type) || []).slice();
    const payload = { type, target: document, ...event };
    for (const entry of list) {
      if (entry.once) document.removeEventListener(type, entry.handler);
      entry.handler(payload);
    }
  },
};

const windowListeners = new Map();
let locationHref =
  app === 'artista' ? `/artista.html?cantor=Artist` : '/';
const redirects = [];
const windowObject = {
  location: {
    search: app === 'artista' ? '?cantor=Artist' : '',
    get href() {
      return locationHref;
    },
    set href(value) {
      locationHref = value;
      redirects.push(value);
    },
  },
  history: {
    pushState() {},
  },
  addEventListener(type, handler, options = {}) {
    if (!windowListeners.has(type)) windowListeners.set(type, []);
    windowListeners.get(type).push({ handler, once: !!options.once });
  },
  removeEventListener(type, handler) {
    const list = windowListeners.get(type);
    if (!list) return;
    windowListeners.set(
      type,
      list.filter((entry) => entry.handler !== handler)
    );
  },
  dispatch(type, event = {}) {
    const list = (windowListeners.get(type) || []).slice();
    const payload = { type, target: windowObject, ...event };
    for (const entry of list) {
      if (entry.once) windowObject.removeEventListener(type, entry.handler);
      entry.handler(payload);
    }
  },
};

const mediaSession = {
  metadata: null,
  playbackState: 'none',
  handlers: {},
  setActionHandler(action, handler) {
    this.handlers[action] = handler;
  },
};

class MediaMetadata {
  constructor(init = {}) {
    Object.assign(this, init);
  }
}

const ytState = { player: null };
class FakeYTPlayer {
  constructor(id, config) {
    this.id = id;
    this.config = config;
    this.calls = [];
    this.currentVideoId = null;
    this.currentTime = 0;
    this.duration = 200;
    this.playerState = -1;
    ytState.player = this;
    queueMicrotask(() => {
      if (config.events && config.events.onReady) {
        config.events.onReady({ target: this });
      }
    });
  }
  emitState(value) {
    this.playerState = value;
    if (this.config.events && this.config.events.onStateChange) {
      this.config.events.onStateChange({ target: this, data: value });
    }
  }
  loadVideoById(options) {
    this.calls.push(['loadVideoById', options.videoId]);
    this.currentVideoId = options.videoId;
    this.currentTime = options.startSeconds || 0;
  }
  playVideo() {
    this.calls.push(['playVideo']);
    this.emitState(1);
  }
  pauseVideo() {
    this.calls.push(['pauseVideo']);
    this.emitState(2);
  }
  stopVideo() {
    this.calls.push(['stopVideo']);
  }
  setVolume(value) {
    this.calls.push(['setVolume', value]);
  }
  getPlayerState() {
    return this.playerState;
  }
  getCurrentTime() {
    return this.currentTime;
  }
  getDuration() {
    return this.duration;
  }
  seekTo(seconds) {
    this.calls.push(['seekTo', seconds]);
    this.currentTime = seconds;
  }
}

const fetchLog = [];
let deferredPrefetchResolve = null;
let deferredPrefetchForbidden = false;
const deferredPrefetch = new Promise((resolve) => {
  deferredPrefetchResolve = resolve;
});
let firstGetResolve = null;
let firstGetStarted = false;
let initialGetServed = false;
let currentDownloadId = null;

const tracks = [
  {
    id: 't1',
    title: 'Track One',
    artist: 'Artist A',
    duration: '3:20',
    thumbnail: 'https://img/1',
  },
  {
    id: 't2',
    title: 'Track Two',
    artist: 'Artist B',
    duration: '3:30',
    thumbnail: 'https://img/2',
  },
];

function jsonResponse(status, payload) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
  };
}

async function mockFetch(url, options = {}) {
  const method = String(options.method || 'GET').toUpperCase();
  const headers = options.headers || {};
  const auth = headers.Authorization || headers.authorization || '';
  fetchLog.push({ url, method, auth, body: options.body || null });

  if (url === '/api/auth/status') {
    return jsonResponse(200, { has_users: true });
  }

  if (url === '/api/tracks' && method === 'POST') {
    return jsonResponse(200, { tracks });
  }

  const match = url.match(/^\/api\/tracks\/([^?]+)(\?refresh=1)?$/);
  if (match) {
    const id = decodeURIComponent(match[1]);
    const refresh = !!match[2];

    if (scenario === 'background_auth_visibility' && !refresh) {
      if (!initialGetServed) {
        initialGetServed = true;
        currentDownloadId = id;
        return jsonResponse(200, { url: `https://stream/${id}` });
      }
      if (auth.includes('new-token')) {
        currentDownloadId = id;
        return jsonResponse(200, { url: `https://stream/${id}` });
      }
      deferredPrefetchForbidden = true;
      return deferredPrefetch;
    }

    if (scenario === 'media_loading_state' && !refresh && !firstGetStarted) {
      firstGetStarted = true;
      return new Promise((resolve) => {
        firstGetResolve = () =>
          resolve(jsonResponse(200, { url: `https://stream/${id}` }));
      });
    }

    if (scenario === 'audio_error_recovery' && refresh) {
      return jsonResponse(200, { url: `https://stream/${id}-fresh` });
    }


    return jsonResponse(200, { url: `https://stream/${id}` });
  }

  return jsonResponse(404, { detail: 'not found' });
}

const consoleErrors = [];
const context = {
  document,
  window: windowObject,
  localStorage,
  sessionStorage,
  URLSearchParams,
  navigator: { mediaSession },
  MediaMetadata,
  YT: { Player: FakeYTPlayer, PlayerState: { PLAYING: 1, PAUSED: 2 } },
  fetch: mockFetch,
  console: {
    log() {},
    warn() {},
    error(...args) {
      consoleErrors.push(args.map(String).join(' '));
    },
  },
  setTimeout,
  clearTimeout,
  setInterval: () => 1,
  clearInterval: () => {},
};

vm.createContext(context);

let htmlPath;
let code;
if (app === 'index') {
  htmlPath = path.join(ROOT, 'index.html');
  code = fs.readFileSync(path.join(ROOT, 'script.js'), 'utf8');
} else {
  htmlPath = path.join(ROOT, 'artista.html');
  const html = fs.readFileSync(htmlPath, 'utf8');
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(
    (m) => m[1]
  );
  code = scripts[scripts.length - 1];
}

let error = null;
try {
  vm.runInContext(code, context, {
    filename: app === 'index' ? 'script.js' : 'artista.html',
  });
  if (typeof windowObject.onYouTubeIframeAPIReady === 'function') {
    windowObject.onYouTubeIframeAPIReady();
  }
} catch (err) {
  error = String(err && err.stack ? err.stack : err);
}

function getState(expr) {
  return JSON.parse(vm.runInContext(`JSON.stringify(${expr})`, context));
}

const sleep = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
async function flush(ms = 0) {
  await sleep(ms);
  await Promise.resolve();
}

function snapshot() {
  let usingYtEngine = null;
  let currentIndex = null;
  let queueIds = null;
  try {
    usingYtEngine = getState('usingYtEngine');
    currentIndex = getState('currentIndex');
    queueIds = getState('queue.map((track) => track.id)');
  } catch (err) {}
  return {
    appShellHidden: getElement('appShell').classList.contains('hidden'),
    authGateHidden: getElement('authGate').classList.contains('hidden'),
    redirects: redirects.slice(),
    audioPaused: audio.paused,
    audioSrc: audio._src,
    audioCurrentTime: audio.currentTime,
    usingYtEngine,
    currentIndex,
    queueIds,
    mediaState: mediaSession.playbackState,
    mediaTitle: mediaSession.metadata ? mediaSession.metadata.title : null,
    currentTitle: getElement('currentTitle').textContent,
    fetchLog: fetchLog.slice(),
    ytCalls: ytState.player ? ytState.player.calls.slice() : [],
    ytCurrentVideoId: ytState.player ? ytState.player.currentVideoId : null,
    ytCurrentTime: ytState.player ? ytState.player.currentTime : null,
    mediaHandlers: Object.keys(mediaSession.handlers),
  };
}

async function startPlayback() {
  if (app === 'index') {
    const results = getElement('resultsGrid');
    if (results.children.length > 0) {
      results.children[0].dispatch('click');
    }
  }
  await flush();
  await flush();
}

let output = { error };

if (scenario === 'background_auth_visibility') {
  await flush();
  await startPlayback();
  const playing = snapshot();

  state.documentHidden = true;
  document.dispatch('visibilitychange');
  await flush();

  deferredPrefetchForbidden = deferredPrefetchForbidden;
  deferredPrefetchResolve(
    jsonResponse(401, { detail: 'Sessão expirada' })
  );
  await flush();
  await flush();
  const afterBackgroundAuthFailure = snapshot();

  storageData.set('mysound_token', 'new-token');
  storageData.set('mysound_email', 'tester');
  state.documentHidden = false;
  document.dispatch('visibilitychange');
  await flush();

  const handlers = mediaSession.handlers;
  if (typeof handlers.nexttrack === 'function') {
    handlers.nexttrack();
  }
  await flush();
  await flush();
  const afterNextWithSyncedToken = snapshot();

  output = {
    ...output,
    playing,
    afterBackgroundAuthFailure,
    afterNextWithSyncedToken,
    prefetchDeferred: deferredPrefetchForbidden,
  };
} else if (scenario === 'media_controls') {
  await flush();
  await startPlayback();
  const initial = snapshot();
  const handlers = mediaSession.handlers;

  if (typeof handlers.pause === 'function') handlers.pause();
  await flush();
  const paused = snapshot();

  if (typeof handlers.play === 'function') handlers.play();
  await flush();
  const played = snapshot();

  if (typeof handlers.seekto === 'function') handlers.seekto({ seekTime: 42 });
  await flush();
  const seeked = snapshot();

  if (typeof handlers.nexttrack === 'function') handlers.nexttrack();
  await flush();
  await flush();
  const next = snapshot();

  if (typeof handlers.previoustrack === 'function') handlers.previoustrack();
  await flush();
  await flush();
  const prev = snapshot();

  output = {
    ...output,
    initial,
    paused,
    played,
    seeked,
    next,
    prev,
  };
} else if (scenario === 'media_loading_state') {
  if (app === 'index') {
    await flush();
    const results = getElement('resultsGrid');
    if (results.children.length > 0) results.children[0].dispatch('click');
    await flush();
  } else {
    await flush();
    await flush();
  }
  const loading = snapshot();
  if (firstGetResolve) {
    firstGetResolve();
    await flush();
  }
  output = { ...output, loading };
} else if (scenario === 'hidden_audio_failure') {
  await flush();
  if (app === 'index') {
    await startPlayback();
    state.documentHidden = true;
    const handlers = mediaSession.handlers;
    if (typeof handlers.play === 'function') handlers.play();
  } else {
    await flush(350);
    state.documentHidden = true;
    const handlers = mediaSession.handlers;
    if (typeof handlers.play === 'function') handlers.play();
  }
  await flush(350);
  output = { ...output, afterFailure: snapshot() };
} else if (scenario === 'audio_error_recovery') {
  await flush();
  await startPlayback();
  const beforeError = snapshot();

  audio.currentTime = 15;
  audio.dispatch('timeupdate');
  audio.dispatch('error');
  await flush();
  await flush();
  const afterRecovery = snapshot();

  output = {
    ...output,
    beforeError,
    afterRecovery,
    refreshRequested: fetchLog.some((entry) =>
      entry.url.includes('refresh=1')
    ),
  };
} else if (scenario === 'youtube_fallback_media') {
  state.audioPlayRejects = true;
  await flush();
  await startPlayback();
  await flush(350);
  const initial = snapshot();

  const callsBeforeSystemPause =
    ytState.player ? ytState.player.calls.length : 0;
  state.documentHidden = true;
  document.dispatch('visibilitychange');
  if (ytState.player) ytState.player.emitState(2);
  await flush(50);
  const afterSystemPause = snapshot();
  const callsAfterSystemPause =
    ytState.player ? ytState.player.calls.length : 0;

  state.documentHidden = false;
  document.dispatch('visibilitychange');
  const handlers = mediaSession.handlers;

  if (typeof handlers.play === 'function') handlers.play();
  await flush();
  const afterPlay = snapshot();

  if (typeof handlers.pause === 'function') handlers.pause();
  await flush();
  const afterPause = snapshot();

  if (typeof handlers.seekto === 'function') handlers.seekto({ seekTime: 30 });
  await flush();
  const afterSeek = snapshot();

  if (typeof handlers.nexttrack === 'function') handlers.nexttrack();
  await flush(350);
  const afterNext = snapshot();

  output = {
    ...output,
    initial,
    afterSystemPause,
    afterPlay,
    afterPause,
    afterSeek,
    afterNext,
    autoResumedOnSystemPause: callsAfterSystemPause > callsBeforeSystemPause,
  };
} else {
  throw new Error(`Cenário desconhecido: ${scenario}`);
}

process.stdout.write(JSON.stringify(output));
