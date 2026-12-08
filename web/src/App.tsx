import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AgentInboxDrawer } from './components/AgentInboxDrawer';
import { DesktopWorkbenchView } from './components/DesktopWorkbenchView';
import { DiagnosticsDrawer, type ServerInfo } from './components/DiagnosticsDrawer';
import { MobileHomeScreen } from './components/MobileHomeScreen';
import { MobileTerminalView } from './components/MobileTerminalView';
import { useControlSession } from './hooks/useControlSession';
import { useFleet } from './hooks/useFleet';
import { useViewport } from './hooks/useViewport';
import {
  AgentNotificationTracker,
  browserNotificationsAvailable,
  readBrowserNotificationsEnabled,
  requestNotificationPermission,
  writeBrowserNotificationsEnabled,
} from './protocol/agentNotifications';
import { loadSnapshotWasm, type SnapshotWasmCodec } from './protocol/snapshotWasm';
import { formatRouteHash } from './protocol/urlRoute';

export function App() {
  const {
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
  } = useViewport();
  const { fleet, fleetReady, selectedHostId, setSelectedHostId, activeHost } = useFleet(pendingRoute?.hostId);
  const routeHostId = pendingRoute && (
    fleet.hosts.find((host) => host.id === (pendingRoute.hostId ?? selectedHostId))?.id ?? fleet.hosts[0]?.id
  );

  useEffect(() => {
    if (routeHostId) setSelectedHostId(routeHostId);
  }, [routeHostId, setSelectedHostId]);

  const preferredRoute = useMemo(() => {
    if (!pendingRoute || !routeHostId || routeHostId !== selectedHostId) return undefined;
    return {
      hostId: routeHostId,
      session: !pendingRoute.hostId || pendingRoute.hostId === routeHostId ? pendingRoute.session : null,
    };
  }, [pendingRoute, routeHostId, selectedHostId]);

  const {
    sessions,
    sessionsReady,
    destroyedSessions,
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
  } = useControlSession({
    selectedHostId,
    setSelectedHostId,
    fleetAttention: fleet.attention,
    viewportWidth,
    isMobile,
    mobileScreen,
    navigateMobileTerminal,
    navigateMobileHome,
    preferredRoute,
    onPreferredRouteApplied: clearPendingRoute,
  });

  const [wasm, setWasm] = useState<SnapshotWasmCodec | null>(null);
  const [serverInfo, setServerInfo] = useState<ServerInfo | null>(null);
  const serverInfoRequest = useRef<Promise<ServerInfo | null> | null>(null);
  const [inboxOpen, setInboxOpen] = useState(false);
  const [filesOpen, setFilesOpen] = useState(false);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const [notificationsEnabled, setNotificationsEnabled] = useState(readBrowserNotificationsEnabled);
  const [notificationPending, setNotificationPending] = useState(false);
  const [notificationMessage, setNotificationMessage] = useState<string | null>(null);
  const [notificationTracker] = useState(() => new AgentNotificationTracker());

  useEffect(() => {
    let alive = true;
    const fetchServerInfo = async (): Promise<ServerInfo | null> => {
      const res = await fetch('/api/me');
      return res && res.ok && typeof res.json === 'function' ? res.json() : null;
    };
    serverInfoRequest.current ??= fetchServerInfo().catch(() => null);
    void serverInfoRequest.current.then((info) => {
      if (alive && info) setServerInfo(info);
    });
    return () => { alive = false; };
  }, []);

  const sessionLabel = sessions.find((session) => session.session_id === activeSessionId)?.label || sessionView?.label;
  const labelIsAmbiguous = sessions.some((session) => session.session_id !== activeSessionId &&
    (session.label === sessionLabel || session.session_id === sessionLabel));
  const sessionRouteName = activeSessionId && (labelIsAmbiguous ? activeSessionId : sessionLabel || activeSessionId);
  useEffect(() => {
    if (pendingRoute) return;
    const screen = isMobile ? (mobileScreen === 'home' ? 'mobile-home' : 'mobile-terminal') : 'desktop';
    if (screen !== 'mobile-home' && !sessionsReady) return;
    const hash = formatRouteHash(screen, { hostId: selectedHostId, session: sessionRouteName });
    if (window.location.hash !== hash) {
      window.history.replaceState(window.history.state, '', hash || window.location.pathname + window.location.search);
    }
  }, [pendingRoute, isMobile, mobileScreen, sessionsReady, selectedHostId, sessionRouteName]);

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
      clearPendingRoute();
      jumpToAttention(hostId, sessionId, blockId);
    },
    [clearPendingRoute, jumpToAttention],
  );

  const toggleViewOnly = useCallback(() => setViewOnlyLocked((v) => !v), [setViewOnlyLocked]);

  const notificationJumpRef = useRef(handleJump);
  notificationJumpRef.current = handleJump;
  useEffect(() => {
    if (!fleetReady) return;
    notificationTracker.update(mergedAttention, {
      enabled: notificationsEnabled,
      focusedPane: selectedHostId && activeSessionId && focusedBlockId && !(isMobile && mobileScreen === 'home')
        ? { hostId: selectedHostId, sessionId: activeSessionId, blockId: focusedBlockId }
        : null,
      onJump: (...target) => notificationJumpRef.current(...target),
    });
  }, [fleetReady, notificationTracker, mergedAttention, notificationsEnabled, selectedHostId, activeSessionId, focusedBlockId, isMobile, mobileScreen]);

  const toggleNotifications = async () => {
    setNotificationMessage(null);
    if (notificationsEnabled) {
      writeBrowserNotificationsEnabled(false);
      setNotificationsEnabled(false);
      return;
    }
    setNotificationPending(true);
    const permission = await requestNotificationPermission();
    setNotificationPending(false);
    if (permission === 'granted') {
      writeBrowserNotificationsEnabled(true);
      setNotificationsEnabled(true);
    } else if (permission === 'denied') {
      setNotificationMessage('Notifications are blocked in browser settings.');
    } else if (permission === null) {
      setNotificationMessage('Browser notifications are unavailable.');
    }
  };

  const notificationToggle = {
    enabled: notificationsEnabled,
    available: browserNotificationsAvailable(),
    pending: notificationPending,
    message: notificationMessage,
    onToggle: () => void toggleNotifications(),
  };
  const visibleHosts = fleet.hosts.map((host) => {
    const destroyed = destroyedSessions.get(host.id);
    return destroyed ? { ...host, sessions: host.sessions?.filter((session) => !destroyed.has(session.session_id)) } : host;
  });

  const sharedViewProps = {
    selectedHostId,
    activeHost,
    activeSessionId,
    activeSessionLabel,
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
    serverInfo,
    onToggleDrawer: toggleDrawer,
    onCloseInbox: () => setInboxOpen(false),
    onCloseFiles: () => setFilesOpen(false),
    onCloseDiagnostics: () => setDiagnosticsOpen(false),
    onClearDiagEvents: clearDiagEvents,
    onJumpAttention: handleJump,
    notificationToggle,
    onFocusWindow: handleFocusWindow,
    onNewWindow: handleNewWindow,
    onDestroySession: handleDestroySession,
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
          hosts={visibleHosts}
          selectedHostId={selectedHostId}
          activeSessionId={activeSessionId}
          liveSessions={sessions}
          liveSessionsReady={sessionsReady}
          attention={mergedAttention}
          unreadAttentionCount={unreadAttentionCount}
          onOpenSession={openHostSession}
          onCreateSession={createHostSession}
          onDestroySession={handleDestroySession}
          onOpenInbox={() => toggleDrawer('inbox')}
          onOpenDiagnostics={() => toggleDrawer('diagnostics')}
          onJumpAttention={handleJump}
        />
        <AgentInboxDrawer
          open={inboxOpen}
          items={mergedAttention}
          onClose={() => setInboxOpen(false)}
          onJump={handleJump}
          notificationToggle={notificationToggle}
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
          serverInfo={serverInfo}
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
      hosts={visibleHosts}
      onSelectHost={(hostId) => {
        clearPendingRoute();
        setSelectedHostId(hostId);
      }}
      sessions={sessions}
      sessionsReady={sessionsReady}
      onSwitchSession={(sid) => {
        clearPendingRoute();
        return switchSession(sid);
      }}
      onOpenHostSession={(hostId, sid) => {
        clearPendingRoute();
        openHostSession(hostId, sid);
      }}
      onCreateSession={(label) => {
        clearPendingRoute();
        return createSessionOnCurrentHost(label);
      }}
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
