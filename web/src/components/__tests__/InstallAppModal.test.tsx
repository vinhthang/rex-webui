import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../App';
import { pwaInstallController } from '../../protocol/pwaInstall';

vi.mock('../SplitStage', () => ({ SplitStage: () => null }));
vi.mock('../../protocol/snapshotWasm', () => ({
  loadSnapshotWasm: vi.fn(async () => ({ activeAllocs: () => 0, scan: () => ({ status: 'none' }) })),
}));

const safari = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/18.0 Safari/605.1.15';
const ios = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) Version/18.0 Mobile Safari/605.1.15';
const chromium = 'Mozilla/5.0 (X11; Linux x86_64) Chrome/130.0 Safari/537.36';

let storage: Map<string, string>;

beforeEach(() => {
  storage = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => ({ ok: input === '/ghostsnp.wasm' })));
});

afterEach(() => {
  cleanup();
  pwaInstallController.stop();
  vi.unstubAllGlobals();
});

function configureBrowser(userAgent: string, width = 1440, installed = false) {
  vi.stubGlobal('innerWidth', width);
  vi.stubGlobal('navigator', { userAgent, maxTouchPoints: 0 });
  vi.stubGlobal('matchMedia', vi.fn((media: string) =>
    Object.assign(new EventTarget(), { media, matches: installed && media === '(display-mode: standalone)' }),
  ));
  pwaInstallController.start();
}

async function renderWorkbench() {
  await act(async () => { render(<App />); });
}

function openInstallModal() {
  fireEvent.click(screen.getByTestId('install-app-btn'));
  const modal = screen.getByTestId('install-app-modal');
  expect(modal).toHaveAttribute('role', 'dialog');
  expect(modal).toHaveAttribute('aria-label', 'Install Rex App');
  expect(modal).toHaveAttribute('aria-modal', 'true');
  return within(modal);
}

describe('Install Rex App', () => {
  it('opens the native prompt in one click when available and offers steps after it is consumed', async () => {
    configureBrowser(chromium);
    const prompt = vi.fn().mockResolvedValue(undefined);
    const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
      prompt, userChoice: Promise.resolve({ outcome: 'dismissed' }),
    });
    window.dispatchEvent(event);
    await renderWorkbench();

    await act(async () => {
      fireEvent.click(screen.getByTestId('install-app-btn'));
      expect(prompt).toHaveBeenCalledOnce();
    });
    expect(screen.queryByTestId('install-app-modal')).toBeNull();
    expect(openInstallModal().getByText(/Install page as app/)).toBeInTheDocument();
    expect(prompt).toHaveBeenCalledOnce();
  });

  it.each([
    [safari, 1440, /File → Add to Dock/],
    [ios, 390, /Share → Add to Home Screen/],
    [chromium, 1440, /Install page as app/],
  ] as const)('shows browser-specific steps for %s at %ipx', async (userAgent, width, steps) => {
    configureBrowser(userAgent, width);
    await renderWorkbench();
    const button = screen.getByTestId('install-app-btn');
    button.focus();
    expect(openInstallModal().getByText(steps)).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('install-app-modal')).toBeNull();
    expect(button).toHaveFocus();
    openInstallModal();
    fireEvent.click(screen.getByTestId('install-app-backdrop'));
    expect(screen.queryByTestId('install-app-modal')).toBeNull();
  });

  it('hides the button on dismissal and can still open the instructions from the palette', async () => {
    configureBrowser(safari);
    await renderWorkbench();
    fireEvent.click(openInstallModal().getByRole('button', { name: 'Hide install button' }));
    expect(storage.get('rex-webui:install-dismissed')).toBe('true');
    expect(screen.queryByTestId('install-app-btn')).toBeNull();
    expect(screen.queryByTestId('install-app-modal')).toBeNull();

    fireEvent.click(screen.getByTestId('command-palette-toggle'));
    const palette = within(screen.getByTestId('command-palette'));
    fireEvent.click(palette.getByText('Install Rex App'));
    expect(screen.queryByTestId('command-palette')).toBeNull();
    expect(within(screen.getByTestId('install-app-modal')).getByText(/File → Add to Dock/)).toBeInTheDocument();
  });

  it.each([1440, 390])('hides install entry points in standalone mode at width %i', async (width) => {
    configureBrowser(chromium, width, true);
    await renderWorkbench();
    expect(screen.queryByTestId('install-app-btn')).toBeNull();
    if (width === 1440) {
      fireEvent.click(screen.getByTestId('command-palette-toggle'));
      expect(within(screen.getByTestId('command-palette')).queryByText('Install Rex App')).toBeNull();
    }
  });
});
