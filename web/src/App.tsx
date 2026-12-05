import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bell,
  Columns2,
  FolderOpen,
  Layers,
  Maximize2,
  Menu,
  Monitor,
  Plus,
  Rows2,
  Server,
  Smartphone,
  Terminal as TerminalIcon,
} from 'lucide-react';
import { AgentInboxDrawer } from './components/AgentInboxDrawer';
import { FileExplorerDrawer } from './components/FileExplorerDrawer';
import { MobileKeybar } from './components/MobileKeybar';
import { SplitStage } from './components/SplitStage';
import { RexControlClient } from './protocol/controlClient';
import {
  computeOwnershipAction,
  MOBILE_BREAKPOINT_PX,
  OwnershipCoordinator,
} from './protocol/ownership';
import { loadSnapshotWasm, type SnapshotWasmCodec } from './protocol/snapshotWasm';
import type {
  AttentionItem,
  FleetSnapshot,
  HostSummary,
  SessionSummary,
  SessionView,
  WindowView,
} from './protocol/types';

function collectBlockIds(win: WindowView | undefined): string[] {
  if (!win?.layers) return [];
  const ids: string[] = [];
  for (const layer of win.layers) {
    for (const blk of layer.blocks ?? []) {
      if (blk.block_id) ids.push(blk.block_id);
    }
  }
  return ids;
}

export function App() {
  const [fleet, setFleet] = useState<FleetSnapshot>({ hosts: [], attention: [] });
  const [localAttention, setLocalAttention] = useState<Record<string, AttentionItem>>({});
  const [wasm, setWasm] = useState<SnapshotWasmCodec | null>(null);
  const [selectedHostId, setSelectedHostId] = useState<string | null>(null);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [sessionView, setSessionView] = useState<SessionView | null>(null);
  const [controlStatus, setControlStatus] = useState<'connecting' | 'open' | 'reconnecting' | 'closed'>('closed');
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1440,
  );
  const [mobileClaimed, setMobileClaimed] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= MOBILE_BREAKPOINT_PX : true,
  );
  const [inboxOpen, setInboxOpen] = useState(false);
  const [filesOpen, setFilesOpen] = useState(false);
  const [newSessionName, setNewSessionName] = useState('');
  const [showNewSessionInput, setShowNewSessionInput] = useState(false);

  const controlRef = useRef<RexControlClient | null>(null);
  const coordRef = useRef<OwnershipCoordinator | null>(null);
  const lastSizeRef = useRef<{ cols: number; rows: number }>({ cols: 120, rows: 36 });
  const pendingJumpRef = useRef<{ hostId: string; sessionId: string; blockId?: string } | null>(null);

  const ownershipMode = computeOwnershipAction(viewportWidth, mobileClaimed);
  const isMobile = viewportWidth < MOBILE_BREAKPOINT_PX;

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

  // Track responsive viewport width & automatically collapse sidebar on mobile
  useEffect(() => {
    const onResize = () => {
      const w = window.innerWidth;
      setViewportWidth(w);
      setSidebarOpen((prev) => (w < MOBILE_BREAKPOINT_PX ? false : prev || true));
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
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

  const refreshView = useCallback(async (sid: string) => {
    const ctrl = controlRef.current;
    if (!ctrl) return;
    const view = await ctrl.getView(sid);
    setSessionView(view);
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
    coordRef.current = null;
    setSessions([]);
    setActiveSessionId(null);
    setSessionView(null);
    setErrorBanner(null);

    const wsBase = `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}`;
    const ctrlUrl = `${wsBase}/api/hosts/${encodeURIComponent(selectedHostId)}/control`;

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
      onEvent: (evType, payload) => {
        if (evType === 'session_created' && payload?.session) {
          setSessions((prev) => {
            if (prev.some((s) => s.session_id === payload.session.session_id)) return prev;
            return [...prev, payload.session];
          });
        } else if (evType === 'session_destroyed' && payload?.session_id) {
          setSessions((prev) => prev.filter((s) => s.session_id !== payload.session_id));
        } else if (evType === 'session_event' && payload?.session_id) {
          const evName = payload.event?.type;
          if (
            evName === 'session_view_changed' ||
            evName === 'active_window_changed' ||
            evName === 'window_created' ||
            evName === 'window_closed' ||
            evName === 'block_created' ||
            evName === 'block_closed'
          ) {
            setActiveSessionId((curSid) => {
              if (curSid && curSid === payload.session_id) {
                void refreshView(curSid);
              }
              return curSid;
            });
          } else if (evName === 'block_event' && payload.event?.payload?.name === 'program_status_changed') {
            const be = payload.event.payload;
            const recId = be.payload?.id ?? '';
            const r = be.payload?.record;
            const key = `${selectedHostId}|${be.block_id}|${recId}`;
            if (r?.state) {
              setLocalAttention((prev) => ({
                ...prev,
                [key]: {
                  key,
                  host_id: selectedHostId,
                  host_label: selectedHostId,
                  session_id: payload.session_id,
                  block_id: be.block_id,
                  state: r.state,
                  kind: r.kind,
                  app: r.effective_app || r.app,
                  title: r.title,
                  msg: r.msg,
                  updated_at: r.updated_at,
                },
              }));
            }
          } else if (evName === 'block_event' && payload.event?.payload?.name === 'program_status_removed') {
            const be = payload.event.payload;
            const recId = be.payload?.id ?? '';
            const key = `${selectedHostId}|${be.block_id}|${recId}`;
            setLocalAttention((prev) => {
              if (!(key in prev)) return prev;
              const next = { ...prev };
              delete next[key];
              return next;
            });
          }
        }
      },
    });

    controlRef.current = ctrl;
    coordRef.current = new OwnershipCoordinator({
      own: (sid, ids) => ctrl.ownBlocks(sid, ids),
      disown: (sid, ids) => ctrl.disownBlocks(sid, ids),
      resize: (sid, bid, c, r, cw, ch) => ctrl.terminalResize(sid, bid, c, r, cw, ch),
    });

    let cancelled = false;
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
          await switchSession(jump.sessionId, jump.blockId);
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
      ctrl.close();
    };
  }, [selectedHostId]);

  const activeWindow: WindowView | undefined = useMemo(() => {
    if (!sessionView?.windows?.length) return undefined;
    return sessionView.windows.find((w) => w.window_id === sessionView.active_window_id) ?? sessionView.windows[0];
  }, [sessionView]);

  const activeBlockIds = useMemo(() => collectBlockIds(activeWindow), [activeWindow]);
  const focusedBlockId = activeWindow?.focused_block_id ?? activeBlockIds[0] ?? null;

  // Sync resize ownership cleanly across desktop <-> mobile breakpoint or Claim Size toggle
  useEffect(() => {
    const coord = coordRef.current;
    if (!coord || !activeSessionId || sessionView?.session_id !== activeSessionId || activeBlockIds.length === 0) return;
    void coord
      .syncViewport(
        activeSessionId,
        activeBlockIds,
        viewportWidth,
        mobileClaimed,
        lastSizeRef.current.cols,
        lastSizeRef.current.rows,
      )
      .catch(() => {});
  }, [activeSessionId, sessionView?.session_id, activeBlockIds.join(','), viewportWidth, mobileClaimed]);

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

  const handleCreateSession = async () => {
    const ctrl = controlRef.current;
    if (!ctrl) return;
    const label = newSessionName.trim() || undefined;
    const res = await ctrl.createSession(label);
    setNewSessionName('');
    setShowNewSessionInput(false);
    const list = await ctrl.listSessions();
    setSessions(list.sessions ?? []);
    await switchSession(res.session_id);
  };

  const handleSplit = async (direction: 'horizontal' | 'vertical') => {
    const ctrl = controlRef.current;
    if (!ctrl || !activeSessionId || !focusedBlockId) return;
    await ctrl.newSplit(activeSessionId, focusedBlockId, direction, 'after');
    await refreshView(activeSessionId);
  };

  const handleNewLayer = async () => {
    const ctrl = controlRef.current;
    if (!ctrl || !activeSessionId) return;
    await ctrl.newLayer(activeSessionId);
    await refreshView(activeSessionId);
  };

  const handleNewWindow = async () => {
    const ctrl = controlRef.current;
    if (!ctrl || !activeSessionId) return;
    await ctrl.newWindow(activeSessionId);
    await refreshView(activeSessionId);
  };

  const handleZoom = async () => {
    const ctrl = controlRef.current;
    if (!ctrl || !activeSessionId || !focusedBlockId) return;
    await ctrl.zoomBlock(activeSessionId, focusedBlockId);
    await refreshView(activeSessionId);
  };

  const handleResizeFit = (blockId: string, cols: number, rows: number) => {
    lastSizeRef.current = { cols, rows };
    const ctrl = controlRef.current;
    const coord = coordRef.current;
    if (!ctrl || !coord || !activeSessionId) return;
    if (ownershipMode === 'owner') {
      void coord.syncViewport(activeSessionId, [blockId], viewportWidth, mobileClaimed, cols, rows).catch(() => {});
    }
  };

  const handleJump = (hostId: string, sessionId: string, blockId: string) => {
    setInboxOpen(false);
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
    void ctrl.focusBlock(activeSessionId, next).then(() => refreshView(activeSessionId));
  };

  return (
    <div className={`app-shell ${isMobile ? 'is-mobile' : 'is-desktop'}`}>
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
        </div>

        <div className="topbar-actions">
          {!isMobile && (
            <>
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
            </>
          )}

          {isMobile && (
            <button type="button" className="btn-sm" onClick={() => void handleSplit('vertical')} title="Split pane">
              <Rows2 size={13} /> Split
            </button>
          )}

          <button
            type="button"
            data-testid="ownership-toggle"
            className={`btn-sm ownership-btn ${ownershipMode}`}
            onClick={() => {
              if (isMobile) setMobileClaimed((v) => !v);
            }}
            title={
              isMobile
                ? 'Mobile defaults to non-destructive Observer Mode. Click to claim/release terminal size.'
                : 'Desktop automatically owns terminal dimensions.'
            }
          >
            {isMobile ? <Smartphone size={13} /> : <Monitor size={13} />}
            <span>
              {ownershipMode === 'observer'
                ? 'Observing · Claim Size'
                : isMobile
                  ? 'Owner (Claimed)'
                  : 'Owner'}
            </span>
          </button>

          <button
            type="button"
            className="btn-sm"
            data-testid="inbox-toggle"
            onClick={() => {
              setInboxOpen((v) => !v);
              setFilesOpen(false);
            }}
          >
            <Bell size={13} />
            <span>Inbox</span>
            {unreadAttentionCount > 0 && <span className="badge">{unreadAttentionCount}</span>}
          </button>

          <button
            type="button"
            className="btn-sm"
            data-testid="files-toggle"
            onClick={() => {
              setFilesOpen((v) => !v);
              setInboxOpen(false);
            }}
          >
            <FolderOpen size={13} />
            {!isMobile && <span>Files</span>}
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
                  onClick={() => {
                    setSelectedHostId(h.id);
                    if (isMobile) setSidebarOpen(false);
                  }}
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
                  onClick={() => {
                    void switchSession(s.session_id);
                    if (isMobile) setSidebarOpen(false);
                  }}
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
              {sessionView.windows.map((w, idx) => (
                <button
                  key={w.window_id}
                  type="button"
                  className={`win-tab ${w.window_id === activeWindow?.window_id ? 'active' : ''}`}
                  onClick={() => {
                    if (controlRef.current && activeSessionId) {
                      void controlRef.current.focusWindow(activeSessionId, w.window_id).then(() =>
                        refreshView(activeSessionId),
                      );
                    }
                  }}
                >
                  {w.label || `Window ${idx + 1}`}
                </button>
              ))}
            </div>
          )}

          {activeWindow && activeSessionId && sessionView?.session_id === activeSessionId && selectedHostId && controlRef.current && wasm ? (
            <SplitStage
              key={`${selectedHostId}-${activeSessionId}`}
              hostId={selectedHostId}
              sessionId={activeSessionId}
              windowView={activeWindow}
              ownershipMode={ownershipMode}
              control={controlRef.current}
              wasm={wasm}
              onFocusBlock={(bid) => {
                if (controlRef.current && activeSessionId) {
                  void controlRef.current.focusBlock(activeSessionId, bid).then(() => refreshView(activeSessionId));
                }
              }}
              onResizeFit={handleResizeFit}
              onResizeSplit={(dir, beforeId, afterId, ratio) => {
                if (controlRef.current && activeSessionId) {
                  void controlRef.current.resizePane(activeSessionId, dir, beforeId, afterId, ratio);
                }
              }}
              onCloseBlock={(bid) => {
                if (controlRef.current && activeSessionId) {
                  void controlRef.current.closeBlock(activeSessionId, bid).then(() => refreshView(activeSessionId));
                }
              }}
            />
          ) : (
            <div className="empty-stage">
              {wasm ? 'Connecting to Rex host...' : 'Initializing Ghostty snapshot WASM codec...'}
            </div>
          )}

          {isMobile && focusedBlockId && activeSessionId && controlRef.current && (
            <MobileKeybar
              onClientKey={(k) => void controlRef.current?.sendClientKey(activeSessionId, focusedBlockId, k)}
              onWrite={(txt) => void controlRef.current?.terminalWrite(activeSessionId, focusedBlockId, txt)}
              onNextPane={handleNextPane}
            />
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
          control={controlRef.current}
          onClose={() => setFilesOpen(false)}
        />
      </div>
    </div>
  );
}
