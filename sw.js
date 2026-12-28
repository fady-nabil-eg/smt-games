// SMT service worker — shell cache only; the game itself always needs the network.
const CACHE = 'smt-v3';
const SHELL = [
  './index.html',
  './assets/theme.css',
  './assets/config.js',
  './assets/sb.js',
  './assets/cards.js',
  './games/whoami/index.html',
  './games/whoami/whoami.js',
  './games/quiz/index.html',
  './games/quiz/quiz.js',
  './assets/quiz-data.js',
  './games/mafia/index.html',
  './games/mafia/mafia.js',
  './manifest.json'
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()).catch(() => {}));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) =>
    Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))
  ).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // never cache the live game data
  if (url.pathname.indexOf('/rest/v1/') !== -1) return;
  e.respondWith(
    fetch(req).then((res) => {
      const copy = res.clone();
      caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
      return res;
    }).catch(() => caches.match(req))
  );
});
