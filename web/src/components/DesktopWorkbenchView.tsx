import { useEffect, useState } from 'react';
import {
  Activity,
  Bell,
  Columns2,
  FolderOpen,
  Layers,
  Maximize2,
  Menu,
  MessageSquarePlus,
  Minus,
  Monitor,
  Plus,
  RotateCcw,
  Rows2,
  Search,
  Server,
  Terminal as TerminalIcon,
} from 'lucide-react';
import { AgentInboxDrawer, type InboxNotificationToggle } from './AgentInboxDrawer';
import { CommandPalette, type CommandGroup } from './CommandPalette';
import { DiagnosticsDrawer, type ServerInfo } from './DiagnosticsDrawer';
import { EmptySessionCard } from './EmptySessionCard';
import { FileExplorerDrawer } from './FileExplorerDrawer';
import { InstallAppButton, InstallAppModal } from './InstallAppModal';
import { MobileKeybar } from './MobileKeybar';
import { SessionDeleteControl } from './SessionDeleteControl';
import { SplitStage } from './SplitStage';
import { usePwaInstall } from '../hooks/usePwaInstall';
import type { RexControlClient } from '../protocol/controlClient';
import { isCommandPaletteShortcut } from '../protocol/keyMapper';
import type { OwnershipMode } from '../protocol/ownership';
import type { selectTrustedResumeCommand } from '../protocol/paneMetadata';
import type { SnapshotWasmCodec } from '../protocol/snapshotWasm';
import type {
  AttentionItem,
  DiagnosticEvent,
  HostSummary,
  LayerView,
  PaneMetadata,
  SessionSummary,
  SessionView,
  WindowView,
} from '../protocol/types';

export interface DesktopWorkbenchViewProps {
  hosts: HostSummary[];
  selectedHostId: string | null;
  onSelectHost: (hostId: string) => void;
  activeHost: HostSummary | undefined;
  sessions: SessionSummary[];
  sessionsReady: boolean;
  activeSessionId: string | null;
  activeSessionLabel: string;
  onSwitchSession: (sessionId: string) => Promise<void>;
  onOpenHostSession: (hostId: string, sessionId: string) => void;
  onCreateSession: (label?: string) => Promise<boolean>;
  onDestroySession: (targetSessionId?: string, targetHostId?: string) => Promise<void>;
  sessionView: SessionView | null;
  activeWindow: WindowView | undefined;
  activeBlockIds: string[];
  focusedBlockId: string | null;
  stashedLayers: LayerView[];
  controlClient: RexControlClient | null;
  controlStatus: 'connecting' | 'open' | 'reconnecting' | 'closed';
  wasm: SnapshotWasmCodec | null;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  fontSize: number;
  stepFontSize: (delta: number) => void;
  ownershipMode: OwnershipMode;
  onToggleViewOnly: () => void;
  paneMetaByBlock: Record<string, PaneMetadata>;
  focusedResumeChoice: ReturnType<typeof selectTrustedResumeCommand>;
  errorBanner: string | null;
  onError: (msg: string | null) => void;
  mergedAttention: AttentionItem[];
  unreadAttentionCount: number;
  inboxOpen: boolean;
  filesOpen: boolean;
  diagnosticsOpen: boolean;
  diagEvents: DiagnosticEvent[];
  serverInfo?: ServerInfo | null;
  onToggleDrawer: (target: 'inbox' | 'files' | 'diagnostics') => void;
  onCloseInbox: () => void;
  onCloseFiles: () => void;
  onCloseDiagnostics: () => void;
  onClearDiagEvents: () => void;
  onJumpAttention: (hostId: string, sessionId: string, blockId: string) => void;
  notificationToggle: InboxNotificationToggle;
  onNewWindow: () => Promise<void>;
  onFocusWindow: (windowId: string) => Promise<void>;
  onCloseWindow: (windowId: string) => Promise<void>;
  onRenameWindow: (windowId: string, prevLabel: string, nextLabel: string) => Promise<void>;
  onSplit: (direction: 'horizontal' | 'vertical') => Promise<void>;
  onNewLayer: () => Promise<void>;
  onZoom: (targetBlockId?: string) => Promise<void>;
  onUndoClose: () => Promise<void>;
  onFocusBlock: (blockId: string) => Promise<void>;
  onCloseBlock: (blockId: string) => Promise<void>;
  onRenameBlock: (blockId: string, nextLabel: string) => Promise<void>;
  onStashBlock: (blockId: string, kind: 'tiled' | 'floating', layerId: string) => Promise<void>;
  onDockBlock: (blockId: string, anchorBlockId: string) => Promise<void>;
  onRestoreLayer: (layerId: string) => Promise<void>;
  onResizeSplit: (
    direction: 'horizontal' | 'vertical',
    beforeId: string,
    afterId: string,
    ratio: number,
  ) => Promise<void>;
  onResizeFit: (blockId: string, cols: number, rows: number) => void;
  onNextPane: () => void;
}

/**
 * Desktop multi-host Rex workbench with sidebar, topbar controls, window tabs,
 * tiled/floating SplitStage, floating prompt composer, and utility drawers.
 */
export function DesktopWorkbenchView({
  hosts,
  selectedHostId,
  onSelectHost,
  activeHost,
  sessions,
  sessionsReady,
  activeSessionId,
  activeSessionLabel,
  onSwitchSession,
  onOpenHostSession,
  onCreateSession,
  onDestroySession,
  sessionView,
  activeWindow,
  activeBlockIds,
  focusedBlockId,
  stashedLayers,
  controlClient,
  controlStatus,
  wasm,
  sidebarOpen,
  onToggleSidebar,
  fontSize,
  stepFontSize,
  ownershipMode,
  onToggleViewOnly,
  paneMetaByBlock,
  focusedResumeChoice,
  errorBanner,
  onError,
  mergedAttention,
  unreadAttentionCount,
  inboxOpen,
  filesOpen,
  diagnosticsOpen,
  diagEvents,
  serverInfo,
  onToggleDrawer,
  onCloseInbox,
  onCloseFiles,
  onCloseDiagnostics,
  onClearDiagEvents,
  onJumpAttention,
  notificationToggle,
  onNewWindow,
  onFocusWindow,
  onCloseWindow,
  onRenameWindow,
  onSplit,
  onNewLayer,
  onZoom,
  onUndoClose,
  onFocusBlock,
  onCloseBlock,
  onRenameBlock,
  onStashBlock,
  onDockBlock,
  onRestoreLayer,
  onResizeSplit,
  onResizeFit,
  onNextPane,
}: DesktopWorkbenchViewProps) {
  const [desktopComposerOpen, setDesktopComposerOpen] = useState(false);
  const [newSessionName, setNewSessionName] = useState('');
  const [showNewSessionInput, setShowNewSessionInput] = useState(false);
  const [editingWindowId, setEditingWindowId] = useState<string | null>(null);
  const [draftWindowLabel, setDraftWindowLabel] = useState('');
  const [paletteOpen, setPaletteOpen] = useState(false);
  const install = usePwaInstall();

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229 || !isCommandPaletteShortcut(event)) return;
      event.preventDefault();
      if (!event.repeat) setPaletteOpen((open) => !open);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const paletteGroups: CommandGroup[] = paletteOpen ? [
    {
      label: 'Fleet Hosts',
      commands: hosts.map((host) => ({
        id: JSON.stringify(['host', host.id]),
        label: host.label || host.id,
        detail: host.status,
        keywords: host.id,
        run: () => onSelectHost(host.id),
      })),
    },
    {
      label: 'Host Sessions',
      commands: hosts.flatMap((host) => {
        const hostSessions = host.id === selectedHostId && sessionsReady ? sessions : host.sessions ?? [];
        return hostSessions.map((session) => ({
          id: JSON.stringify(['session', host.id, session.session_id]),
          label: session.label || session.session_id,
          detail: host.label || host.id,
          keywords: `${host.id} ${session.session_id}`,
          run: () => onOpenHostSession(host.id, session.session_id),
        }));
      }),
    },
    {
      label: 'Agent Alerts',
      commands: mergedAttention.map((item) => ({
        id: JSON.stringify(['alert', item.key]),
        label: item.msg || item.title || item.app || 'Agent',
        detail: `${item.host_label || item.host_id} · ${item.state}`,
        keywords: [item.app, item.title, item.host_id].filter(Boolean).join(' '),
        run: () => onJumpAttention(item.host_id, item.session_id, item.block_id),
      })),
    },
    {
      label: 'Workbench Actions',
      commands: [
        { id: 'split-h', label: 'Split Horizontal', run: () => void onSplit('horizontal') },
        { id: 'split-v', label: 'Split Vertical', run: () => void onSplit('vertical') },
        { id: 'new-window', label: 'New Window', run: () => void onNewWindow() },
        { id: 'new-session', label: 'New Session', run: () => void onCreateSession() },
        { id: 'view-only', label: 'Toggle View-Only', run: onToggleViewOnly },
        { id: 'files', label: 'Toggle Files', run: () => onToggleDrawer('files') },
        { id: 'inbox', label: 'Toggle Inbox', run: () => onToggleDrawer('inbox') },
        { id: 'diagnostics', label: 'Toggle Diagnostics', run: () => onToggleDrawer('diagnostics') },
        { id: 'zoom', label: 'Zoom Pane', run: () => void onZoom() },
        { id: 'undo-close', label: 'Undo Last Close', run: () => void onUndoClose() },
        ...(!install.isInstalled ? [{ id: 'install-app', label: 'Install Rex App', run: install.requestInstall }] : []),
      ],
    },
  ] : [];

  const handleCreateSession = async () => {
    const created = await onCreateSession(newSessionName);
    if (created) {
      setNewSessionName('');
      setShowNewSessionInput(false);
    }
  };

  const commitWindowRename = (windowId: string, prevLabel: string) => {
    setEditingWindowId(null);
    void onRenameWindow(windowId, prevLabel, draftWindowLabel);
  };

  return (
    <div className="app-shell is-desktop">
      <header className="topbar">
        <div className="topbar-left">
          <button
            type="button"
            className="icon-btn"
            aria-label="Toggle hosts sidebar"
            onClick={onToggleSidebar}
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
                if (e.target.value) void onSwitchSession(e.target.value);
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
          <InstallAppButton install={install} />
          <button
            type="button"
            className="btn-sm"
            data-testid="command-palette-toggle"
            aria-label="Open Command Palette"
            aria-haspopup="dialog"
            aria-expanded={paletteOpen}
            aria-keyshortcuts="Meta+K Control+Shift+K Control+Shift+P"
            title="Command Palette (⌘K, Ctrl+Shift+K, Ctrl+Shift+P)"
            onClick={() => setPaletteOpen(true)}
          >
            <Search size={13} /> <kbd>⌘K</kbd>
          </button>
          <button type="button" className="btn-sm" onClick={() => void onNewWindow()} title="New tab window">
            <Plus size={13} /> Win
          </button>
          <button type="button" className="btn-sm" onClick={() => void onSplit('horizontal')} title="Split horizontal">
            <Columns2 size={13} /> Split H
          </button>
          <button type="button" className="btn-sm" onClick={() => void onSplit('vertical')} title="Split vertical">
            <Rows2 size={13} /> Split V
          </button>
          <button type="button" className="btn-sm" onClick={() => void onNewLayer()} title="Floating layer">
            <Layers size={13} /> Float
          </button>
          <button type="button" className="btn-sm" onClick={() => void onZoom()} title="Toggle pane zoom">
            <Maximize2 size={13} />
          </button>
          <button type="button" className="btn-sm" onClick={() => void onUndoClose()} title="Undo last close">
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
            onClick={onToggleViewOnly}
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
            onClick={() => onToggleDrawer('inbox')}
          >
            <Bell size={13} />
            <span>Inbox</span>
            {unreadAttentionCount > 0 && <span className="badge">{unreadAttentionCount}</span>}
          </button>

          <button
            type="button"
            className={`btn-sm ${filesOpen ? 'btn-active' : ''}`}
            data-testid="files-toggle"
            onClick={() => onToggleDrawer('files')}
          >
            <FolderOpen size={13} />
            <span>Files</span>
          </button>

          <button
            type="button"
            className={`btn-sm ${diagnosticsOpen ? 'btn-active' : ''}`}
            data-testid="diagnostics-toggle"
            title="Toggle protocol & connection diagnostics (default off)"
            onClick={() => onToggleDrawer('diagnostics')}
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
              {hosts.map((h) => (
                <button
                  key={h.id}
                  type="button"
                  data-testid={`host-item-${h.id}`}
                  className={`nav-item ${selectedHostId === h.id ? 'active' : ''}`}
                  onClick={() => onSelectHost(h.id)}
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
                <div key={`${selectedHostId}/${s.session_id}`} className="session-row">
                  <button
                    type="button"
                    data-testid={`session-item-${s.label || s.session_id}`}
                    className={`nav-item ${activeSessionId === s.session_id ? 'active' : ''}`}
                    onClick={() => void onSwitchSession(s.session_id)}
                  >
                    <span className="nav-label">{s.label || s.session_id.slice(0, 14)}</span>
                  </button>
                  <SessionDeleteControl
                    sessionId={s.session_id}
                    label={s.label || s.session_id}
                    onDelete={() => void onDestroySession(s.session_id)}
                  />
                </div>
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
                          onClick={() => void onFocusWindow(w.window_id)}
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
                          onClick={() => void onCloseWindow(w.window_id)}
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
                  onClick={() => void onNewWindow()}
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
                        onClick={() => void onRestoreLayer(layer.layer_id)}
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
              onFocusBlock={(bid) => void onFocusBlock(bid)}
              onResizeFit={onResizeFit}
              onResizeSplit={(dir, beforeId, afterId, ratio) => void onResizeSplit(dir, beforeId, afterId, ratio)}
              onCloseBlock={(bid) => void onCloseBlock(bid)}
              onStashBlock={(bid, kind, lid) => void onStashBlock(bid, kind, lid)}
              onDockBlock={(bid, anchorId) => void onDockBlock(bid, anchorId)}
              onZoomBlock={(bid) => void onZoom(bid)}
              onRenameBlock={(bid, nextLabel) => void onRenameBlock(bid, nextLabel)}
              onError={onError}
            />
          ) : wasm && activeSessionId && sessionView?.session_id === activeSessionId && !activeWindow ? (
            <EmptySessionCard
              label={activeSessionLabel}
              onNewWindow={onNewWindow}
              onDestroySession={onDestroySession}
            />
          ) : wasm && sessionsReady && controlStatus === 'open' && !activeSessionId && sessions.length === 0 ? (
            <div className="empty-session-card" data-testid="no-sessions-state">
              <p>No sessions on this host.</p>
              <button type="button" className="btn-sm btn-primary" onClick={() => void onCreateSession()}>
                + Create Session
              </button>
            </div>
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
                onNextPane={onNextPane}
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
          onClose={onCloseInbox}
          onJump={onJumpAttention}
          notificationToggle={notificationToggle}
        />
        <FileExplorerDrawer
          open={filesOpen}
          hostId={selectedHostId}
          sessionId={activeSessionId}
          blockId={focusedBlockId}
          initialCwd={focusedBlockId ? paneMetaByBlock[focusedBlockId]?.cwd : undefined}
          control={controlClient}
          onClose={onCloseFiles}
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
          onClear={onClearDiagEvents}
          onClose={onCloseDiagnostics}
        />
      </div>
      {paletteOpen && <CommandPalette groups={paletteGroups} onClose={() => setPaletteOpen(false)} />}
      <InstallAppModal install={install} />
    </div>
  );
}
