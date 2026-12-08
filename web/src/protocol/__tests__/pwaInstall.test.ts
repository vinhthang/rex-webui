import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { detectInstallPlatform, PwaInstallController, registerRexServiceWorker } from '../pwaInstall';

const standalone = '(display-mode: standalone)';
const overlay = '(display-mode: window-controls-overlay)';

function setupDisplayMode(mode?: string) {
  const media = new Map<string, MediaQueryList>();
  vi.stubGlobal('matchMedia', vi.fn((query: string) => {
    const list = Object.assign(new EventTarget(), { media: query, matches: query === mode });
    media.set(query, list as MediaQueryList);
    return list;
  }));
  return media;
}

function dispatchInstallPrompt(outcome: 'accepted' | 'dismissed') {
  const prompt = vi.fn().mockResolvedValue(undefined);
  const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
    prompt,
    userChoice: Promise.resolve({ outcome }),
  });
  window.dispatchEvent(event);
  return event;
}

describe('PwaInstallController', () => {
  let controller: PwaInstallController;
  let storage: Map<string, string>;

  beforeEach(() => {
    storage = new Map();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    });
    vi.stubGlobal('navigator', { userAgent: 'Linux', maxTouchPoints: 0 });
    controller = new PwaInstallController();
  });

  afterEach(() => {
    controller.stop();
    vi.unstubAllGlobals();
  });

  it.each([standalone, overlay])('detects %s and reacts when the mode changes', (mode) => {
    const media = setupDisplayMode(mode);
    const update = vi.fn();
    controller.subscribe(update);
    controller.start();
    expect(controller.getSnapshot().isInstalled).toBe(true);
    expect(window.matchMedia).toHaveBeenCalledWith(standalone);
    expect(window.matchMedia).toHaveBeenCalledWith(overlay);
    const active = media.get(mode)!;
    Object.assign(active, { matches: false });
    active.dispatchEvent(new Event('change'));
    expect(controller.getSnapshot().isInstalled).toBe(false);
    expect(update).toHaveBeenCalledTimes(2);
  });

  it('uses navigator.standalone on iOS', () => {
    setupDisplayMode();
    Object.assign(navigator, { standalone: true });
    controller.start();
    expect(controller.getSnapshot().isInstalled).toBe(true);
  });

  it('captures a native prompt, lets subscribers invoke it once, and waits for the result', async () => {
    setupDisplayMode();
    controller.start();
    const update = vi.fn();
    const unsubscribe = controller.subscribe(update);
    let choose!: (result: { outcome: 'accepted' }) => void;
    const userChoice = new Promise<{ outcome: 'accepted' }>((resolve) => { choose = resolve; });
    const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
      prompt: vi.fn().mockResolvedValue(undefined), userChoice,
    });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(update).toHaveBeenCalledOnce();
    expect(controller.getSnapshot().canPrompt).toBe(true);

    const request = controller.prompt();
    expect(event.prompt).toHaveBeenCalledOnce();
    expect(controller.getSnapshot()).toMatchObject({ canPrompt: false, isInstalled: false, isPrompting: true });
    expect(await controller.prompt()).toBe(false);
    choose({ outcome: 'accepted' });
    expect(await request).toBe(true);
    expect(controller.getSnapshot()).toMatchObject({ canPrompt: false, isInstalled: true, isPrompting: false });
    unsubscribe();
    update.mockClear();
    controller.dismiss();
    expect(update).not.toHaveBeenCalled();
  });

  it('clears a waiting prompt when the browser installs the app', async () => {
    setupDisplayMode();
    controller.start();
    const event = dispatchInstallPrompt('accepted');
    expect(controller.getSnapshot().canPrompt).toBe(true);
    window.dispatchEvent(new Event('appinstalled'));
    expect(controller.getSnapshot()).toMatchObject({ isInstalled: true, canPrompt: false });
    expect(await controller.prompt()).toBe(false);
    expect(event.prompt).not.toHaveBeenCalled();
  });

  it('consumes a dismissed native prompt and persists only an explicit button dismissal', async () => {
    setupDisplayMode();
    controller.start();
    const event = dispatchInstallPrompt('dismissed');
    expect(await controller.prompt()).toBe(true);
    expect(event.prompt).toHaveBeenCalledOnce();
    expect(controller.getSnapshot()).toMatchObject({ canPrompt: false, isInstalled: false, isDismissed: false });
    expect(storage.has('rex-webui:install-dismissed')).toBe(false);

    controller.dismiss();
    expect(storage.get('rex-webui:install-dismissed')).toBe('true');
    expect(controller.getSnapshot().isDismissed).toBe(true);
    controller.stop();
    controller.start();
    expect(controller.getSnapshot().isDismissed).toBe(true);
  });
});

describe('detectInstallPlatform', () => {
  it.each([
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) AppleWebKit/605.1.15 CriOS/130.0 Mobile Safari/604.1', 0, 'ios'],
    ['Mozilla/5.0 (iPad; CPU OS 18_0) AppleWebKit/605.1.15 Version/18.0 Safari/604.1', 0, 'ios'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15', 5, 'ios'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15', 0, 'macos-safari'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/130.0 Safari/537.36', 0, 'chromium'],
    ['Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/130.0 Safari/537.36 Edg/130.0', 0, 'chromium'],
    ['Mozilla/5.0 (X11; Linux x86_64) Chromium/130.0 Helium/0.5 Safari/537.36', 0, 'chromium'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15) Gecko/20100101 Firefox/130.0', 0, 'other'],
  ])('detects %s with %i touch points as %s', (userAgent, touchPoints, platform) => {
    expect(detectInstallPlatform(userAgent, touchPoints)).toBe(platform);
  });
});

describe('registerRexServiceWorker', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('registers a worker for the application root', async () => {
    const register = vi.fn().mockResolvedValue({ scope: '/' });
    vi.stubGlobal('navigator', { serviceWorker: { register } });
    await registerRexServiceWorker();
    expect(register).toHaveBeenCalledExactlyOnceWith('/sw.js', { scope: '/' });
  });

  it('does not throw when the API is absent or registration fails', async () => {
    vi.stubGlobal('navigator', {});
    await expect(registerRexServiceWorker()).resolves.toBeUndefined();
    const register = vi.fn().mockRejectedValue(new Error('worker blocked by browser'));
    vi.stubGlobal('navigator', { serviceWorker: { register } });
    await expect(registerRexServiceWorker()).resolves.toBeUndefined();
    expect(register).toHaveBeenCalledOnce();
  });
});
