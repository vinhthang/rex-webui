import { useEffect, useRef } from 'react';
import { Download, X } from 'lucide-react';
import type { usePwaInstall } from '../hooks/usePwaInstall';
import type { InstallPlatform } from '../protocol/pwaInstall';

type InstallControls = ReturnType<typeof usePwaInstall>;

export function InstallAppButton({ install }: { install: InstallControls }) {
  if (install.isInstalled || install.isDismissed) return null;

  return (
    <button
      type="button"
      className="btn-sm install-app-btn"
      data-testid="install-app-btn"
      disabled={install.isPrompting}
      onClick={install.requestInstall}
    >
      <Download size={14} aria-hidden="true" />
      Install
    </button>
  );
}

function InstallSteps({ platform }: { platform: InstallPlatform }) {
  switch (platform) {
    case 'ios':
      return <p>Open this page in Safari, then choose <strong>Share → Add to Home Screen</strong>. Turn on <strong>Open as Web App</strong> if shown, then tap <strong>Add</strong>.</p>;
    case 'macos-safari':
      return <p>In Safari, choose <strong>File → Add to Dock…</strong>, then click <strong>Add</strong>.</p>;
    case 'chromium':
      if (/Android/i.test(navigator.userAgent)) {
        return <p>Open the browser menu, then choose <strong>Add to home screen → Install</strong>.</p>;
      }
      return (
        <>
          <p>Use the install icon in the address bar. In Chrome or Helium, look for <strong>Install page as app…</strong> in the browser menu.</p>
          <p>In Edge, choose <strong>More tools → Apps → Install this site as an app</strong>.</p>
        </>
      );
    default:
      return <p>Look for an install or home-screen action in your browser menu. You can also open Rex in Chrome, Edge, or Safari to install it.</p>;
  }
}

export function InstallAppModal({ install }: { install: InstallControls }) {
  const { showInstructions, closeInstructions } = install;
  const closeButton = useRef<HTMLButtonElement>(null);
  const dismissButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!showInstructions) return;
    const previous = document.activeElement;
    closeButton.current?.focus();
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      closeInstructions();
    };
    window.addEventListener('keydown', onEscape, true);
    return () => {
      window.removeEventListener('keydown', onEscape, true);
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, [showInstructions, closeInstructions]);

  if (!showInstructions) return null;

  return (
    <div
      className="install-app-backdrop"
      data-testid="install-app-backdrop"
      onClick={(event) => { if (event.target === event.currentTarget) closeInstructions(); }}
    >
      <section
        className="install-app-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Install Rex App"
        data-testid="install-app-modal"
        onKeyDown={(event) => {
          if (event.key !== 'Tab') return;
          const first = closeButton.current;
          const last = dismissButton.current;
          if (event.shiftKey ? document.activeElement === first : document.activeElement === last) {
            event.preventDefault();
            (event.shiftKey ? last : first)?.focus();
          }
        }}
      >
        <header className="install-app-modal-header">
          <img src="/icon-192.png" width="36" height="36" alt="" />
          <h2>Install Rex App</h2>
          <button ref={closeButton} type="button" className="icon-btn" onClick={closeInstructions} aria-label="Close install instructions">
            <X size={17} />
          </button>
        </header>
        <div className="install-app-steps">
          <InstallSteps platform={install.platform} />
        </div>
        <footer>
          <button ref={dismissButton} type="button" className="btn-sm" onClick={install.dismiss}>
            Hide install button
          </button>
        </footer>
      </section>
    </div>
  );
}
