/* JSCEP service worker: keeps the app working offline.
   Pages: network first (so updates show), cached copy when offline. Other files: cached copy, refreshed in the
   background. Bump VERSION when you add or rename a file in FILES. */
const VERSION = 'jscep-v8';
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
  if (req.mode === 'navigate') {
    e.respondWith(fetch(req).then(res => {
      const copy = res.clone();
      caches.open(VERSION).then(c => c.put(req, copy));
      return res;
    }).catch(() => caches.match(req, { ignoreSearch: true }).then(r => r || caches.match('index.html'))));
    return;
  }
  // Cached copy now, fresh copy into the cache for next time (so small fixes arrive without a VERSION bump).
  e.respondWith(caches.open(VERSION).then(async cache => {
    const hit = await cache.match(req);
    const fresh = fetch(req).then(res => { if (res.ok) cache.put(req, res.clone()); return res; });
    if (hit) { e.waitUntil(fresh.catch(() => {})); return hit; }
    return fresh;
  }));
});
