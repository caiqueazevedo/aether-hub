// A thin shell cache so the hub opens instantly and installs as an app. Live
// data (/api, /ingest, the websocket) always goes to the network; this only
// serves the static shell when offline.
const CACHE = 'agent-hub-v1';
const SHELL = ['/', '/manifest.webmanifest', '/icon-192.png', '/icon-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const { request } = e;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  // Never cache live data or the socket.
  if (url.pathname.startsWith('/api') || url.pathname.startsWith('/ingest') || url.pathname.startsWith('/hooks')) return;
  // Navigations: network first, fall back to the cached shell when offline.
  if (request.mode === 'navigate') {
    e.respondWith(fetch(request).catch(() => caches.match('/')));
    return;
  }
  // Only the build's hashed assets and the shell files are safe to serve cache-first:
  // a new deploy gives them new names. Anything else goes straight to the network.
  const cacheable = url.pathname.startsWith('/assets/') || SHELL.includes(url.pathname);
  if (!cacheable) return;
  e.respondWith(
    caches.match(request).then(
      (hit) =>
        hit ??
        fetch(request).then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(request, copy));
          }
          return res;
        }),
    ),
  );
});
