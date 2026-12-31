const cacheName = 'hevy-gtg-shell-v1';

async function cacheShell(cache, response) {
  const html = await response.clone().text();
  const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map(([, path]) => path);
  const uniqueAssets = [...new Set(assets)];
  const existing = await Promise.all(uniqueAssets.map((path) => cache.match(path)));
  const missing = uniqueAssets.filter((_, index) => !existing[index]);
  if (missing.length) await cache.addAll(missing);
  await cache.put('/', response);
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    const shell = await fetch('/', { cache: 'reload' });
    if (!shell.ok) throw new Error('App shell unavailable');
    await cacheShell(cache, shell);
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname === '/' && request.mode === 'navigate') {
    event.respondWith((async () => {
      const cache = await caches.open(cacheName);
      try {
        const response = await fetch(request);
        if (response.ok && !url.search) {
          await cacheShell(cache, response.clone()).catch(() => {});
        }
        return response;
      } catch {
        return (await cache.match('/')) ?? Response.error();
      }
    })());
  } else if (url.pathname.startsWith('/assets/')) {
    event.respondWith((async () => {
      const cache = await caches.open(cacheName);
      return (await cache.match(request)) ?? fetch(request);
    })());
  }
});
