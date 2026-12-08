import { useCallback, useEffect, useRef, useState } from 'react';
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
import { useControlSession } from './hooks/useControlSession';
import { useFleet } from './hooks/useFleet';
import { useViewport } from './hooks/useViewport';
import { loadSnapshotWasm, type SnapshotWasmCodec } from './protocol/snapshotWasm';

export function App() {
  const { fleet, selectedHostId, setSelectedHostId, activeHost } = useFleet();
  const {
    viewportWidth,
    viewportHeight,
    isMobile,
    sidebarOpen,
    setSidebarOpen,
    mobileScreen,
    navigateMobileTerminal,
    navigateMobileHome: navigateViewportHome,
    fontSize,
    stepFontSize,
  } = useViewport();

  const {
    sessions,
    activeSessionId,
    sessionView,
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
    openHostSession,
    createHostSession,
    createSessionOnCurrentHost,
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
  } = useControlSession({
    selectedHostId,
    setSelectedHostId,
    fleetAttention: fleet.attention,
    viewportWidth,
    isMobile,
    mobileScreen,
    navigateMobileTerminal,
  });

  const [wasm, setWasm] = useState<SnapshotWasmCodec | null>(null);
  const [mobileRawMode, setMobileRawMode] = useState(false);
  const [mobileKeysOpen, setMobileKeysOpen] = useState(false);
  const [mobileReaderOpen, setMobileReaderOpen] = useState(false);
  const [readerText, setReaderText] = useState('');
  const [readerLoading, setReaderLoading] = useState(false);
  const [mobileSheetOpen, setMobileSheetOpen] = useState(false);
  const [mobileSearchSignal, setMobileSearchSignal] = useState(0);
  const [desktopComposerOpen, setDesktopComposerOpen] = useState(false);
  const readerRef = useRef<HTMLDivElement | null>(null);

  const [inboxOpen, setInboxOpen] = useState(false);
  const [filesOpen, setFilesOpen] = useState(false);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const [newSessionName, setNewSessionName] = useState('');
  const [showNewSessionInput, setShowNewSessionInput] = useState(false);
  const [editingWindowId, setEditingWindowId] = useState<string | null>(null);
  const [draftWindowLabel, setDraftWindowLabel] = useState('');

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
  }, [setErrorBanner]);

  const toggleDrawer = (target: 'inbox' | 'files' | 'diagnostics') => {
    setInboxOpen(target === 'inbox' ? (v) => !v : false);
    setFilesOpen(target === 'files' ? (v) => !v : false);
    setDiagnosticsOpen(target === 'diagnostics' ? (v) => !v : false);
  };

  const navigateMobileHome = useCallback(() => {
    setMobileSheetOpen(false);
    setMobileReaderOpen(false);
    navigateViewportHome();
  }, [navigateViewportHome]);

  const refreshReaderText = useCallback(async () => {
    if (!activeSessionId || !focusedBlockId) return;
    setReaderLoading(true);
    try {
      const txt = await fetchFormattedText(activeSessionId, focusedBlockId);
      if (txt !== null) {
        setReaderText(txt);
        requestAnimationFrame(() => {
          if (readerRef.current) {
            readerRef.current.scrollTop = readerRef.current.scrollHeight;
          }
        });
      }
    } finally {
      setReaderLoading(false);
    }
  }, [activeSessionId, fetchFormattedText, focusedBlockId]);

  const toggleMobileReader = () => {
    const next = !mobileReaderOpen;
    setMobileReaderOpen(next);
    if (next) {
      void refreshReaderText();
    }
  };

  const handleCreateSession = async () => {
    const created = await createSessionOnCurrentHost(newSessionName);
    if (created) {
      setNewSessionName('');
      setShowNewSessionInput(false);
    }
  };

  const handleJump = (hostId: string, sessionId: string, blockId: string) => {
    setInboxOpen(false);
    jumpToAttention(hostId, sessionId, blockId);
  };

  const commitWindowRename = (windowId: string, prevLabel: string) => {
    setEditingWindowId(null);
    void handleRenameWindow(windowId, prevLabel, draftWindowLabel);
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
          onOpenSession={openHostSession}
          onCreateSession={createHostSession}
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
          onClear={clearDiagEvents}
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
              onFocusBlock={(bid) => void handleFocusBlock(bid)}
              onResizeFit={handleResizeFit}
              onResizeSplit={() => {}}
              onCloseBlock={(bid) => void handleCloseBlock(bid)}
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
          onSelectWindow={(wid) => void handleFocusWindow(wid)}
          onNewWindow={() => void handleNewWindow()}
          onCloseWindow={(wid) => void handleCloseWindow(wid)}
          onFocusBlock={(bid) => void handleFocusBlock(bid)}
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
          onRestoreLayer={(lid) => void handleRestoreLayer(lid)}
          onZoomBlock={() => void handleZoom()}
          onUndoClose={() => void handleUndoClose()}
          onFontChange={(delta) => stepFontSize(delta)}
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
          onClear={clearDiagEvents}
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
              onClick={() => stepFontSize(-1)}
            >
              <Minus size={11} />
            </button>
            <span className="font-size-readout">{fontSize}px</span>
            <button
              type="button"
              className="btn-xs"
              aria-label="Increase font size"
              onClick={() => stepFontSize(1)}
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
                          onClick={() => void handleFocusWindow(w.window_id)}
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
                          onClick={() => void handleCloseWindow(w.window_id)}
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
                        onClick={() => void handleRestoreLayer(layer.layer_id)}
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
              onFocusBlock={(bid) => void handleFocusBlock(bid)}
              onResizeFit={handleResizeFit}
              onResizeSplit={(dir, beforeId, afterId, ratio) => void handleResizeSplit(dir, beforeId, afterId, ratio)}
              onCloseBlock={(bid) => void handleCloseBlock(bid)}
              onStashBlock={(bid, kind, lid) => void handleStashBlock(bid, kind, lid)}
              onDockBlock={(bid, anchorId) => void handleDockBlock(bid, anchorId)}
              onZoomBlock={(bid) => void handleZoom(bid)}
              onRenameBlock={(bid, nextLabel) => void handleRenameBlock(bid, nextLabel)}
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
          onClear={clearDiagEvents}
          onClose={() => setDiagnosticsOpen(false)}
        />
      </div>
    </div>
  );
}
