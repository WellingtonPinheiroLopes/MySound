import fs from 'node:fs';
import vm from 'node:vm';

const htmlPath = process.argv[2];
const search = process.argv[3] || '';

const html = fs.readFileSync(htmlPath, 'utf8');
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(
  (match) => match[1]
);

if (scripts.length === 0) {
  throw new Error('Nenhum script inline encontrado em artista.html');
}

const code = scripts[scripts.length - 1];

function makeElement(id = '') {
  const listeners = new Map();
  return {
    id,
    textContent: '',
    innerHTML: '',
    value: '1',
    style: {},
    classList: {
      toggle() {},
      add() {},
      remove() {},
    },
    addEventListener(type, handler) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(handler);
    },
    appendChild() {},
    querySelectorAll() {
      return [];
    },
    play() {
      return Promise.resolve();
    },
    pause() {},
    removeAttribute() {},
  };
}

const elements = new Map();
const getElement = (id) => {
  if (!elements.has(id)) elements.set(id, makeElement(id));
  return elements.get(id);
};

const fetchCalls = [];
const window = {
  location: {
    href: '/artista.html',
    search,
  },
  history: {
    pushState() {},
  },
  addEventListener() {},
  removeEventListener() {},
};

const document = {
  getElementById: getElement,
  createElement: (tag) => makeElement(tag),
  head: { appendChild() {} },
  body: { appendChild() {} },
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
};

const storage = {
  getItem(key) {
    if (key === 'mysound_token') return 'test-token';
    if (key === 'mysound_email') return 'tester';
    return null;
  },
  setItem() {},
  removeItem() {},
};

const context = {
  document,
  window,
  localStorage: storage,
  sessionStorage: storage,
  URLSearchParams,
  console,
  navigator: {},
  fetch: (url, options = {}) => {
    fetchCalls.push({
      url,
      method: options.method || 'GET',
      body: options.body || null,
    });
    return Promise.resolve({
      ok: true,
      status: 200,
      json: async () => ({ tracks: [] }),
    });
  },
  setTimeout,
  clearTimeout,
  setInterval: () => 1,
  clearInterval: () => {},
  MediaMetadata: class {},
  YT: {
    Player: class {},
    PlayerState: {},
  },
};

vm.createContext(context);

let error = null;
try {
  vm.runInContext(code, context, { filename: 'artista.html' });
} catch (err) {
  error = String(err && err.stack ? err.stack : err);
}

await new Promise((resolve) => setTimeout(resolve, 0));

process.stdout.write(
  JSON.stringify({
    fetchCalls,
    sectionTitle: getElement('artistSectionTitle').textContent,
    pageArtistTitle: getElement('pageArtistTitle').textContent,
    redirect: window.location.href,
    error,
  })
);
