import { useCallback, useEffect, useState } from 'react';
import { MOBILE_BREAKPOINT_PX } from '../protocol/ownership';
import { parseRouteHash, type RouteTarget } from '../protocol/urlRoute';
import { installVisualViewportVars } from '../protocol/visualViewport';

const FONT_STORAGE_KEY = 'rex-webui:font-size';
const MIN_FONT = 10;
const MAX_FONT = 22;

export function clampFontSize(n: number): number {
  return Math.min(MAX_FONT, Math.max(MIN_FONT, n));
}

function readInitialFontSize(): number {
  if (typeof window !== 'undefined') {
    const saved = Number(window.localStorage?.getItem(FONT_STORAGE_KEY));
    if (Number.isFinite(saved) && saved >= MIN_FONT && saved <= MAX_FONT) {
      return saved;
    }
    if (window.innerWidth < 900) return 12;
  }
  return 13;
}

export interface UseViewportResult {
  viewportWidth: number;
  viewportHeight: number;
  isMobile: boolean;
  sidebarOpen: boolean;
  setSidebarOpen: React.Dispatch<React.SetStateAction<boolean>>;
  mobileScreen: 'home' | 'terminal';
  pendingRoute: RouteTarget | null;
  clearPendingRoute: () => void;
  navigateMobileTerminal: () => void;
  navigateMobileHome: () => void;
  fontSize: number;
  stepFontSize: (delta: number) => void;
}

/**
 * Manages viewport metrics, mobile home/terminal hash routing, sidebar state, and font zoom.
 */
export function useViewport(): UseViewportResult {
  const [initialRoute] = useState(() => parseRouteHash(typeof window !== 'undefined' ? window.location.hash : ''));
  const [pendingRoute, setPendingRoute] = useState<RouteTarget | null>(() =>
    initialRoute.hostId || initialRoute.session ? initialRoute : null,
  );
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1440,
  );
  const [viewportHeight, setViewportHeight] = useState<number>(() =>
    typeof window !== 'undefined' ? window.visualViewport?.height || window.innerHeight : 900,
  );
  const [mobileScreen, setMobileScreen] = useState<'home' | 'terminal'>(() =>
    initialRoute.mobileTerminal ? 'terminal' : 'home',
  );
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= MOBILE_BREAKPOINT_PX : true,
  );
  const [fontSize, setFontSize] = useState<number>(readInitialFontSize);

  const isMobile = viewportWidth < MOBILE_BREAKPOINT_PX;

  useEffect(() => {
    try {
      window.localStorage?.setItem(FONT_STORAGE_KEY, String(fontSize));
    } catch {
      // Ignore storage quota / privacy mode errors
    }
  }, [fontSize]);

  // Global font zoom shortcuts (Cmd/Ctrl + = / - / 0)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      if (e.key === '=' || e.key === '+') {
        e.preventDefault();
        setFontSize((s) => clampFontSize(s + 1));
      } else if (e.key === '-') {
        e.preventDefault();
        setFontSize((s) => clampFontSize(s - 1));
      } else if (e.key === '0') {
        e.preventDefault();
        setFontSize(isMobile ? 12 : 13);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isMobile]);

  // Track visualViewport for Android/iOS soft-keyboard resize & browser Back navigation
  useEffect(() => {
    const vvHandle = installVisualViewportVars(document, window, (snap) => {
      setViewportWidth(snap.width);
      setViewportHeight(snap.height);
      setSidebarOpen((prev) => (snap.width < MOBILE_BREAKPOINT_PX ? false : prev || true));
    });
    const onPopState = () => {
      const route = parseRouteHash(window.location.hash);
      setMobileScreen(route.mobileTerminal ? 'terminal' : 'home');
      setPendingRoute(route.hostId || route.session ? route : null);
    };
    window.addEventListener('popstate', onPopState);
    return () => {
      vvHandle.dispose();
      window.removeEventListener('popstate', onPopState);
    };
  }, []);

  const clearPendingRoute = useCallback(() => setPendingRoute(null), []);

  const navigateMobileTerminal = useCallback(() => {
    clearPendingRoute();
    setMobileScreen('terminal');
    if (typeof window !== 'undefined' && !parseRouteHash(window.location.hash).mobileTerminal) {
      window.history.pushState({ rexMobile: 'terminal' }, '', '#terminal');
    }
  }, [clearPendingRoute]);

  const navigateMobileHome = useCallback(() => {
    clearPendingRoute();
    setMobileScreen('home');
    if (typeof window !== 'undefined' && window.location.hash) {
      window.history.replaceState({ rexMobile: 'home' }, '', window.location.pathname + window.location.search);
    }
  }, [clearPendingRoute]);

  const stepFontSize = useCallback((delta: number) => {
    setFontSize((s) => clampFontSize(s + delta));
  }, []);

  return {
    viewportWidth,
    viewportHeight,
    isMobile,
    sidebarOpen,
    setSidebarOpen,
    mobileScreen,
    pendingRoute,
    clearPendingRoute,
    navigateMobileTerminal,
    navigateMobileHome,
    fontSize,
    stepFontSize,
  };
}
