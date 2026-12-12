// The production build supplies shellFiles and shellVersion. Never cache API or XR traffic.
const scope = self.registration.scope;
const prefix = 'room-factory-shell:' + scope + ':';
const cacheName = prefix + shellVersion;
const shell = new URL('index.html', scope).href;
const urls = new Set(shellFiles.map(file => new URL(file, scope).href));

self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(
    [...urls].map(url => new Request(url, { credentials: 'omit', cache: 'reload' })),
  )));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith(prefix) && key !== cacheName) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || request.headers.has('authorization')) return;
  const url = new URL(request.url);
  if (request.mode === 'navigate') {
    url.search = '';
    url.hash = '';
    if (url.href !== scope && url.href !== shell) return;
    event.respondWith(fetch(request).catch(async () => (await caches.match(shell, { cacheName })) ?? Response.error()));
  } else if (urls.has(url.href) && url.href !== shell) {
    event.respondWith(caches.match(url.href, { cacheName }).then(hit => hit ?? fetch(request)));
  }
});
