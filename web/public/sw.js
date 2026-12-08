const CACHE_PREFIX = 'rex-static-';
const STATIC_CACHE = 'rex-static-v1';

const OFFLINE_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Rex WebUI — Offline</title>
  <style>
    :root { color-scheme: dark; background: #0a0d12; color: #e6edf3; font: 16px system-ui, sans-serif; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; }
    main { max-width: 24rem; margin: 1rem; padding: 1.5rem; border: 1px solid #30363d; border-radius: 12px; background: #161c28; }
    h1 { margin: 0; font-size: 1.35rem; }
    p { color: #a7b1bd; }
    button { padding: .55rem .85rem; border: 1px solid #58a6ff; border-radius: 6px; background: #17283e; color: inherit; font: inherit; cursor: pointer; }
  </style>
</head>
<body>
  <main>
    <h1>Rex WebUI — Offline</h1>
    <p>Reconnect to the network to open your Rex workbench.</p>
    <form method="get"><button type="submit">Reload</button></form>
  </main>
</body>
</html>`;

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter((key) => key.startsWith(CACHE_PREFIX) && key !== STATIC_CACHE)
      .map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

function offlineResponse() {
  return new Response(OFFLINE_HTML, {
    status: 503,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    },
  });
}

function cacheStatic(event) {
  const { request } = event;
  const cache = caches.open(STATIC_CACHE).catch(() => undefined);
  const update = fetch(request).then(async (response) => {
    const type = response.headers.get('Content-Type')?.toLowerCase();
    // A proxy or SPA fallback can return sign-in or index HTML for an asset URL.
    if (response.status === 200 && !response.redirected && type && !type.includes('html') &&
        (!response.url || new URL(response.url).origin === self.location.origin)) {
      try {
        await (await cache)?.put(request, response.clone());
      } catch {
        // A full or unavailable cache must not block the network response.
      }
    }
    return response;
  });
  event.waitUntil(update.catch(() => undefined));
  event.respondWith(cache.then((store) => store?.match(request))
    .catch(() => undefined)
    .then((cached) => cached ?? update));
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname === '/api' || url.pathname.startsWith('/api/') ||
      request.headers.get('Accept')?.toLowerCase().includes('text/event-stream')) return;

  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).catch(offlineResponse));
    return;
  }

  if (url.pathname.startsWith('/assets/') || /^\/icon[^/]*\.png$/.test(url.pathname) ||
      url.pathname === '/apple-touch-icon.png' || url.pathname === '/icon.svg') {
    cacheStatic(event);
  }
});
