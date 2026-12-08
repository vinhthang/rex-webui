import { useCallback, useEffect, useState } from 'react';
import { AgentInboxDrawer } from './components/AgentInboxDrawer';
import { DesktopWorkbenchView } from './components/DesktopWorkbenchView';
import { DiagnosticsDrawer } from './components/DiagnosticsDrawer';
import { MobileHomeScreen } from './components/MobileHomeScreen';
import { MobileTerminalView } from './components/MobileTerminalView';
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
    navigateMobileHome,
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
  const [inboxOpen, setInboxOpen] = useState(false);
  const [filesOpen, setFilesOpen] = useState(false);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);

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

  const toggleDrawer = useCallback((target: 'inbox' | 'files' | 'diagnostics') => {
    setInboxOpen(target === 'inbox' ? (v) => !v : false);
    setFilesOpen(target === 'files' ? (v) => !v : false);
    setDiagnosticsOpen(target === 'diagnostics' ? (v) => !v : false);
  }, []);

  const handleJump = useCallback(
    (hostId: string, sessionId: string, blockId: string) => {
      setInboxOpen(false);
      jumpToAttention(hostId, sessionId, blockId);
    },
    [jumpToAttention],
  );

  const toggleViewOnly = useCallback(() => setViewOnlyLocked((v) => !v), [setViewOnlyLocked]);

  const sharedViewProps = {
    selectedHostId,
    activeHost,
    activeSessionId,
    sessionView,
    activeWindow,
    activeBlockIds,
    focusedBlockId,
    stashedLayers,
    controlClient,
    controlStatus,
    wasm,
    fontSize,
    stepFontSize,
    ownershipMode,
    onToggleViewOnly: toggleViewOnly,
    paneMetaByBlock,
    focusedResumeChoice,
    errorBanner,
    onError: setErrorBanner,
    mergedAttention,
    unreadAttentionCount,
    inboxOpen,
    filesOpen,
    diagnosticsOpen,
    diagEvents,
    onToggleDrawer: toggleDrawer,
    onCloseInbox: () => setInboxOpen(false),
    onCloseFiles: () => setFilesOpen(false),
    onCloseDiagnostics: () => setDiagnosticsOpen(false),
    onClearDiagEvents: clearDiagEvents,
    onJumpAttention: handleJump,
    onFocusWindow: handleFocusWindow,
    onNewWindow: handleNewWindow,
    onCloseWindow: handleCloseWindow,
    onFocusBlock: handleFocusBlock,
    onCloseBlock: handleCloseBlock,
    onStashBlock: handleStashBlock,
    onRestoreLayer: handleRestoreLayer,
    onUndoClose: handleUndoClose,
    onNextPane: handleNextPane,
    onResizeFit: handleResizeFit,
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
    return (
      <MobileTerminalView
        {...sharedViewProps}
        activeSessionLabel={activeSessionLabel}
        viewportHeight={viewportHeight}
        viewOnlyLocked={viewOnlyLocked}
        onNavigateHome={navigateMobileHome}
        onSplitVertical={() => handleSplit('vertical')}
        onZoomBlock={() => handleZoom()}
        fetchFormattedText={fetchFormattedText}
      />
    );
  }

  return (
    <DesktopWorkbenchView
      {...sharedViewProps}
      hosts={fleet.hosts}
      onSelectHost={setSelectedHostId}
      sessions={sessions}
      onSwitchSession={switchSession}
      onCreateSession={createSessionOnCurrentHost}
      sidebarOpen={sidebarOpen}
      onToggleSidebar={() => setSidebarOpen((v) => !v)}
      onRenameWindow={handleRenameWindow}
      onSplit={handleSplit}
      onNewLayer={handleNewLayer}
      onZoom={handleZoom}
      onRenameBlock={handleRenameBlock}
      onDockBlock={handleDockBlock}
      onResizeSplit={handleResizeSplit}
    />
  );
}
