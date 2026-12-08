const DISMISSED_KEY = 'rex-webui:install-dismissed';
const DISPLAY_MODE_QUERIES = [
  '(display-mode: standalone)',
  '(display-mode: window-controls-overlay)',
] as const;

export type InstallPlatform = 'ios' | 'macos-safari' | 'chromium' | 'other';

interface InstallPromptEvent extends Event {
  prompt(): Promise<unknown>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

interface InstallSnapshot {
  isInstalled: boolean;
  isDismissed: boolean;
  canPrompt: boolean;
  isPrompting: boolean;
  platform: InstallPlatform;
}

const initialSnapshot: InstallSnapshot = {
  isInstalled: false,
  isDismissed: false,
  canPrompt: false,
  isPrompting: false,
  platform: 'other',
};

export function detectInstallPlatform(userAgent: string, maxTouchPoints = 0): InstallPlatform {
  const mac = /Macintosh|Mac OS X/i.test(userAgent);
  if (/iPhone|iPad|iPod/i.test(userAgent) || (mac && maxTouchPoints > 1)) return 'ios';
  if (/(?:Chrome|Chromium|HeadlessChrome|Helium|Edg|EdgA|OPR|Brave)\//i.test(userAgent)) return 'chromium';
  return mac && /Version\/[^\s]+.*Safari\//i.test(userAgent) ? 'macos-safari' : 'other';
}

function readDismissed(): boolean {
  try {
    return window.localStorage.getItem(DISMISSED_KEY) === 'true';
  } catch {
    return false;
  }
}

export class PwaInstallController {
  private snapshot = initialSnapshot;
  private readonly listeners = new Set<() => void>();
  private pendingPrompt: InstallPromptEvent | undefined;
  private activePrompt: InstallPromptEvent | undefined;
  private installedByEvent = false;
  private detach: (() => void) | undefined;

  getSnapshot = (): InstallSnapshot => this.snapshot;
  getServerSnapshot = (): InstallSnapshot => initialSnapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  start(): void {
    if (this.detach || typeof window === 'undefined') return;
    const modes = typeof window.matchMedia === 'function'
      ? DISPLAY_MODE_QUERIES.map((query) => window.matchMedia(query))
      : [];
    const nav: Navigator & { standalone?: boolean } = window.navigator;
    const isInstalled = () => this.installedByEvent || nav.standalone === true || modes.some((mode) => mode.matches);
    const onDisplayMode = () => {
      const installed = isInstalled();
      if (installed) this.pendingPrompt = undefined;
      this.update({ isInstalled: installed, canPrompt: Boolean(this.pendingPrompt) });
    };
    const onBeforeInstallPrompt = (event: Event) => {
      const prompt = event as InstallPromptEvent;
      if (typeof prompt.prompt !== 'function') return;
      event.preventDefault();
      if (this.snapshot.isInstalled) return;
      this.pendingPrompt = prompt;
      this.update({ canPrompt: true });
    };
    const onAppInstalled = () => this.markInstalled();

    for (const mode of modes) {
      if (mode.addEventListener) mode.addEventListener('change', onDisplayMode);
      else mode.addListener?.(onDisplayMode);
    }
    window.addEventListener('beforeinstallprompt', onBeforeInstallPrompt);
    window.addEventListener('appinstalled', onAppInstalled);
    this.detach = () => {
      for (const mode of modes) {
        if (mode.removeEventListener) mode.removeEventListener('change', onDisplayMode);
        else mode.removeListener?.(onDisplayMode);
      }
      window.removeEventListener('beforeinstallprompt', onBeforeInstallPrompt);
      window.removeEventListener('appinstalled', onAppInstalled);
    };

    this.update({
      isInstalled: isInstalled(),
      isDismissed: readDismissed(),
      platform: detectInstallPlatform(nav.userAgent, nav.maxTouchPoints),
    });
  }

  stop(): void {
    this.detach?.();
    this.detach = undefined;
    this.pendingPrompt = undefined;
    this.activePrompt = undefined;
    this.installedByEvent = false;
    this.update(initialSnapshot);
  }

  async prompt(): Promise<boolean> {
    const event = this.pendingPrompt;
    if (!event || this.activePrompt || this.snapshot.isInstalled) return false;
    this.pendingPrompt = undefined;
    this.activePrompt = event;
    this.update({ canPrompt: false, isPrompting: true });
    try {
      await event.prompt();
      const choice = await event.userChoice;
      if (choice.outcome === 'accepted' && this.activePrompt === event) this.markInstalled();
      return true;
    } catch {
      return this.snapshot.isInstalled;
    } finally {
      if (this.activePrompt === event) {
        this.activePrompt = undefined;
        this.update({ isPrompting: false });
      }
    }
  }

  dismiss(): void {
    try {
      window.localStorage.setItem(DISMISSED_KEY, 'true');
    } catch {
      // Keep the preference for the current page when storage is unavailable.
    }
    this.update({ isDismissed: true });
  }

  private markInstalled(): void {
    this.installedByEvent = true;
    this.pendingPrompt = undefined;
    this.update({ isInstalled: true, canPrompt: false });
  }

  private update(changes: Partial<InstallSnapshot>): void {
    if (Object.keys(changes).every((key) => {
      const field = key as keyof InstallSnapshot;
      return this.snapshot[field] === changes[field];
    })) return;
    this.snapshot = { ...this.snapshot, ...changes };
    for (const listener of this.listeners) listener();
  }
}

export const pwaInstallController = new PwaInstallController();

export async function registerRexServiceWorker(): Promise<void> {
  if (typeof navigator === 'undefined') return;
  try {
    await navigator.serviceWorker?.register('/sw.js', { scope: '/' });
  } catch {
    // The workbench is still usable when the browser disallows registration.
  }
}
