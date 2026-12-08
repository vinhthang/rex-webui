import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const publicFile = (name: string) => new URL('../../../public/' + name, import.meta.url);
const origin = 'https://rex.example';

function setupWorker() {
  const listeners = new Map<string, (event: any) => void>();
  const self = {
    location: { origin },
    skipWaiting: vi.fn().mockResolvedValue(undefined),
    clients: { claim: vi.fn().mockResolvedValue(undefined) },
    addEventListener: (name: string, listener: (event: any) => void) => listeners.set(name, listener),
  };
  const cache = { match: vi.fn().mockResolvedValue(undefined), put: vi.fn().mockResolvedValue(undefined) };
  const caches = {
    keys: vi.fn().mockResolvedValue(['rex-static-v0', 'rex-static-v1', 'example-cache']),
    delete: vi.fn().mockResolvedValue(true),
    open: vi.fn().mockResolvedValue(cache),
  };
  const fetch = vi.fn();
  runInNewContext(readFileSync(publicFile('sw.js'), 'utf8'), { self, caches, fetch, URL, Response });

  function dispatchFetch(path: string, options: { method?: string; mode?: string; accept?: string } = {}) {
    const request = {
      url: new URL(path, origin).href,
      method: options.method ?? 'GET',
      mode: options.mode ?? 'cors',
      headers: new Headers(options.accept ? { Accept: options.accept } : {}),
    };
    const event = { request, respondWith: vi.fn(), waitUntil: vi.fn() };
    listeners.get('fetch')!(event);
    return {
      ...event,
      response: () => event.respondWith.mock.calls[0]?.[0] as Promise<Response>,
      settle: () => Promise.all(event.waitUntil.mock.calls.map(([work]) => work)),
    };
  }

  return { listeners, self, cache, caches, fetch, dispatchFetch };
}

describe('Rex service worker', () => {
  let worker: ReturnType<typeof setupWorker>;
  beforeEach(() => { worker = setupWorker(); });

  it('activates immediately and clears only stale Rex caches', async () => {
    for (const event of ['install', 'activate']) {
      const waitUntil = vi.fn();
      worker.listeners.get(event)!({ waitUntil });
      await waitUntil.mock.calls[0][0];
    }
    expect(worker.self.skipWaiting).toHaveBeenCalledOnce();
    expect(worker.caches.delete).toHaveBeenCalledExactlyOnceWith('rex-static-v0');
    expect(worker.self.clients.claim).toHaveBeenCalledOnce();
  });

  it('leaves API, event streams, cross-origin, non-GET, and other files to the browser', () => {
    for (const event of [
      worker.dispatchFetch('/api/hosts'),
      worker.dispatchFetch('/api/hosts/host-arm/control'),
      worker.dispatchFetch('/assets/events', { accept: 'text/event-stream' }),
      worker.dispatchFetch('https://idp.example/assets/sign-in.js'),
      worker.dispatchFetch('/assets/app.js', { method: 'POST' }),
      worker.dispatchFetch('/sw.js'),
    ]) expect(event.respondWith).not.toHaveBeenCalled();
    expect(worker.fetch).not.toHaveBeenCalled();
    expect(worker.caches.open).not.toHaveBeenCalled();
  });

  it('returns the network navigation response including an SSO redirect and only falls back on rejection', async () => {
    const redirect = Response.redirect('https://idp.example/login', 302);
    worker.fetch.mockResolvedValueOnce(redirect).mockRejectedValueOnce(new Error('offline'));
    const navigation = worker.dispatchFetch('/', { mode: 'navigate' });
    expect(await navigation.response()).toBe(redirect);
    expect(worker.fetch).toHaveBeenCalledWith(navigation.request);
    const offline = await worker.dispatchFetch('/', { mode: 'navigate' }).response();
    expect(await offline.text()).toEqual(expect.stringMatching(/Rex WebUI — Offline[\s\S]+<button[^>]*>Reload<\/button>/));
    expect(offline.headers.get('Cache-Control')).toContain('no-store');
    expect(worker.caches.open).not.toHaveBeenCalled();
  });

  it('serves a cached asset immediately and updates it only after a successful network response', async () => {
    const cached = new Response('old script');
    const fresh = new Response('new script', { headers: { 'Content-Type': 'text/javascript' } });
    worker.cache.match.mockResolvedValue(cached);
    let finishFetch!: (result: Response) => void;
    worker.fetch.mockImplementation(() => new Promise((resolve) => { finishFetch = resolve; }));
    const fetchEvent = worker.dispatchFetch('/assets/app.js');
    expect(await fetchEvent.response()).toBe(cached);
    expect(worker.cache.put).not.toHaveBeenCalled();
    finishFetch(fresh);
    await fetchEvent.settle();
    expect(worker.caches.open).toHaveBeenCalledExactlyOnceWith('rex-static-v1');
    expect(worker.cache.put).toHaveBeenCalledExactlyOnceWith(fetchEvent.request, expect.any(Response));
    expect(await worker.cache.put.mock.calls[0][1].text()).toBe('new script');
  });

  it('does not cache non-200s, redirected sign-in pages, or HTML returned for static URLs', async () => {
    const redirected = new Response('<h1>Sign in</h1>');
    Object.defineProperty(redirected, 'redirected', { value: true });
    for (const response of [
      new Response('not found', { status: 404 }),
      redirected,
      new Response('<h1>Sign in</h1>', { headers: { 'Content-Type': 'text/html; charset=UTF-8' } }),
    ]) {
      worker.fetch.mockResolvedValueOnce(response);
      const event = worker.dispatchFetch('/icon-192.png');
      expect(await event.response()).toBe(response);
      await event.settle();
    }
    expect(worker.cache.put).not.toHaveBeenCalled();
  });
});

it('includes the install manifest and the four PNG icon sizes in public assets', () => {
  const manifest = JSON.parse(readFileSync(publicFile('manifest.webmanifest'), 'utf8'));
  expect(manifest).toMatchObject({
    name: 'Rex WebUI — Multi-Host Terminal Workbench',
    id: '/', scope: '/', start_url: '/',
    display: 'standalone', display_override: ['window-controls-overlay', 'standalone'],
    icons: [
      { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      { src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
    ],
  });
  for (const [name, size, colorType] of [
    ['icon-192.png', 192, 6],
    ['icon-512.png', 512, 6],
    ['icon-maskable-512.png', 512, 6],
    ['apple-touch-icon.png', 180, 2],
  ] as const) {
    const png = readFileSync(publicFile(name));
    expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    expect([png.readUInt32BE(16), png.readUInt32BE(20), png.readUInt8(25)]).toEqual([size, size, colorType]);
  }
});
