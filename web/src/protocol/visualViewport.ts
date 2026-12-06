export interface ViewportSnapshot {
  width: number;
  height: number;
  offsetTop: number;
  keyboardOpen: boolean;
}

const KEYBOARD_DELTA_PX = 100;

export function computeViewportSnapshot(
  innerWidth: number,
  innerHeight: number,
  vvHeight?: number,
  vvOffsetTop?: number,
): ViewportSnapshot {
  const height = typeof vvHeight === 'number' && vvHeight > 0 ? Math.round(vvHeight) : innerHeight;
  const offsetTop = typeof vvOffsetTop === 'number' && vvOffsetTop > 0 ? Math.round(vvOffsetTop) : 0;
  const baseline = Math.max(innerHeight, typeof window !== 'undefined' ? window.screen?.height || 0 : 0);
  const keyboardOpen =
    typeof vvHeight === 'number' && vvHeight > 0 && innerHeight - vvHeight > KEYBOARD_DELTA_PX
      ? true
      : typeof vvHeight === 'number' && vvHeight > 0 && baseline > 0 && innerWidth < 900 && baseline - vvHeight > 220 && innerHeight === vvHeight;

  return {
    width: innerWidth,
    height,
    offsetTop,
    keyboardOpen: Boolean(keyboardOpen),
  };
}

export function installVisualViewportVars(
  doc: Document,
  win: Window,
  onChange?: (snap: ViewportSnapshot) => void,
): { dispose(): void } {
  const vv = win.visualViewport;
  const sync = () => {
    const snap = computeViewportSnapshot(win.innerWidth, win.innerHeight, vv?.height, vv?.offsetTop);
    const root = doc.documentElement;
    root.style.setProperty('--vvh', `${snap.height}px`);
    root.style.setProperty('--vvo', `${snap.offsetTop}px`);
    root.dataset.keyboardOpen = snap.keyboardOpen ? 'true' : 'false';
    if (snap.offsetTop > 0) {
      try {
        win.scrollTo?.(0, 0);
      } catch {
        // Ignore non-scrollable environments
      }
    }
    onChange?.(snap);
  };

  sync();
  win.addEventListener('resize', sync);
  vv?.addEventListener('resize', sync);
  vv?.addEventListener('scroll', sync);

  return {
    dispose() {
      win.removeEventListener('resize', sync);
      vv?.removeEventListener('resize', sync);
      vv?.removeEventListener('scroll', sync);
    },
  };
}
