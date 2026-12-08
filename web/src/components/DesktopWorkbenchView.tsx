import { useState } from 'react';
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
  Server,
  Terminal as TerminalIcon,
} from 'lucide-react';
import { AgentInboxDrawer } from './AgentInboxDrawer';
import { DiagnosticsDrawer } from './DiagnosticsDrawer';
import { FileExplorerDrawer } from './FileExplorerDrawer';
import { MobileKeybar } from './MobileKeybar';
import { SplitStage } from './SplitStage';
import type { RexControlClient } from '../protocol/controlClient';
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
  activeSessionId: string | null;
  onSwitchSession: (sessionId: string) => Promise<void>;
  onCreateSession: (label?: string) => Promise<boolean>;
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
  onToggleDrawer: (target: 'inbox' | 'files' | 'diagnostics') => void;
  onCloseInbox: () => void;
  onCloseFiles: () => void;
  onCloseDiagnostics: () => void;
  onClearDiagEvents: () => void;
  onJumpAttention: (hostId: string, sessionId: string, blockId: string) => void;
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
  activeSessionId,
  onSwitchSession,
  onCreateSession,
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
  onToggleDrawer,
  onCloseInbox,
  onCloseFiles,
  onCloseDiagnostics,
  onClearDiagEvents,
  onJumpAttention,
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
                <button
                  key={s.session_id}
                  type="button"
                  data-testid={`session-item-${s.label || s.session_id}`}
                  className={`nav-item ${activeSessionId === s.session_id ? 'active' : ''}`}
                  onClick={() => void onSwitchSession(s.session_id)}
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
        />
        <FileExplorerDrawer
          open={filesOpen}
          hostId={selectedHostId}
          sessionId={activeSessionId}
          blockId={focusedBlockId}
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
          events={diagEvents}
          onClear={onClearDiagEvents}
          onClose={onCloseDiagnostics}
        />
      </div>
    </div>
  );
}
