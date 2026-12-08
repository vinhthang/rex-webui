import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RexControlClient } from '../protocol/controlClient';
import { computeOwnershipAction, OwnershipCoordinator, type OwnershipMode } from '../protocol/ownership';
import { selectTrustedResumeCommand } from '../protocol/paneMetadata';
import type { RouteTarget } from '../protocol/urlRoute';
import type {
  AttentionItem,
  DiagnosticEvent,
  PaneMetadata,
  SessionSummary,
  SessionView,
  WindowView,
  LayerView,
} from '../protocol/types';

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

function controlUrl(hostId: string): string {
  const scheme = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${scheme}//${window.location.host}/api/hosts/${encodeURIComponent(hostId)}/control`;
}

export interface UseControlSessionOptions {
  selectedHostId: string | null;
  setSelectedHostId: (hostId: string) => void;
  fleetAttention: AttentionItem[];
  viewportWidth: number;
  isMobile: boolean;
  mobileScreen: 'home' | 'terminal';
  navigateMobileTerminal: () => void;
  navigateMobileHome: () => void;
  preferredRoute?: RouteTarget;
  onPreferredRouteApplied: () => void;
}

export interface UseControlSessionResult {
  sessions: SessionSummary[];
  sessionsReady: boolean;
  destroyedSessions: ReadonlyMap<string, ReadonlySet<string>>;
  activeSessionId: string | null;
  sessionView: SessionView | null;
  controlClient: RexControlClient | null;
  controlStatus: 'connecting' | 'open' | 'reconnecting' | 'closed';
  errorBanner: string | null;
  setErrorBanner: (msg: string | null) => void;
  viewOnlyLocked: boolean;
  setViewOnlyLocked: React.Dispatch<React.SetStateAction<boolean>>;
  ownershipMode: OwnershipMode;
  paneMetaByBlock: Record<string, PaneMetadata>;
  diagEvents: DiagnosticEvent[];
  clearDiagEvents: () => void;
  activeWindow: WindowView | undefined;
  activeBlockIds: string[];
  focusedBlockId: string | null;
  stashedLayers: LayerView[];
  mergedAttention: AttentionItem[];
  unreadAttentionCount: number;
  activeSessionLabel: string;
  focusedResumeChoice: ReturnType<typeof selectTrustedResumeCommand>;
  switchSession: (sid: string, targetBlockId?: string) => Promise<void>;
  refreshView: (sid: string) => Promise<void>;
  openHostSession: (hostId: string, sessionId: string) => void;
  createHostSession: (hostId: string, label?: string) => Promise<void>;
  createSessionOnCurrentHost: (label?: string) => Promise<boolean>;
  handleDestroySession: (targetSessionId?: string, targetHostId?: string) => Promise<void>;
  jumpToAttention: (hostId: string, sessionId: string, blockId: string) => void;
  handleSplit: (direction: 'horizontal' | 'vertical') => Promise<void>;
  handleNewLayer: () => Promise<void>;
  handleNewWindow: () => Promise<void>;
  handleFocusWindow: (windowId: string) => Promise<void>;
  handleCloseWindow: (windowId: string) => Promise<void>;
  handleRenameWindow: (windowId: string, prevLabel: string, nextLabel: string) => Promise<void>;
  handleFocusBlock: (blockId: string) => Promise<void>;
  handleCloseBlock: (blockId: string) => Promise<void>;
  handleRenameBlock: (blockId: string, nextLabel: string) => Promise<void>;
  handleResizeSplit: (
    direction: 'horizontal' | 'vertical',
    beforeId: string,
    afterId: string,
    ratio: number,
  ) => Promise<void>;
  handleNextPane: () => void;
  handleZoom: (targetBlockId?: string) => Promise<void>;
  handleStashBlock: (blockId: string, layerKind: 'tiled' | 'floating', layerId: string) => Promise<void>;
  handleDockBlock: (blockId: string, anchorBlockId: string) => Promise<void>;
  handleRestoreLayer: (layerId: string) => Promise<void>;
  handleUndoClose: () => Promise<void>;
  handleResizeFit: (blockId: string, cols: number, rows: number) => void;
  fetchFormattedText: (sessionId: string, blockId: string) => Promise<string | null>;
}

/**
 * Owns RexControlClient lifecycle, reconnect resync, OwnershipCoordinator,
 * block/session event state, and layout/session RPC actions for the active host.
 */
export function useControlSession({
  selectedHostId,
  setSelectedHostId,
  fleetAttention,
  viewportWidth,
  isMobile,
  mobileScreen,
  navigateMobileTerminal,
  navigateMobileHome,
  preferredRoute,
  onPreferredRouteApplied,
}: UseControlSessionOptions): UseControlSessionResult {
  const [localAttention, setLocalAttention] = useState<Record<string, AttentionItem>>({});
  const [paneMetaByBlock, setPaneMetaByBlock] = useState<Record<string, PaneMetadata>>({});
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [sessionsHostId, setSessionsHostId] = useState<string | null>(null);
  const [destroyedSessions, setDestroyedSessions] = useState<ReadonlyMap<string, ReadonlySet<string>>>(new Map());
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [sessionView, setSessionView] = useState<SessionView | null>(null);
  const [controlClient, setControlClient] = useState<RexControlClient | null>(null);
  const [controlStatus, setControlStatus] = useState<'connecting' | 'open' | 'reconnecting' | 'closed'>('closed');
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [viewOnlyLocked, setViewOnlyLocked] = useState(false);
  const [diagEvents, setDiagEvents] = useState<DiagnosticEvent[]>([]);
  const [reconnectEpoch, setReconnectEpoch] = useState(0);

  const controlRef = useRef<RexControlClient | null>(null);
  const activeSessionIdRef = useRef<string | null>(null);
  const coordRef = useRef<OwnershipCoordinator | null>(null);
  const paneSizesRef = useRef<Record<string, { cols: number; rows: number }>>({});
  const pendingJumpRef = useRef<{ hostId: string; sessionId: string; blockId?: string } | null>(null);
  const attachmentRequestRef = useRef(0);
  const destroyedSessionsRef = useRef(destroyedSessions);
  const pendingDestructionRef = useRef(new Map<string, { reconcile?: Promise<void> }>());
  const mobileRef = useRef(isMobile);
  const preferredRouteRef = useRef(preferredRoute);
  const applyingRouteRef = useRef<RouteTarget | undefined>(undefined);
  mobileRef.current = isMobile;
  preferredRouteRef.current = preferredRoute;

  const sessionsReady = sessionsHostId !== null && sessionsHostId === selectedHostId;
  const visibleSessions = useMemo(() => {
    const destroyed = selectedHostId ? destroyedSessions.get(selectedHostId) : undefined;
    return destroyed ? sessions.filter((session) => !destroyed.has(session.session_id)) : sessions;
  }, [sessions, selectedHostId, destroyedSessions]);

  const updateActiveSessionId = useCallback((sid: string | null) => {
    activeSessionIdRef.current = sid;
    setActiveSessionId(sid);
  }, []);

  const ownershipMode = computeOwnershipAction(viewportWidth, viewOnlyLocked);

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
    const activeAtStart = activeSessionIdRef.current;
    try {
      const view = await ctrl.getView(sid);
      if (controlRef.current !== ctrl || activeSessionIdRef.current !== activeAtStart) return;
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
      if (controlRef.current === ctrl && activeSessionIdRef.current === activeAtStart) {
        setErrorBanner(`Refresh view: ${(err as Error).message}`);
      }
    }
  }, []);

  const attachAndFocusSession = useCallback(
    async (sid: string, targetBlockId?: string) => {
      const ctrl = controlRef.current;
      if (!ctrl) return;
      const request = ++attachmentRequestRef.current;
      const isCurrent = () => controlRef.current === ctrl && attachmentRequestRef.current === request &&
        !(selectedHostId && destroyedSessionsRef.current.get(selectedHostId)?.has(sid));
      setErrorBanner(null);
      const view = await ctrl.attachSession(sid);
      if (!isCurrent()) return;
      updateActiveSessionId(sid);
      setSessionView(view);
      if (targetBlockId) {
        await ctrl.focusBlock(sid, targetBlockId);
        const updated = await ctrl.getView(sid);
        if (isCurrent()) setSessionView(updated);
      }
      const curWin = view.windows?.find((w) => w.window_id === view.active_window_id) ?? view.windows?.[0];
      const firstBlock = targetBlockId ?? curWin?.focused_block_id ?? collectBlockIds(curWin)[0] ?? undefined;
      if (firstBlock && selectedHostId) {
        try {
          const ps = await ctrl.programStatus(sid, firstBlock);
          if (isCurrent() && ps.records?.length) {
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
    },
    [selectedHostId, updateActiveSessionId],
  );

  const switchSession = useCallback(
    async (sid: string, targetBlockId?: string) => {
      await runControlAction('Switch session', () => attachAndFocusSession(sid, targetBlockId));
    },
    [attachAndFocusSession, runControlAction],
  );

  const setSessionDestroyed = useCallback((hostId: string, sid: string, destroyed: boolean) => {
    const previous = destroyedSessionsRef.current;
    const previousHostSessions = previous.get(hostId);
    if (Boolean(previousHostSessions?.has(sid)) === destroyed) return;
    const hostSessions = new Set(previousHostSessions);
    if (destroyed) hostSessions.add(sid);
    else hostSessions.delete(sid);

    const next = new Map(previous);
    if (hostSessions.size > 0) next.set(hostId, hostSessions);
    else next.delete(hostId);
    destroyedSessionsRef.current = next;
    setDestroyedSessions(next);
    if (destroyed) {
      setLocalAttention((items) => Object.fromEntries(
        Object.entries(items).filter(([, item]) => item.host_id !== hostId || item.session_id !== sid),
      ));
    }
  }, []);

  const reconcileDestroyedSession = useCallback(async (ctrl: RexControlClient, hostId: string, sid: string) => {
    setSessionDestroyed(hostId, sid, true);
    if (controlRef.current !== ctrl) return;
    const wasActive = sid === activeSessionIdRef.current;
    const attachmentRequest = attachmentRequestRef.current;
    if (wasActive) {
      coordRef.current?.reset();
      paneSizesRef.current = {};
      setPaneMetaByBlock({});
      updateActiveSessionId(null);
      setSessionView(null);
    }
    const result = await ctrl.listSessions();
    if (controlRef.current !== ctrl) return;
    const destroyed = destroyedSessionsRef.current.get(hostId);
    const nextList = (result.sessions ?? []).filter((session) => !destroyed?.has(session.session_id));
    setSessions(nextList);
    if (wasActive && activeSessionIdRef.current === null && attachmentRequestRef.current === attachmentRequest) {
      if (nextList.length > 0) {
        await attachAndFocusSession(nextList[0].session_id);
      } else if (mobileRef.current) {
        navigateMobileHome();
      }
    }
  }, [attachAndFocusSession, navigateMobileHome, setSessionDestroyed, updateActiveSessionId]);

  const handleDestroySession = useCallback(async (targetSessionId?: string, targetHostId?: string) => {
    const sid = targetSessionId ?? activeSessionIdRef.current;
    const hostId = targetHostId ?? selectedHostId;
    if (!hostId || !sid) return;
    const key = `${hostId}/${sid}`;
    if (pendingDestructionRef.current.has(key) || destroyedSessionsRef.current.get(hostId)?.has(sid)) return;
    const pending: { reconcile?: Promise<void> } = {};
    pendingDestructionRef.current.set(key, pending);
    await runControlAction('Delete session', async () => {
      try {
        if (hostId !== selectedHostId) {
          const temporary = new RexControlClient({ url: controlUrl(hostId) });
          try {
            await temporary.connect();
            await temporary.attachSession(sid);
            await temporary.destroySession(sid);
            setSessionDestroyed(hostId, sid, true);
          } finally {
            temporary.close();
          }
          return;
        }
        const ctrl = controlRef.current;
        if (!ctrl) return;
        try {
          await ctrl.destroySession(sid);
        } catch (err) {
          if (!/not attached|conflict/i.test((err as Error).message) || controlRef.current !== ctrl) throw err;
          await ctrl.attachSession(sid);
          await ctrl.destroySession(sid);
        }
        await (pending.reconcile ?? reconcileDestroyedSession(ctrl, hostId, sid));
      } finally {
        pendingDestructionRef.current.delete(key);
      }
    });
  }, [reconcileDestroyedSession, setSessionDestroyed, runControlAction, selectedHostId]);

  // Connect WebSocket control channel whenever selectedHostId changes
  useEffect(() => {
    if (!selectedHostId) return;
    controlRef.current?.close();
    controlRef.current = null;
    setControlClient(null);
    coordRef.current = null;
    paneSizesRef.current = {};
    setSessions([]);
    setSessionsHostId(null);
    updateActiveSessionId(null);
    setSessionView(null);
    setPaneMetaByBlock({});
    setDiagEvents([]);
    setErrorBanner(null);

    let cancelled = false;
    const bootstrapAndAttach = async (isReconnect: boolean) => {
      if (isReconnect) {
        coordRef.current?.reset();
        setReconnectEpoch((n) => n + 1);
      }
      const boot = await ctrl.bootstrap();
      if (cancelled) return;
      const destroyed = destroyedSessionsRef.current.get(selectedHostId);
      const list = (boot.attach_all?.sessions ?? []).filter((session) => !destroyed?.has(session.session_id));
      setSessions(list);
      setSessionsHostId(selectedHostId);

      const jump = pendingJumpRef.current;
      if (jump && jump.hostId === selectedHostId) {
        pendingJumpRef.current = null;
        if (jump.sessionId === '__create__') {
          const created = await ctrl.createSession(jump.blockId || 'mobile');
          const after = await ctrl.listSessions();
          setSessions(after.sessions ?? []);
          await attachAndFocusSession(created.session_id);
        } else {
          await attachAndFocusSession(jump.sessionId, jump.blockId);
        }
        return;
      }

      if (preferredRouteRef.current?.hostId === selectedHostId) return;

      const curSid = activeSessionIdRef.current;
      if (curSid && list.some((s) => s.session_id === curSid)) {
        await attachAndFocusSession(curSid);
        return;
      }

      if (boot.selected_session?.view && !destroyed?.has(boot.selected_session.view.session_id)) {
        updateActiveSessionId(boot.selected_session.view.session_id);
        setSessionView(boot.selected_session.view);
      } else if (list.length > 0) {
        await attachAndFocusSession(list[0].session_id);
      } else {
        updateActiveSessionId(null);
        setSessionView(null);
      }
    };

    const ctrl = new RexControlClient({
      url: controlUrl(selectedHostId),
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
        void bootstrapAndAttach(true).catch((err) => {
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
          setSessionDestroyed(selectedHostId, payload.session.session_id, false);
          setSessions((prev) => {
            if (prev.some((s) => s.session_id === payload.session.session_id)) return prev;
            return [...prev, payload.session];
          });
        } else if (evType === 'session_destroyed' && payload?.session_id) {
          const destroyedSid = String(payload.session_id);
          setSessionDestroyed(selectedHostId, destroyedSid, true);
          setSessions((prev) => prev.filter((session) => session.session_id !== destroyedSid));
          const pending = pendingDestructionRef.current.get(`${selectedHostId}/${destroyedSid}`);
          if (destroyedSid === activeSessionIdRef.current || (pending && !pending.reconcile)) {
            const reconcile = runControlAction('Refresh sessions', () => reconcileDestroyedSession(ctrl, selectedHostId, destroyedSid));
            if (pending) pending.reconcile = reconcile;
          }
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
      .then(() => bootstrapAndAttach(false))
      .catch((err) => {
        if (!cancelled) {
          setErrorBanner(`Host ${selectedHostId}: ${(err as Error).message}`);
        }
      });

    return () => {
      cancelled = true;
      controlRef.current = null;
      setControlClient(null);
      ctrl.close();
    };
  }, [selectedHostId, attachAndFocusSession, reconcileDestroyedSession, setSessionDestroyed, refreshView, runControlAction, updateActiveSessionId]);

  useEffect(() => {
    if (!preferredRoute || !sessionsReady || preferredRoute.hostId !== selectedHostId ||
        applyingRouteRef.current === preferredRoute) return;
    applyingRouteRef.current = preferredRoute;
    const sid = (
      visibleSessions.find((s) => s.session_id === preferredRoute.session) ??
      visibleSessions.find((s) => s.label === preferredRoute.session) ??
      visibleSessions[0]
    )?.session_id;
    void (async () => {
      if (sid) await switchSession(sid);
      if (preferredRouteRef.current === preferredRoute) onPreferredRouteApplied();
    })();
  }, [preferredRoute, sessionsReady, selectedHostId, visibleSessions, switchSession, onPreferredRouteApplied]);

  const activeWindow: WindowView | undefined = useMemo(() => {
    if (!sessionsReady || !sessionView?.windows?.length) return undefined;
    return sessionView.windows.find((w) => w.window_id === sessionView.active_window_id) ?? sessionView.windows[0];
  }, [sessionsReady, sessionView]);

  const activeBlockIds = useMemo(() => collectBlockIds(activeWindow), [activeWindow]);
  const focusedBlockId = activeWindow?.focused_block_id ?? activeBlockIds[0] ?? null;

  const stashedLayers = useMemo(() => {
    return (activeWindow?.layers ?? []).filter((l) => l.kind === 'floating' && l.state === 'minimized');
  }, [activeWindow]);

  // Sync resize ownership cleanly across desktop & mobile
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
  }, [activeSessionId, sessionView?.session_id, activeBlockIds.join(','), viewportWidth, viewOnlyLocked, isMobile, mobileScreen, reconnectEpoch]);

  const mergedAttention = useMemo(() => {
    const map = new Map<string, AttentionItem>();
    for (const item of fleetAttention) {
      if (!destroyedSessions.get(item.host_id)?.has(item.session_id)) map.set(item.key, item);
    }
    for (const [k, item] of Object.entries(localAttention)) {
      if (!destroyedSessions.get(item.host_id)?.has(item.session_id)) map.set(k, item);
    }
    return Array.from(map.values()).sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''));
  }, [fleetAttention, localAttention, destroyedSessions]);

  const unreadAttentionCount = mergedAttention.filter(
    (i) => i.state === 'done' || i.state === 'blocked' || i.state === 'error',
  ).length;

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

  const openHostSession = useCallback(
    (hostId: string, sessionId: string) => {
      if (isMobile) navigateMobileTerminal();
      if (hostId === selectedHostId) {
        if (sessionId !== activeSessionId) {
          void switchSession(sessionId);
        }
      } else {
        pendingJumpRef.current = { hostId, sessionId };
        setSelectedHostId(hostId);
      }
    },
    [activeSessionId, isMobile, navigateMobileTerminal, selectedHostId, setSelectedHostId, switchSession],
  );

  const createHostSession = useCallback(
    async (hostId: string, label?: string) => {
      navigateMobileTerminal();
      if (hostId === selectedHostId && controlRef.current) {
        await runControlAction('Create session', async () => {
          const res = await controlRef.current!.createSession(label);
          const list = await controlRef.current!.listSessions();
          setSessions(list.sessions ?? []);
          await attachAndFocusSession(res.session_id);
        });
      } else {
        pendingJumpRef.current = { hostId, sessionId: '__create__', blockId: label };
        setSelectedHostId(hostId);
      }
    },
    [attachAndFocusSession, navigateMobileTerminal, runControlAction, selectedHostId, setSelectedHostId],
  );

  const createSessionOnCurrentHost = useCallback(
    async (label?: string): Promise<boolean> => {
      const ctrl = controlRef.current;
      if (!ctrl) return false;
      let created = false;
      await runControlAction('Create session', async () => {
        const res = await ctrl.createSession(label?.trim() || undefined);
        const list = await ctrl.listSessions();
        setSessions(list.sessions ?? []);
        await attachAndFocusSession(res.session_id);
        created = true;
      });
      return created;
    },
    [attachAndFocusSession, runControlAction],
  );

  const jumpToAttention = useCallback(
    (hostId: string, sessionId: string, blockId: string) => {
      if (isMobile) navigateMobileTerminal();
      if (hostId === selectedHostId) {
        void switchSession(sessionId, blockId);
      } else {
        pendingJumpRef.current = { hostId, sessionId, blockId };
        setSelectedHostId(hostId);
      }
    },
    [isMobile, navigateMobileTerminal, selectedHostId, setSelectedHostId, switchSession],
  );

  const handleSplit = useCallback(
    async (direction: 'horizontal' | 'vertical') => {
      const ctrl = controlRef.current;
      if (!ctrl || !activeSessionId || !focusedBlockId) return;
      await runControlAction('Split pane', async () => {
        await ctrl.newSplit(activeSessionId, focusedBlockId, direction, 'after');
        await refreshView(activeSessionId);
      });
    },
    [activeSessionId, focusedBlockId, refreshView, runControlAction],
  );

  const handleNewLayer = useCallback(async () => {
    const ctrl = controlRef.current;
    if (!ctrl || !activeSessionId) return;
    await runControlAction('New floating layer', async () => {
      await ctrl.newLayer(activeSessionId);
      await refreshView(activeSessionId);
    });
  }, [activeSessionId, refreshView, runControlAction]);

  const handleNewWindow = useCallback(async () => {
    const ctrl = controlRef.current;
    if (!ctrl || !activeSessionId) return;
    await runControlAction('New window', async () => {
      await ctrl.newWindow(activeSessionId);
      await refreshView(activeSessionId);
    });
  }, [activeSessionId, refreshView, runControlAction]);

  const handleFocusWindow = useCallback(
    async (windowId: string) => {
      const ctrl = controlRef.current;
      if (!ctrl || !activeSessionId) return;
      await runControlAction('Focus window', async () => {
        await ctrl.focusWindow(activeSessionId, windowId);
        await refreshView(activeSessionId);
      });
    },
    [activeSessionId, refreshView, runControlAction],
  );

  const handleCloseWindow = useCallback(
    async (windowId: string) => {
      const ctrl = controlRef.current;
      if (!ctrl || !activeSessionId) return;
      await runControlAction('Close window', async () => {
        await ctrl.closeWindow(activeSessionId, windowId);
        await refreshView(activeSessionId);
      });
    },
    [activeSessionId, refreshView, runControlAction],
  );

  const handleRenameWindow = useCallback(
    async (windowId: string, prevLabel: string, nextLabel: string) => {
      const trimmed = nextLabel.trim();
      const ctrl = controlRef.current;
      if (trimmed && trimmed !== prevLabel && ctrl && activeSessionId) {
        const sid = activeSessionId;
        await runControlAction('Rename window', async () => {
          await ctrl.setWindowLabel(sid, windowId, trimmed);
          await refreshView(sid);
        });
      }
    },
    [activeSessionId, refreshView, runControlAction],
  );

  const handleFocusBlock = useCallback(
    async (blockId: string) => {
      const ctrl = controlRef.current;
      if (!ctrl || !activeSessionId) return;
      await runControlAction('Focus pane', async () => {
        await ctrl.focusBlock(activeSessionId, blockId);
        await refreshView(activeSessionId);
      });
    },
    [activeSessionId, refreshView, runControlAction],
  );

  const handleCloseBlock = useCallback(
    async (blockId: string) => {
      const ctrl = controlRef.current;
      if (!ctrl || !activeSessionId) return;
      await runControlAction('Close pane', async () => {
        await ctrl.closeBlock(activeSessionId, blockId);
        await refreshView(activeSessionId);
      });
    },
    [activeSessionId, refreshView, runControlAction],
  );

  const handleRenameBlock = useCallback(
    async (blockId: string, nextLabel: string) => {
      const ctrl = controlRef.current;
      if (!ctrl || !activeSessionId) return;
      await runControlAction('Rename pane', async () => {
        await ctrl.setBlockLabel(activeSessionId, blockId, nextLabel);
        await refreshView(activeSessionId);
      });
    },
    [activeSessionId, refreshView, runControlAction],
  );

  const handleResizeSplit = useCallback(
    async (direction: 'horizontal' | 'vertical', beforeId: string, afterId: string, ratio: number) => {
      const ctrl = controlRef.current;
      if (!ctrl || !activeSessionId) return;
      await runControlAction('Resize split', () =>
        ctrl.resizePane(activeSessionId, direction, beforeId, afterId, ratio),
      );
    },
    [activeSessionId, runControlAction],
  );

  const handleZoom = useCallback(
    async (targetBlockId?: string) => {
      const ctrl = controlRef.current;
      const bid = targetBlockId ?? focusedBlockId;
      if (!ctrl || !activeSessionId || !bid) return;
      await runControlAction('Zoom pane', async () => {
        await ctrl.zoomBlock(activeSessionId, bid);
        await refreshView(activeSessionId);
      });
    },
    [activeSessionId, focusedBlockId, refreshView, runControlAction],
  );

  const handleStashBlock = useCallback(
    async (blockId: string, layerKind: 'tiled' | 'floating', layerId: string) => {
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
    },
    [activeSessionId, refreshView],
  );

  const handleDockBlock = useCallback(
    async (blockId: string, anchorBlockId: string) => {
      const ctrl = controlRef.current;
      if (!ctrl || !activeSessionId) return;
      await runControlAction('Dock pane', async () => {
        await ctrl.moveBlock(activeSessionId, blockId, anchorBlockId, 'horizontal', 'after');
        await refreshView(activeSessionId);
      });
    },
    [activeSessionId, refreshView, runControlAction],
  );

  const handleRestoreLayer = useCallback(
    async (layerId: string) => {
      const ctrl = controlRef.current;
      if (!ctrl || !activeSessionId) return;
      await runControlAction('Restore pane', async () => {
        await ctrl.setLayerState(activeSessionId, layerId, 'normal', true);
        await refreshView(activeSessionId);
      });
    },
    [activeSessionId, refreshView, runControlAction],
  );

  const handleUndoClose = useCallback(async () => {
    const ctrl = controlRef.current;
    if (!ctrl) return;
    try {
      const res = await ctrl.undoClose();
      if (res.session_id && selectedHostId) setSessionDestroyed(selectedHostId, res.session_id, false);
      const list = await ctrl.listSessions();
      setSessions(list.sessions ?? []);
      const targetSid = res.session_id || activeSessionId;
      if (targetSid) {
        await refreshView(targetSid);
      }
    } catch (err) {
      setErrorBanner(`Undo close: ${(err as Error).message}`);
    }
  }, [activeSessionId, refreshView, selectedHostId, setSessionDestroyed]);

  const handleResizeFit = useCallback(
    (blockId: string, cols: number, rows: number) => {
      paneSizesRef.current[blockId] = { cols, rows };
      const ctrl = controlRef.current;
      const coord = coordRef.current;
      if (!ctrl || !coord || !activeSessionId) return;
      if (ownershipMode === 'owner') {
        void coord
          .syncViewport(activeSessionId, [blockId], viewportWidth, viewOnlyLocked, cols, rows, undefined, undefined, paneSizesRef.current)
          .catch(() => {});
      }
    },
    [activeSessionId, ownershipMode, viewOnlyLocked, viewportWidth],
  );

  const handleNextPane = useCallback(() => {
    const ctrl = controlRef.current;
    if (!ctrl || !activeSessionId || activeBlockIds.length < 2 || !focusedBlockId) return;
    const idx = activeBlockIds.indexOf(focusedBlockId);
    const next = activeBlockIds[(idx + 1) % activeBlockIds.length];
    void runControlAction('Focus pane', async () => {
      await ctrl.focusBlock(activeSessionId, next);
      await refreshView(activeSessionId);
    });
  }, [activeBlockIds, activeSessionId, focusedBlockId, refreshView, runControlAction]);

  const fetchFormattedText = useCallback(async (sessionId: string, blockId: string): Promise<string | null> => {
    const ctrl = controlRef.current;
    if (!ctrl) return null;
    try {
      return await ctrl.terminalFormatText(sessionId, blockId);
    } catch (err) {
      setErrorBanner(`Reader refresh failed: ${(err as Error).message}`);
      return null;
    }
  }, []);

  const clearDiagEvents = useCallback(() => setDiagEvents([]), []);

  return {
    sessions: sessionsReady ? visibleSessions : [],
    sessionsReady,
    destroyedSessions,
    activeSessionId: sessionsReady ? activeSessionId : null,
    sessionView: sessionsReady ? sessionView : null,
    controlClient,
    controlStatus,
    errorBanner,
    setErrorBanner,
    viewOnlyLocked,
    setViewOnlyLocked,
    ownershipMode,
    paneMetaByBlock,
    diagEvents,
    clearDiagEvents,
    activeWindow,
    activeBlockIds,
    focusedBlockId,
    stashedLayers,
    mergedAttention,
    unreadAttentionCount,
    activeSessionLabel,
    focusedResumeChoice,
    switchSession,
    refreshView,
    openHostSession,
    createHostSession,
    createSessionOnCurrentHost,
    handleDestroySession,
    jumpToAttention,
    handleSplit,
    handleNewLayer,
    handleNewWindow,
    handleFocusWindow,
    handleCloseWindow,
    handleRenameWindow,
    handleFocusBlock,
    handleCloseBlock,
    handleRenameBlock,
    handleResizeSplit,
    handleNextPane,
    handleZoom,
    handleStashBlock,
    handleDockBlock,
    handleRestoreLayer,
    handleUndoClose,
    handleResizeFit,
    fetchFormattedText,
  };
}
