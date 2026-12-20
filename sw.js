/* JSCEP service worker: keeps the app working offline.
   Every file: network first (so updates show), cached copy when offline. Bump VERSION when you add or
   rename a file in FILES. */
const VERSION = 'jscep-v10';
const FILES = [
  './', 'index.html', 'lab.html', 'manifest.webmanifest',
  'css/lab.css', 'packages/dry-run/dry-run.js', 'js/lab.js', 'js/pwa.js', 'js/viewer-extras.js',
  'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  // Network first for every file, cache only when offline: a page and its scripts then always come from the
  // same version. (Cache-first scripts under a network-first page mixed new HTML with old JS after an update.)
  e.respondWith(fetch(req).then(res => {
    if (res.ok) { const copy = res.clone(); e.waitUntil(caches.open(VERSION).then(c => c.put(req, copy))); }
    return res;
  }).catch(() => caches.match(req, { ignoreSearch: true })
    .then(r => r || (req.mode === 'navigate' ? caches.match('index.html') : Response.error()))));
});
