import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Bell,
  BookOpen,
  ChevronLeft,
  Columns2,
  Eye,
  FolderOpen,
  Layers,
  Lock,
  Maximize2,
  Menu,
  MessageSquarePlus,
  Minus,
  Monitor,
  MoreHorizontal,
  Plus,
  RefreshCw,
  RotateCcw,
  Rows2,
  Search,
  Server,
  Terminal as TerminalIcon,
} from 'lucide-react';
import { AgentInboxDrawer } from './components/AgentInboxDrawer';
import { DiagnosticsDrawer } from './components/DiagnosticsDrawer';
import { FileExplorerDrawer } from './components/FileExplorerDrawer';
import { MobileActionSheet } from './components/MobileActionSheet';
import { MobileHomeScreen } from './components/MobileHomeScreen';
import { MobileKeybar } from './components/MobileKeybar';
import { SplitStage } from './components/SplitStage';
import { RexControlClient } from './protocol/controlClient';
import {
  computeOwnershipAction,
  MOBILE_BREAKPOINT_PX,
  OwnershipCoordinator,
} from './protocol/ownership';
import { selectTrustedResumeCommand } from './protocol/paneMetadata';
import { loadSnapshotWasm, type SnapshotWasmCodec } from './protocol/snapshotWasm';
import { installVisualViewportVars } from './protocol/visualViewport';
import type {
  AttentionItem,
  DiagnosticEvent,
  FleetSnapshot,
  HostSummary,
  PaneMetadata,
  SessionSummary,
  SessionView,
  WindowView,
} from './protocol/types';

const FONT_STORAGE_KEY = 'rex-webui:font-size';
const MIN_FONT = 10;
const MAX_FONT = 22;

function clampFontSize(n: number): number {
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

function collectBlockIds(win: WindowView | undefined): string[] {
  if (!win?.layers) return [];
  const ids: string[] = [];
  for (const layer of win.layers) {
    if (layer.kind === 'floating' && layer.state === 'minimized') continue;
    for (const blk of layer.blocks ?? []) {
      if (blk.block_id) ids.push(blk.block_id);
    }
  }
  return ids;
}

function summarizeDiagnosticEvent(evType: string, payload: any): string {
  if (evType === 'session_event') {
    const ev = payload?.event;
    if (ev?.type === 'block_event') {
      const be = ev.payload;
      return `${be?.name || 'block_event'} (${String(be?.block_id || '').slice(0, 14)})`;
    }
    return `${ev?.type || 'session_event'} (${String(payload?.session_id || '').slice(0, 14)})`;
  }
  return payload?.session_id ? `${evType} (${String(payload.session_id).slice(0, 14)})` : evType;
}

export function App() {
  const [fleet, setFleet] = useState<FleetSnapshot>({ hosts: [], attention: [] });
  const [localAttention, setLocalAttention] = useState<Record<string, AttentionItem>>({});
  const [paneMetaByBlock, setPaneMetaByBlock] = useState<Record<string, PaneMetadata>>({});
  const [wasm, setWasm] = useState<SnapshotWasmCodec | null>(null);
  const [selectedHostId, setSelectedHostId] = useState<string | null>(null);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [sessionView, setSessionView] = useState<SessionView | null>(null);
  const [controlClient, setControlClient] = useState<RexControlClient | null>(null);
  const [controlStatus, setControlStatus] = useState<'connecting' | 'open' | 'reconnecting' | 'closed'>('closed');
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1440,
  );
  const [viewportHeight, setViewportHeight] = useState<number>(() =>
    typeof window !== 'undefined' ? window.visualViewport?.height || window.innerHeight : 900,
  );
  const [viewOnlyLocked, setViewOnlyLocked] = useState(false);
  const [mobileScreen, setMobileScreen] = useState<'home' | 'terminal'>(() =>
    typeof window !== 'undefined' && window.location.hash === '#terminal' ? 'terminal' : 'home',
  );
  const [mobileRawMode, setMobileRawMode] = useState(false);
  const [mobileKeysOpen, setMobileKeysOpen] = useState(false);
  const [mobileReaderOpen, setMobileReaderOpen] = useState(false);
  const [readerText, setReaderText] = useState('');
  const [readerLoading, setReaderLoading] = useState(false);
  const [mobileSheetOpen, setMobileSheetOpen] = useState(false);
  const [mobileSearchSignal, setMobileSearchSignal] = useState(0);
  const [desktopComposerOpen, setDesktopComposerOpen] = useState(false);
  const readerRef = useRef<HTMLDivElement | null>(null);

  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= MOBILE_BREAKPOINT_PX : true,
  );
  const [inboxOpen, setInboxOpen] = useState(false);
  const [filesOpen, setFilesOpen] = useState(false);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const [diagEvents, setDiagEvents] = useState<DiagnosticEvent[]>([]);
  const [fontSize, setFontSize] = useState<number>(readInitialFontSize);
  const [newSessionName, setNewSessionName] = useState('');
  const [showNewSessionInput, setShowNewSessionInput] = useState(false);
  const [editingWindowId, setEditingWindowId] = useState<string | null>(null);
  const [draftWindowLabel, setDraftWindowLabel] = useState('');

  const controlRef = useRef<RexControlClient | null>(null);
  const activeSessionIdRef = useRef<string | null>(null);
  activeSessionIdRef.current = activeSessionId;
  const coordRef = useRef<OwnershipCoordinator | null>(null);
  const paneSizesRef = useRef<Record<string, { cols: number; rows: number }>>({});
  const pendingJumpRef = useRef<{ hostId: string; sessionId: string; blockId?: string } | null>(null);

  const ownershipMode = computeOwnershipAction(viewportWidth, viewOnlyLocked);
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
      setMobileScreen(window.location.hash === '#terminal' ? 'terminal' : 'home');
    };
    window.addEventListener('popstate', onPopState);
    return () => {
      vvHandle.dispose();
      window.removeEventListener('popstate', onPopState);
    };
  }, []);

  // Load ghostsnp.wasm once
  useEffect(() => {
    let alive = true;
    void fetch('/ghostsnp.wasm')
      .then((r) => loadSnapshotWasm(r))
      .then((c) => {
        if (alive) setWasm(c);
      })
      .catch((err) => {
        if (alive) setErrorBanner(`Failed to load ghostsnp.wasm: ${(err as Error).message}`);
      });
    return () => {
      alive = false;
    };
  }, []);

  // SSE subscription for cross-host fleet status & OSC 7501 attention items
  useEffect(() => {
    let es: EventSource | null = null;
    void fetch('/api/hosts')
      .then((r) => (r.ok ? r.json() : null))
      .then((snap: FleetSnapshot | null) => {
        if (snap) {
          setFleet(snap);
          setSelectedHostId((cur) => cur ?? snap.hosts[0]?.id ?? null);
        }
      })
      .catch(() => {});

    try {
      es = new EventSource('/api/fleet/events');
      es.addEventListener('fleet', (ev) => {
        try {
          const snap = JSON.parse((ev as MessageEvent).data) as FleetSnapshot;
          setFleet(snap);
          setSelectedHostId((cur) => cur ?? snap.hosts[0]?.id ?? null);
        } catch {
          // Ignore malformed event
        }
      });
    } catch {
      // SSE unavailable in some test environments
    }

    return () => {
      es?.close();
    };
  }, []);

  const runControlAction = useCallback(async (label: string, fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (err) {
      setErrorBanner(`${label}: ${(err as Error).message}`);
    }
  }, []);

  const refreshView = useCallback(async (sid: string) => {
    const ctrl = controlRef.current;
    if (!ctrl) return;
    try {
      const view = await ctrl.getView(sid);
      setSessionView(view);
      const liveBlocks = new Set<string>();
      for (const w of view.windows ?? []) {
        for (const bid of collectBlockIds(w)) liveBlocks.add(bid);
      }
      for (const bid of Object.keys(paneSizesRef.current)) {
        if (!liveBlocks.has(bid)) delete paneSizesRef.current[bid];
      }
      setPaneMetaByBlock((prev) => {
        let changed = false;
        const next: Record<string, PaneMetadata> = {};
        for (const [bid, meta] of Object.entries(prev)) {
          if (liveBlocks.has(bid)) next[bid] = meta;
          else changed = true;
        }
        return changed ? next : prev;
      });
    } catch (err) {
      setErrorBanner(`Refresh view: ${(err as Error).message}`);
    }
  }, []);

  const switchSession = useCallback(async (sid: string, targetBlockId?: string) => {
    const ctrl = controlRef.current;
    if (!ctrl) return;
    setErrorBanner(null);
    const view = await ctrl.attachSession(sid);
    setActiveSessionId(sid);
    setSessionView(view);
    if (targetBlockId) {
      await ctrl.focusBlock(sid, targetBlockId);
      const updated = await ctrl.getView(sid);
      setSessionView(updated);
    }
    const curWin = view.windows?.find((w) => w.window_id === view.active_window_id) ?? view.windows?.[0];
    const firstBlock = targetBlockId ?? curWin?.focused_block_id ?? collectBlockIds(curWin)[0] ?? undefined;
    if (firstBlock && selectedHostId) {
      try {
        const ps = await ctrl.programStatus(sid, firstBlock);
        if (ps.records?.length) {
          setLocalAttention((prev) => {
            const next = { ...prev };
            for (const r of ps.records) {
              const recId = r.id ?? '';
              const key = `${selectedHostId}|${firstBlock}|${recId}`;
              next[key] = {
                key,
                host_id: selectedHostId,
                host_label: selectedHostId,
                session_id: sid,
                block_id: firstBlock,
                state: r.state,
                kind: r.kind,
                app: r.effective_app || r.app,
                title: r.title,
                msg: r.msg,
                updated_at: r.updated_at,
              };
            }
            return next;
          });
        }
      } catch {
        // Non-fatal if block doesn't expose program_status
      }
    }
  }, [selectedHostId]);

  // Connect WebSocket control channel whenever selectedHostId changes
  useEffect(() => {
    if (!selectedHostId) return;
    controlRef.current?.close();
    controlRef.current = null;
    setControlClient(null);
    coordRef.current = null;
    setSessions([]);
    setActiveSessionId(null);
    setSessionView(null);
    setPaneMetaByBlock({});
    setDiagEvents([]);
    setErrorBanner(null);

    const wsBase = `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}`;
    const ctrlUrl = `${wsBase}/api/hosts/${encodeURIComponent(selectedHostId)}/control`;

    let cancelled = false;
    const ctrl = new RexControlClient({
      url: ctrlUrl,
      onConnectionState: (st, reason) => {
        setControlStatus(st);
        if (st === 'reconnecting' && reason) {
          setErrorBanner(`Control reconnecting (${reason})...`);
        } else if (st === 'open') {
          setErrorBanner(null);
        }
      },
      onReconnect: () => {
        if (cancelled) return;
        void ctrl
          .bootstrap()
          .then(async (boot) => {
            if (cancelled) return;
            setSessions(boot.attach_all?.sessions ?? []);
            const curSid = activeSessionIdRef.current;
            if (curSid) {
              await switchSession(curSid);
            }
          })
          .catch((err) => {
            if (!cancelled) {
              setErrorBanner(`Reconnect ${selectedHostId}: ${(err as Error).message}`);
            }
          });
      },
      onEvent: (evType, payload, seq) => {
        setDiagEvents((prev) => {
          const at = new Date().toLocaleTimeString([], { hour12: false });
          const next = [
            { seq, at, eventType: evType || 'event', summary: summarizeDiagnosticEvent(evType || 'event', payload) },
            ...prev,
          ];
          return next.slice(0, 40);
        });

        if (evType === 'session_created' && payload?.session) {
          setSessions((prev) => {
            if (prev.some((s) => s.session_id === payload.session.session_id)) return prev;
            return [...prev, payload.session];
          });
        } else if (evType === 'session_destroyed' && payload?.session_id) {
          const destroyedSid = String(payload.session_id);
          setSessions((prev) => prev.filter((s) => s.session_id !== destroyedSid));
          setLocalAttention((prev) => {
            let changed = false;
            const next: Record<string, AttentionItem> = {};
            for (const [k, item] of Object.entries(prev)) {
              if (item.session_id !== destroyedSid) next[k] = item;
              else changed = true;
            }
            return changed ? next : prev;
          });
        } else if (evType === 'session_event' && payload?.session_id) {
          const evName = payload.event?.type;
          if (evName === 'block_closed') {
            const closedBid = String(payload.event?.payload?.block_id || '');
            if (closedBid) {
              delete paneSizesRef.current[closedBid];
              setPaneMetaByBlock((prev) => {
                if (!(closedBid in prev)) return prev;
                const next = { ...prev };
                delete next[closedBid];
                return next;
              });
              setLocalAttention((prev) => {
                let changed = false;
                const next: Record<string, AttentionItem> = {};
                for (const [k, item] of Object.entries(prev)) {
                  if (item.block_id !== closedBid || item.host_id !== selectedHostId) {
                    next[k] = item;
                  } else {
                    changed = true;
                  }
                }
                return changed ? next : prev;
              });
            }
          }
          if (
            evName === 'session_view_changed' ||
            evName === 'active_window_changed' ||
            evName === 'window_created' ||
            evName === 'window_closed' ||
            evName === 'block_created' ||
            evName === 'block_closed'
          ) {
            if (activeSessionIdRef.current && activeSessionIdRef.current === payload.session_id) {
              void refreshView(activeSessionIdRef.current);
            }
          } else if (evName === 'block_event' && payload.event?.payload) {
            const be = payload.event.payload;
            const bid = String(be.block_id || '');
            const bName = be.name;
            const bp = be.payload;

            if (bName === 'process_changed' && bid) {
              setPaneMetaByBlock((prev) => {
                const cur = prev[bid] ?? { ports: [], resumeRecords: [] };
                return {
                  ...prev,
                  [bid]: {
                    ...cur,
                    foregroundName: bp?.foreground?.name ?? cur.foregroundName,
                    cwd: bp?.foreground?.cwd ?? cur.cwd,
                  },
                };
              });
            } else if (bName === 'pwd_changed' && bid) {
              setPaneMetaByBlock((prev) => {
                const cur = prev[bid] ?? { ports: [], resumeRecords: [] };
                return {
                  ...prev,
                  [bid]: { ...cur, cwd: bp?.pwd ?? cur.cwd },
                };
              });
            } else if (bName === 'title_changed' && bid) {
              setPaneMetaByBlock((prev) => {
                const cur = prev[bid] ?? { ports: [], resumeRecords: [] };
                return {
                  ...prev,
                  [bid]: {
                    ...cur,
                    title: bp?.title ?? cur.title,
                    foregroundName: bp?.owner?.name ?? cur.foregroundName,
                  },
                };
              });
            } else if (bName === 'ports_changed' && bid) {
              setPaneMetaByBlock((prev) => {
                const cur = prev[bid] ?? { ports: [], resumeRecords: [] };
                return {
                  ...prev,
                  [bid]: { ...cur, ports: Array.isArray(bp?.ports) ? bp.ports : [] },
                };
              });
            } else if (bName === 'program_resume_changed' && bid) {
              setPaneMetaByBlock((prev) => {
                const cur = prev[bid] ?? { ports: [], resumeRecords: [] };
                return {
                  ...prev,
                  [bid]: { ...cur, resumeRecords: Array.isArray(bp?.records) ? bp.records : [] },
                };
              });
            } else if (bName === 'program_status_changed') {
              const recId = bp?.id ?? '';
              const r = bp?.record;
              const key = `${selectedHostId}|${bid}|${recId}`;
              if (r?.state) {
                setLocalAttention((prev) => ({
                  ...prev,
                  [key]: {
                    key,
                    host_id: selectedHostId,
                    host_label: selectedHostId,
                    session_id: payload.session_id,
                    block_id: bid,
                    state: r.state,
                    kind: r.kind,
                    app: r.effective_app || r.app,
                    title: r.title,
                    msg: r.msg,
                    updated_at: r.updated_at,
                  },
                }));
              }
            } else if (bName === 'program_status_removed') {
              const ids: string[] = [];
              if (bp?.id) ids.push(String(bp.id));
              if (Array.isArray(bp?.ids)) {
                for (const id of bp.ids) ids.push(String(id));
              }
              if (ids.length === 0) ids.push('');
              setLocalAttention((prev) => {
                let mutated = false;
                const next = { ...prev };
                for (const id of ids) {
                  const key = `${selectedHostId}|${bid}|${id}`;
                  if (key in next) {
                    delete next[key];
                    mutated = true;
                  }
                }
                return mutated ? next : prev;
              });
            }
          }
        }
      },
    });

    controlRef.current = ctrl;
    setControlClient(ctrl);
    coordRef.current = new OwnershipCoordinator({
      own: (sid, ids) => ctrl.ownBlocks(sid, ids),
      disown: (sid, ids) => ctrl.disownBlocks(sid, ids),
      resize: (sid, bid, c, r, cw, ch) => ctrl.terminalResize(sid, bid, c, r, cw, ch),
    });

    void ctrl
      .connect()
      .then(() => ctrl.bootstrap())
      .then(async (boot) => {
        if (cancelled) return;
        const list = boot.attach_all?.sessions ?? [];
        setSessions(list);

        const jump = pendingJumpRef.current;
        if (jump && jump.hostId === selectedHostId) {
          pendingJumpRef.current = null;
          if (jump.sessionId === '__create__') {
            const created = await ctrl.createSession(jump.blockId || 'mobile');
            const after = await ctrl.listSessions();
            setSessions(after.sessions ?? []);
            await switchSession(created.session_id);
          } else {
            await switchSession(jump.sessionId, jump.blockId);
          }
          return;
        }
        if (boot.selected_session?.view) {
          setActiveSessionId(boot.selected_session.view.session_id);
          setSessionView(boot.selected_session.view);
        } else if (list.length > 0) {
          await switchSession(list[0].session_id);
        } else {
          const created = await ctrl.createSession('web-main');
          const after = await ctrl.listSessions();
          setSessions(after.sessions ?? []);
          await switchSession(created.session_id);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setErrorBanner(`Host ${selectedHostId}: ${(err as Error).message}`);
        }
      });

    return () => {
      cancelled = true;
      setControlClient(null);
      ctrl.close();
    };
  }, [selectedHostId]);

  const activeWindow: WindowView | undefined = useMemo(() => {
    if (!sessionView?.windows?.length) return undefined;
    return sessionView.windows.find((w) => w.window_id === sessionView.active_window_id) ?? sessionView.windows[0];
  }, [sessionView]);

  const activeBlockIds = useMemo(() => collectBlockIds(activeWindow), [activeWindow]);
  const focusedBlockId = activeWindow?.focused_block_id ?? activeBlockIds[0] ?? null;

  const stashedLayers = useMemo(() => {
    return (activeWindow?.layers ?? []).filter((l) => l.kind === 'floating' && l.state === 'minimized');
  }, [activeWindow]);

  // Sync resize ownership cleanly across desktop & mobile (auto-fit owner by default, disown if View-Only locked)
  useEffect(() => {
    const coord = coordRef.current;
    if (!coord || !activeSessionId || sessionView?.session_id !== activeSessionId || activeBlockIds.length === 0) return;
    if (isMobile && mobileScreen !== 'terminal') return;
    void coord
      .syncViewport(
        activeSessionId,
        activeBlockIds,
        viewportWidth,
        viewOnlyLocked,
        120,
        36,
        undefined,
        undefined,
        paneSizesRef.current,
      )
      .catch(() => {});
  }, [activeSessionId, sessionView?.session_id, activeBlockIds.join(','), viewportWidth, viewOnlyLocked, isMobile, mobileScreen]);

  const mergedAttention = useMemo(() => {
    const map = new Map<string, AttentionItem>();
    for (const item of fleet.attention) map.set(item.key, item);
    for (const [k, item] of Object.entries(localAttention)) map.set(k, item);
    return Array.from(map.values()).sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''));
  }, [fleet.attention, localAttention]);

  const unreadAttentionCount = mergedAttention.filter(
    (i) => i.state === 'done' || i.state === 'blocked' || i.state === 'error',
  ).length;

  const activeHost: HostSummary | undefined = fleet.hosts.find((h) => h.id === selectedHostId);
  const activeSessionLabel =
    sessions.find((s) => s.session_id === activeSessionId)?.label ||
    sessionView?.label ||
    activeSessionId?.slice(0, 12) ||
    'session';

  const focusedResumeChoice = focusedBlockId
    ? selectTrustedResumeCommand(
        paneMetaByBlock[focusedBlockId]?.resumeRecords,
        paneMetaByBlock[focusedBlockId]?.foregroundName,
      )
    : null;

  const toggleDrawer = (target: 'inbox' | 'files' | 'diagnostics') => {
    setInboxOpen(target === 'inbox' ? (v) => !v : false);
    setFilesOpen(target === 'files' ? (v) => !v : false);
    setDiagnosticsOpen(target === 'diagnostics' ? (v) => !v : false);
  };

  const navigateMobileTerminal = () => {
    setMobileScreen('terminal');
    if (typeof window !== 'undefined' && window.location.hash !== '#terminal') {
      window.history.pushState({ rexMobile: 'terminal' }, '', '#terminal');
    }
  };

  const navigateMobileHome = () => {
    setMobileSheetOpen(false);
    setMobileReaderOpen(false);
    setMobileScreen('home');
    if (typeof window !== 'undefined' && window.location.hash === '#terminal') {
      window.history.replaceState({ rexMobile: 'home' }, '', window.location.pathname + window.location.search);
    }
  };

  const refreshReaderText = useCallback(async () => {
    const ctrl = controlRef.current;
    if (!ctrl || !activeSessionId || !focusedBlockId) return;
    setReaderLoading(true);
    try {
      const txt = await ctrl.terminalFormatText(activeSessionId, focusedBlockId);
      setReaderText(txt);
      requestAnimationFrame(() => {
        if (readerRef.current) {
          readerRef.current.scrollTop = readerRef.current.scrollHeight;
        }
      });
    } catch (err) {
      setErrorBanner(`Reader refresh failed: ${(err as Error).message}`);
    } finally {
      setReaderLoading(false);
    }
  }, [activeSessionId, focusedBlockId]);

  const toggleMobileReader = () => {
    const next = !mobileReaderOpen;
    setMobileReaderOpen(next);
    if (next) {
      void refreshReaderText();
    }
  };

  const handleOpenMobileSession = (hostId: string, sessionId: string) => {
    navigateMobileTerminal();
    if (hostId === selectedHostId) {
      if (sessionId !== activeSessionId) {
        void switchSession(sessionId);
      }
    } else {
      pendingJumpRef.current = { hostId, sessionId };
      setSelectedHostId(hostId);
    }
  };

  const handleCreateMobileSession = async (hostId: string, label?: string) => {
    navigateMobileTerminal();
    if (hostId === selectedHostId && controlRef.current) {
      await runControlAction('Create session', async () => {
        const res = await controlRef.current!.createSession(label);
        const list = await controlRef.current!.listSessions();
        setSessions(list.sessions ?? []);
        await switchSession(res.session_id);
      });
    } else {
      pendingJumpRef.current = { hostId, sessionId: '__create__', blockId: label };
      setSelectedHostId(hostId);
    }
  };

  const handleCreateSession = async () => {
    const ctrl = controlRef.current;
    if (!ctrl) return;
    await runControlAction('Create session', async () => {
      const label = newSessionName.trim() || undefined;
      const res = await ctrl.createSession(label);
      setNewSessionName('');
      setShowNewSessionInput(false);
      const list = await ctrl.listSessions();
      setSessions(list.sessions ?? []);
      await switchSession(res.session_id);
    });
  };

  const handleSplit = async (direction: 'horizontal' | 'vertical') => {
    const ctrl = controlRef.current;
    if (!ctrl || !activeSessionId || !focusedBlockId) return;
    await runControlAction('Split pane', async () => {
      await ctrl.newSplit(activeSessionId, focusedBlockId, direction, 'after');
      await refreshView(activeSessionId);
    });
  };

  const handleNewLayer = async () => {
    const ctrl = controlRef.current;
    if (!ctrl || !activeSessionId) return;
    await runControlAction('New floating layer', async () => {
      await ctrl.newLayer(activeSessionId);
      await refreshView(activeSessionId);
    });
  };

  const handleNewWindow = async () => {
    const ctrl = controlRef.current;
    if (!ctrl || !activeSessionId) return;
    await runControlAction('New window', async () => {
      await ctrl.newWindow(activeSessionId);
      await refreshView(activeSessionId);
    });
  };

  const handleZoom = async (targetBlockId?: string) => {
    const ctrl = controlRef.current;
    const bid = targetBlockId ?? focusedBlockId;
    if (!ctrl || !activeSessionId || !bid) return;
    await runControlAction('Zoom pane', async () => {
      await ctrl.zoomBlock(activeSessionId, bid);
      await refreshView(activeSessionId);
    });
  };

  const handleStashBlock = async (blockId: string, layerKind: 'tiled' | 'floating', layerId: string) => {
    const ctrl = controlRef.current;
    if (!ctrl || !activeSessionId) return;
    try {
      if (layerKind === 'floating') {
        await ctrl.setLayerState(activeSessionId, layerId, 'minimized', false);
      } else {
        const res = await ctrl.floatBlock(activeSessionId, blockId);
        if (res.layer_id) {
          await ctrl.setLayerState(activeSessionId, res.layer_id, 'minimized', false);
        }
      }
      await refreshView(activeSessionId);
    } catch (err) {
      setErrorBanner(`Stash failed: ${(err as Error).message}`);
    }
  };

  const handleDockBlock = async (blockId: string, anchorBlockId: string) => {
    const ctrl = controlRef.current;
    if (!ctrl || !activeSessionId) return;
    await runControlAction('Dock pane', async () => {
      await ctrl.moveBlock(activeSessionId, blockId, anchorBlockId, 'horizontal', 'after');
      await refreshView(activeSessionId);
    });
  };

  const handleUndoClose = async () => {
    const ctrl = controlRef.current;
    if (!ctrl) return;
    try {
      const res = await ctrl.undoClose();
      const list = await ctrl.listSessions();
      setSessions(list.sessions ?? []);
      const targetSid = res.session_id || activeSessionId;
      if (targetSid) {
        await refreshView(targetSid);
      }
    } catch (err) {
      setErrorBanner(`Undo close: ${(err as Error).message}`);
    }
  };

  const handleResizeFit = (blockId: string, cols: number, rows: number) => {
    paneSizesRef.current[blockId] = { cols, rows };
    const ctrl = controlRef.current;
    const coord = coordRef.current;
    if (!ctrl || !coord || !activeSessionId) return;
    if (ownershipMode === 'owner') {
      void coord
        .syncViewport(activeSessionId, [blockId], viewportWidth, viewOnlyLocked, cols, rows, undefined, undefined, paneSizesRef.current)
        .catch(() => {});
    }
  };

  const handleJump = (hostId: string, sessionId: string, blockId: string) => {
    setInboxOpen(false);
    if (isMobile) navigateMobileTerminal();
    if (hostId === selectedHostId) {
      void switchSession(sessionId, blockId);
    } else {
      pendingJumpRef.current = { hostId, sessionId, blockId };
      setSelectedHostId(hostId);
    }
  };

  const handleNextPane = () => {
    const ctrl = controlRef.current;
    if (!ctrl || !activeSessionId || activeBlockIds.length < 2 || !focusedBlockId) return;
    const idx = activeBlockIds.indexOf(focusedBlockId);
    const next = activeBlockIds[(idx + 1) % activeBlockIds.length];
    void runControlAction('Focus pane', async () => {
      await ctrl.focusBlock(activeSessionId, next);
      await refreshView(activeSessionId);
    });
  };

  const commitWindowRename = (windowId: string, prevLabel: string) => {
    setEditingWindowId(null);
    const trimmed = draftWindowLabel.trim();
    if (trimmed && trimmed !== prevLabel && controlRef.current && activeSessionId) {
      const ctrl = controlRef.current;
      const sid = activeSessionId;
      void runControlAction('Rename window', async () => {
        await ctrl.setWindowLabel(sid, windowId, trimmed);
        await refreshView(sid);
      });
    }
  };

  if (isMobile && mobileScreen === 'home') {
    return (
      <div className="app-shell is-mobile mobile-screen-home">
        {errorBanner && <div className="error-banner">{errorBanner}</div>}
        <MobileHomeScreen
          hosts={fleet.hosts}
          selectedHostId={selectedHostId}
          activeSessionId={activeSessionId}
          liveSessions={sessions}
          attention={mergedAttention}
          unreadAttentionCount={unreadAttentionCount}
          onOpenSession={handleOpenMobileSession}
          onCreateSession={handleCreateMobileSession}
          onOpenInbox={() => toggleDrawer('inbox')}
          onOpenDiagnostics={() => toggleDrawer('diagnostics')}
          onJumpAttention={handleJump}
        />
        <AgentInboxDrawer
          open={inboxOpen}
          items={mergedAttention}
          onClose={() => setInboxOpen(false)}
          onJump={handleJump}
        />
        <DiagnosticsDrawer
          open={diagnosticsOpen}
          hostId={selectedHostId}
          sessionId={activeSessionId}
          clientId={controlClient?.clientId ?? null}
          lastSeq={controlClient?.lastSeq ?? 0}
          apiRevision={activeHost?.api_revision}
          ownershipMode={ownershipMode}
          wasmReady={Boolean(wasm)}
          events={diagEvents}
          onClear={() => setDiagEvents([])}
          onClose={() => setDiagnosticsOpen(false)}
        />
      </div>
    );
  }

  if (isMobile) {
    const focusedIndex = focusedBlockId ? Math.max(0, activeBlockIds.indexOf(focusedBlockId)) : 0;
    return (
      <div className="app-shell is-mobile mobile-screen-terminal">
        <header className="mobile-term-topbar" data-testid="mobile-terminal-header">
          <button
            type="button"
            className="mobile-back-btn"
            data-testid="mobile-back-btn"
            aria-label="Back to sessions"
            onClick={navigateMobileHome}
          >
            <ChevronLeft size={19} />
          </button>

          <button
            type="button"
            className="mobile-title-pill"
            onClick={() => setMobileSheetOpen(true)}
            title="Session & pane controls"
          >
            <span className={`dot dot-${activeHost?.status || controlStatus}`} />
            <span className="mobile-title-text">
              {selectedHostId || 'host'} · {activeSessionLabel}
            </span>
            {activeBlockIds.length > 1 && (
              <span className="mobile-pane-count">
                {focusedIndex + 1}/{activeBlockIds.length}
              </span>
            )}
          </button>

          <div className="mobile-term-actions">
            <button
              type="button"
              data-testid="ownership-toggle"
              className={`mobile-icon-pill ${viewOnlyLocked ? 'locked' : 'autofit'}`}
              onClick={() => setViewOnlyLocked((v) => !v)}
              aria-pressed={viewOnlyLocked}
              title={viewOnlyLocked ? 'View-Only Locked (tap for Auto-Fit)' : 'Auto-Fit Owner (tap to lock View-Only)'}
            >
              {viewOnlyLocked ? <Lock size={13} /> : <Eye size={13} />}
              <span>{viewOnlyLocked ? 'View-Only' : 'Auto-Fit'}</span>
            </button>

            <button
              type="button"
              className={`icon-btn ${mobileReaderOpen ? 'btn-active' : ''}`}
              data-testid="mobile-reader-toggle"
              aria-label="Toggle long-text reader view"
              title="Reader view for scrolling long text & selecting"
              onClick={toggleMobileReader}
            >
              <BookOpen size={15} />
            </button>

            <button
              type="button"
              className="icon-btn"
              aria-label="Search terminal"
              onClick={() => {
                setMobileReaderOpen(false);
                setMobileSearchSignal((n) => n + 1);
              }}
            >
              <Search size={15} />
            </button>

            {unreadAttentionCount > 0 && (
              <button
                type="button"
                className="icon-btn"
                data-testid="inbox-toggle"
                aria-label="Inbox"
                onClick={() => toggleDrawer('inbox')}
              >
                <Bell size={15} />
                <span className="badge">{unreadAttentionCount}</span>
              </button>
            )}

            <button
              type="button"
              className="icon-btn"
              data-testid="mobile-more-btn"
              aria-label="More actions"
              onClick={() => setMobileSheetOpen(true)}
            >
              <MoreHorizontal size={17} />
            </button>
          </div>
        </header>

        {errorBanner && <div className="error-banner">{errorBanner}</div>}

        <main
          className={`stage-shell mobile-stage-shell ${
            mobileRawMode ? 'is-raw-mode' : mobileKeysOpen ? 'has-keys-open' : ''
          }`}
        >
          {mobileReaderOpen ? (
            <div ref={readerRef} className="mobile-reader-view" data-testid="mobile-reader-view">
              <div className="mobile-reader-bar">
                <span className="nav-meta">Unwrapped scrollback ({activeSessionLabel})</span>
                <button
                  type="button"
                  className="btn-xs"
                  onClick={() => void refreshReaderText()}
                  disabled={readerLoading}
                >
                  <RefreshCw size={12} className={readerLoading ? 'spin' : ''} /> Refresh
                </button>
              </div>
              <pre className="mobile-reader-pre">
                {readerText || (readerLoading ? 'Loading terminal history...' : '(empty scrollback)')}
              </pre>
            </div>
          ) : activeWindow && activeSessionId && sessionView?.session_id === activeSessionId && selectedHostId && controlClient && wasm ? (
            <SplitStage
              key={`${selectedHostId}-${activeSessionId}`}
              hostId={selectedHostId}
              sessionId={activeSessionId}
              windowView={activeWindow}
              ownershipMode={ownershipMode}
              control={controlClient}
              wasm={wasm}
              fontSize={fontSize}
              paneMetaMap={paneMetaByBlock}
              compactMobile={true}
              viewportHeight={viewportHeight}
              mobileRawMode={mobileRawMode}
              externalSearchSignal={mobileSearchSignal}
              onFocusBlock={(bid) => {
                if (controlClient && activeSessionId) {
                  void runControlAction('Focus pane', async () => {
                    await controlClient.focusBlock(activeSessionId, bid);
                    await refreshView(activeSessionId);
                  });
                }
              }}
              onResizeFit={handleResizeFit}
              onResizeSplit={() => {}}
              onCloseBlock={(bid) => {
                if (controlClient && activeSessionId) {
                  void runControlAction('Close pane', async () => {
                    await controlClient.closeBlock(activeSessionId, bid);
                    await refreshView(activeSessionId);
                  });
                }
              }}
              onError={setErrorBanner}
            />
          ) : (
            <div className="empty-stage">
              {wasm ? 'Connecting to Rex host...' : 'Initializing Ghostty snapshot WASM codec...'}
            </div>
          )}
        </main>

        {focusedBlockId && activeSessionId && controlClient && (
          <MobileKeybar
            onClientKey={(k) => void controlClient.sendClientKey(activeSessionId, focusedBlockId, k)}
            onWrite={(txt) => controlClient.terminalWrite(activeSessionId, focusedBlockId, txt)}
            onPaste={(txt) => controlClient.sendPaste(activeSessionId, focusedBlockId, txt)}
            onNextPane={handleNextPane}
            paneCount={activeBlockIds.length}
            paneIndex={focusedIndex}
            resumeChoice={focusedResumeChoice}
            rawMode={mobileRawMode}
            onRawModeChange={setMobileRawMode}
            defaultKeysExpanded={false}
            onKeysExpandedChange={setMobileKeysOpen}
          />
        )}

        <MobileActionSheet
          open={mobileSheetOpen}
          windows={sessionView?.windows ?? []}
          activeWindow={activeWindow}
          stashedLayers={stashedLayers}
          focusedBlockId={focusedBlockId}
          fontSize={fontSize}
          onClose={() => setMobileSheetOpen(false)}
          onSelectWindow={(wid) => {
            if (controlRef.current && activeSessionId) {
              void controlRef.current.focusWindow(activeSessionId, wid).then(() => refreshView(activeSessionId));
            }
          }}
          onNewWindow={() => void handleNewWindow()}
          onCloseWindow={(wid) => {
            if (controlRef.current && activeSessionId) {
              void controlRef.current.closeWindow(activeSessionId, wid).then(() => refreshView(activeSessionId));
            }
          }}
          onFocusBlock={(bid) => {
            if (controlRef.current && activeSessionId) {
              void controlRef.current.focusBlock(activeSessionId, bid).then(() => refreshView(activeSessionId));
            }
          }}
          onSplit={() => void handleSplit('vertical')}
          onStashActiveBlock={() => {
            if (!activeWindow || !focusedBlockId) return;
            const ownerLayer = (activeWindow.layers ?? []).find((l) =>
              l.blocks?.some((b) => b.block_id === focusedBlockId),
            );
            if (ownerLayer) {
              void handleStashBlock(focusedBlockId, ownerLayer.kind, ownerLayer.layer_id);
            }
          }}
          onRestoreLayer={(lid) => {
            if (controlRef.current && activeSessionId) {
              void controlRef.current
                .setLayerState(activeSessionId, lid, 'normal', true)
                .then(() => refreshView(activeSessionId));
            }
          }}
          onZoomBlock={() => void handleZoom()}
          onUndoClose={() => void handleUndoClose()}
          onFontChange={(delta) => setFontSize((s) => clampFontSize(s + delta))}
          onOpenFiles={() => toggleDrawer('files')}
          onOpenInbox={() => toggleDrawer('inbox')}
          onOpenSearch={() => setMobileSearchSignal((n) => n + 1)}
          onOpenDiagnostics={() => toggleDrawer('diagnostics')}
        />

        <AgentInboxDrawer
          open={inboxOpen}
          items={mergedAttention}
          onClose={() => setInboxOpen(false)}
          onJump={handleJump}
        />
        <FileExplorerDrawer
          open={filesOpen}
          hostId={selectedHostId}
          sessionId={activeSessionId}
          blockId={focusedBlockId}
          control={controlClient}
          onClose={() => setFilesOpen(false)}
        />
        <DiagnosticsDrawer
          open={diagnosticsOpen}
          hostId={selectedHostId}
          sessionId={activeSessionId}
          clientId={controlClient?.clientId ?? null}
          lastSeq={controlClient?.lastSeq ?? 0}
          apiRevision={activeHost?.api_revision}
          ownershipMode={ownershipMode}
          wasmReady={Boolean(wasm)}
          events={diagEvents}
          onClear={() => setDiagEvents([])}
          onClose={() => setDiagnosticsOpen(false)}
        />
      </div>
    );
  }

  return (
    <div className="app-shell is-desktop">
      <header className="topbar">
        <div className="topbar-left">
          <button
            type="button"
            className="icon-btn"
            aria-label="Toggle hosts sidebar"
            onClick={() => setSidebarOpen((v) => !v)}
          >
            <Menu size={17} />
          </button>
          <div className="brand">
            <TerminalIcon size={16} />
            <span>REX</span>
            <span className="brand-tag">WEBUI</span>
          </div>
          <span className={`host-pill status-${activeHost?.status || 'connecting'}`} data-testid="active-host-badge">
            {selectedHostId || 'no-host'} · {controlStatus}
          </span>
          {sessions.length > 0 && (
            <select
              className="topbar-session-select"
              data-testid="topbar-session-select"
              aria-label="Switch session"
              value={activeSessionId || ''}
              onChange={(e) => {
                if (e.target.value) void switchSession(e.target.value);
              }}
            >
              {sessions.map((s) => (
                <option key={s.session_id} value={s.session_id}>
                  {s.label || s.session_id.slice(0, 12)}
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="topbar-actions">
          <button type="button" className="btn-sm" onClick={() => void handleNewWindow()} title="New tab window">
            <Plus size={13} /> Win
          </button>
          <button type="button" className="btn-sm" onClick={() => void handleSplit('horizontal')} title="Split horizontal">
            <Columns2 size={13} /> Split H
          </button>
          <button type="button" className="btn-sm" onClick={() => void handleSplit('vertical')} title="Split vertical">
            <Rows2 size={13} /> Split V
          </button>
          <button type="button" className="btn-sm" onClick={() => void handleNewLayer()} title="Floating layer">
            <Layers size={13} /> Float
          </button>
          <button type="button" className="btn-sm" onClick={() => void handleZoom()} title="Toggle pane zoom">
            <Maximize2 size={13} />
          </button>
          <button type="button" className="btn-sm" onClick={() => void handleUndoClose()} title="Undo last close">
            <RotateCcw size={13} />
          </button>
          <div className="font-ctrl" title="Terminal font size (Ctrl/Cmd +/-)">
            <button
              type="button"
              className="btn-xs"
              aria-label="Decrease font size"
              onClick={() => setFontSize((s) => clampFontSize(s - 1))}
            >
              <Minus size={11} />
            </button>
            <span className="font-size-readout">{fontSize}px</span>
            <button
              type="button"
              className="btn-xs"
              aria-label="Increase font size"
              onClick={() => setFontSize((s) => clampFontSize(s + 1))}
            >
              <Plus size={11} />
            </button>
          </div>

          <button
            type="button"
            data-testid="ownership-toggle"
            className={`btn-sm ownership-btn ${ownershipMode}`}
            onClick={() => setViewOnlyLocked((v) => !v)}
            title="Auto-Fit owns terminal dimensions. Click to lock View-Only Observer mode."
          >
            <Monitor size={13} />
            <span>{ownershipMode === 'observer' ? 'View-Only' : 'Owner'}</span>
          </button>

          <button
            type="button"
            className={`btn-sm ${desktopComposerOpen ? 'btn-active' : ''}`}
            data-testid="desktop-composer-toggle"
            title="Toggle floating multi-line & voice composer"
            onClick={() => setDesktopComposerOpen((v) => !v)}
          >
            <MessageSquarePlus size={13} />
            <span>Prompt</span>
          </button>

          <button
            type="button"
            className={`btn-sm ${inboxOpen ? 'btn-active' : ''}`}
            data-testid="inbox-toggle"
            onClick={() => toggleDrawer('inbox')}
          >
            <Bell size={13} />
            <span>Inbox</span>
            {unreadAttentionCount > 0 && <span className="badge">{unreadAttentionCount}</span>}
          </button>

          <button
            type="button"
            className={`btn-sm ${filesOpen ? 'btn-active' : ''}`}
            data-testid="files-toggle"
            onClick={() => toggleDrawer('files')}
          >
            <FolderOpen size={13} />
            <span>Files</span>
          </button>

          <button
            type="button"
            className={`btn-sm ${diagnosticsOpen ? 'btn-active' : ''}`}
            data-testid="diagnostics-toggle"
            title="Toggle protocol & connection diagnostics (default off)"
            onClick={() => toggleDrawer('diagnostics')}
          >
            <Activity size={13} />
            <span>Diag</span>
          </button>
        </div>
      </header>

      <div className="workspace">
        {sidebarOpen && (
          <aside className="sidebar" data-testid="fleet-sidebar">
            <div className="sidebar-section">
              <div className="section-title">Hosts</div>
              {fleet.hosts.map((h) => (
                <button
                  key={h.id}
                  type="button"
                  data-testid={`host-item-${h.id}`}
                  className={`nav-item ${selectedHostId === h.id ? 'active' : ''}`}
                  onClick={() => setSelectedHostId(h.id)}
                >
                  <span className={`dot dot-${h.status}`} />
                  <Server size={14} />
                  <span className="nav-label">{h.label || h.id}</span>
                  <span className="nav-meta">{h.session_count}</span>
                </button>
              ))}
            </div>

            <div className="sidebar-section">
              <div className="section-header">
                <span className="section-title">Sessions ({selectedHostId || '-'})</span>
                <button
                  type="button"
                  className="btn-xs"
                  data-testid="new-session-btn"
                  onClick={() => setShowNewSessionInput((v) => !v)}
                >
                  + Session
                </button>
              </div>
              {showNewSessionInput && (
                <form
                  className="inline-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleCreateSession();
                  }}
                >
                  <input
                    type="text"
                    placeholder="session label"
                    aria-label="New session label"
                    value={newSessionName}
                    onChange={(e) => setNewSessionName(e.target.value)}
                    className="path-input"
                  />
                  <button type="submit" className="btn-xs btn-primary">
                    Create
                  </button>
                </form>
              )}
              {sessions.map((s) => (
                <button
                  key={s.session_id}
                  type="button"
                  data-testid={`session-item-${s.label || s.session_id}`}
                  className={`nav-item ${activeSessionId === s.session_id ? 'active' : ''}`}
                  onClick={() => void switchSession(s.session_id)}
                >
                  <span className="nav-label">{s.label || s.session_id.slice(0, 14)}</span>
                </button>
              ))}
            </div>
          </aside>
        )}

        <main className="stage-shell">
          {errorBanner && <div className="error-banner">{errorBanner}</div>}

          {sessionView?.windows && sessionView.windows.length > 0 && (
            <div className="window-tabs">
              <div className="window-tabs-left">
                {sessionView.windows.map((w, idx) => {
                  const winLabel = w.label || `Window ${idx + 1}`;
                  const isActive = w.window_id === activeWindow?.window_id;
                  return (
                    <div key={w.window_id} className={`win-tab-wrap ${isActive ? 'active' : ''}`}>
                      {editingWindowId === w.window_id ? (
                        <input
                          type="text"
                          className="inline-rename-input"
                          value={draftWindowLabel}
                          autoFocus
                          onChange={(e) => setDraftWindowLabel(e.target.value)}
                          onBlur={() => commitWindowRename(w.window_id, winLabel)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') commitWindowRename(w.window_id, winLabel);
                            if (e.key === 'Escape') setEditingWindowId(null);
                          }}
                        />
                      ) : (
                        <button
                          type="button"
                          className={`win-tab ${isActive ? 'active' : ''}`}
                          onClick={() => {
                            if (controlRef.current && activeSessionId) {
                              void controlRef.current.focusWindow(activeSessionId, w.window_id).then(() =>
                                refreshView(activeSessionId),
                              );
                            }
                          }}
                          onDoubleClick={() => {
                            setDraftWindowLabel(winLabel);
                            setEditingWindowId(w.window_id);
                          }}
                          title="Double-click to rename window"
                        >
                          {winLabel}
                        </button>
                      )}
                      {sessionView.windows && sessionView.windows.length > 1 && (
                        <button
                          type="button"
                          className="win-tab-close"
                          title="Close window"
                          aria-label={`Close ${winLabel}`}
                          onClick={() => {
                            if (controlRef.current && activeSessionId) {
                              void controlRef.current
                                .closeWindow(activeSessionId, w.window_id)
                                .then(() => refreshView(activeSessionId));
                            }
                          }}
                        >
                          ×
                        </button>
                      )}
                    </div>
                  );
                })}
                <button
                  type="button"
                  className="btn-xs win-add-btn"
                  title="New window"
                  aria-label="Add window"
                  onClick={() => void handleNewWindow()}
                >
                  <Plus size={12} />
                </button>
              </div>

              {stashedLayers.length > 0 && (
                <div className="stashed-tray" data-testid="stashed-panes-tray">
                  <span className="stashed-label">Stashed:</span>
                  {stashedLayers.map((layer) => {
                    const firstBlk = layer.blocks?.[0];
                    const title = firstBlk?.label || layer.layer_id.slice(0, 10);
                    return (
                      <button
                        key={layer.layer_id}
                        type="button"
                        className="stashed-pill"
                        title={`Restore pane ${title}`}
                        onClick={() => {
                          if (controlRef.current && activeSessionId) {
                            void controlRef.current
                              .setLayerState(activeSessionId, layer.layer_id, 'normal', true)
                              .then(() => refreshView(activeSessionId));
                          }
                        }}
                      >
                        <span>{title}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {activeWindow && activeSessionId && sessionView?.session_id === activeSessionId && selectedHostId && controlClient && wasm ? (
            <SplitStage
              key={`${selectedHostId}-${activeSessionId}`}
              hostId={selectedHostId}
              sessionId={activeSessionId}
              windowView={activeWindow}
              ownershipMode={ownershipMode}
              control={controlClient}
              wasm={wasm}
              fontSize={fontSize}
              paneMetaMap={paneMetaByBlock}
              onFocusBlock={(bid) => {
                if (controlClient && activeSessionId) {
                  void runControlAction('Focus pane', async () => {
                    await controlClient.focusBlock(activeSessionId, bid);
                    await refreshView(activeSessionId);
                  });
                }
              }}
              onResizeFit={handleResizeFit}
              onResizeSplit={(dir, beforeId, afterId, ratio) => {
                if (controlClient && activeSessionId) {
                  void runControlAction('Resize split', () =>
                    controlClient.resizePane(activeSessionId, dir, beforeId, afterId, ratio),
                  );
                }
              }}
              onCloseBlock={(bid) => {
                if (controlClient && activeSessionId) {
                  void runControlAction('Close pane', async () => {
                    await controlClient.closeBlock(activeSessionId, bid);
                    await refreshView(activeSessionId);
                  });
                }
              }}
              onStashBlock={(bid, kind, lid) => void handleStashBlock(bid, kind, lid)}
              onDockBlock={(bid, anchorId) => void handleDockBlock(bid, anchorId)}
              onZoomBlock={(bid) => void handleZoom(bid)}
              onRenameBlock={(bid, nextLabel) => {
                if (controlClient && activeSessionId) {
                  void runControlAction('Rename pane', async () => {
                    await controlClient.setBlockLabel(activeSessionId, bid, nextLabel);
                    await refreshView(activeSessionId);
                  });
                }
              }}
              onError={setErrorBanner}
            />
          ) : (
            <div className="empty-stage">
              {wasm ? 'Connecting to Rex host...' : 'Initializing Ghostty snapshot WASM codec...'}
            </div>
          )}

          {desktopComposerOpen && activeSessionId && focusedBlockId && controlClient && (
            <div className="desktop-floating-dock">
              <MobileKeybar
                onClientKey={(k) => void controlClient.sendClientKey(activeSessionId, focusedBlockId, k)}
                onWrite={(txt) => controlClient.terminalWrite(activeSessionId, focusedBlockId, txt)}
                onPaste={(txt) => controlClient.sendPaste(activeSessionId, focusedBlockId, txt)}
                onNextPane={handleNextPane}
                paneCount={activeBlockIds.length}
                paneIndex={Math.max(0, activeBlockIds.indexOf(focusedBlockId))}
                resumeChoice={focusedResumeChoice}
                defaultKeysExpanded={false}
                desktopMode={true}
                onClose={() => setDesktopComposerOpen(false)}
              />
            </div>
          )}
        </main>

        <AgentInboxDrawer
          open={inboxOpen}
          items={mergedAttention}
          onClose={() => setInboxOpen(false)}
          onJump={handleJump}
        />
        <FileExplorerDrawer
          open={filesOpen}
          hostId={selectedHostId}
          sessionId={activeSessionId}
          blockId={focusedBlockId}
          control={controlClient}
          onClose={() => setFilesOpen(false)}
        />
        <DiagnosticsDrawer
          open={diagnosticsOpen}
          hostId={selectedHostId}
          sessionId={activeSessionId}
          clientId={controlClient?.clientId ?? null}
          lastSeq={controlClient?.lastSeq ?? 0}
          apiRevision={activeHost?.api_revision}
          ownershipMode={ownershipMode}
          wasmReady={Boolean(wasm)}
          events={diagEvents}
          onClear={() => setDiagEvents([])}
          onClose={() => setDiagnosticsOpen(false)}
        />
      </div>
    </div>
  );
}
