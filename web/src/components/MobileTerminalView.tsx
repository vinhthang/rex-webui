import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Bell,
  BookOpen,
  ChevronLeft,
  Eye,
  Lock,
  MoreHorizontal,
  RefreshCw,
  Search,
} from 'lucide-react';
import { AgentInboxDrawer, type InboxNotificationToggle } from './AgentInboxDrawer';
import { DiagnosticsDrawer, type ServerInfo } from './DiagnosticsDrawer';
import { EmptySessionCard } from './EmptySessionCard';
import { FileExplorerDrawer } from './FileExplorerDrawer';
import { MobileActionSheet } from './MobileActionSheet';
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
  SessionView,
  WindowView,
} from '../protocol/types';

export interface MobileTerminalViewProps {
  selectedHostId: string | null;
  activeHost: HostSummary | undefined;
  activeSessionId: string | null;
  activeSessionLabel: string;
  sessionView: SessionView | null;
  activeWindow: WindowView | undefined;
  activeBlockIds: string[];
  focusedBlockId: string | null;
  stashedLayers: LayerView[];
  controlClient: RexControlClient | null;
  controlStatus: 'connecting' | 'open' | 'reconnecting' | 'closed';
  wasm: SnapshotWasmCodec | null;
  viewportHeight: number;
  fontSize: number;
  stepFontSize: (delta: number) => void;
  ownershipMode: OwnershipMode;
  viewOnlyLocked: boolean;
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
  onNavigateHome: () => void;
  onFocusWindow: (windowId: string) => Promise<void>;
  onNewWindow: () => Promise<void>;
  onDestroySession: (targetSessionId?: string, targetHostId?: string) => Promise<void>;
  onCloseWindow: (windowId: string) => Promise<void>;
  onFocusBlock: (blockId: string) => Promise<void>;
  onCloseBlock: (blockId: string) => Promise<void>;
  onSplitVertical: () => Promise<void>;
  onStashBlock: (blockId: string, kind: 'tiled' | 'floating', layerId: string) => Promise<void>;
  onRestoreLayer: (layerId: string) => Promise<void>;
  onZoomBlock: () => Promise<void>;
  onUndoClose: () => Promise<void>;
  onNextPane: () => void;
  onResizeFit: (blockId: string, cols: number, rows: number) => void;
  fetchFormattedText: (sessionId: string, blockId: string) => Promise<string | null>;
}

/**
 * Full-bleed mobile terminal stage with compact topbar, reader overlay,
 * hybrid keybar/prompt composer, and overflow action sheet.
 */
export function MobileTerminalView({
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
  viewportHeight,
  fontSize,
  stepFontSize,
  ownershipMode,
  viewOnlyLocked,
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
  onNavigateHome,
  onFocusWindow,
  onNewWindow,
  onDestroySession,
  onCloseWindow,
  onFocusBlock,
  onCloseBlock,
  onSplitVertical,
  onStashBlock,
  onRestoreLayer,
  onZoomBlock,
  onUndoClose,
  onNextPane,
  onResizeFit,
  fetchFormattedText,
}: MobileTerminalViewProps) {
  const [mobileRawMode, setMobileRawMode] = useState(false);
  const [mobileKeysOpen, setMobileKeysOpen] = useState(false);
  const [mobileReaderOpen, setMobileReaderOpen] = useState(false);
  const [readerText, setReaderText] = useState('');
  const [readerLoading, setReaderLoading] = useState(false);
  const [mobileSheetOpen, setMobileSheetOpen] = useState(false);
  const [mobileSearchSignal, setMobileSearchSignal] = useState(0);
  const readerRef = useRef<HTMLDivElement | null>(null);

  const focusedIndex = focusedBlockId ? Math.max(0, activeBlockIds.indexOf(focusedBlockId)) : 0;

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

  useEffect(() => {
    if (mobileReaderOpen) {
      void refreshReaderText();
    }
  }, [mobileReaderOpen, refreshReaderText]);

  const toggleMobileReader = () => {
    setMobileReaderOpen((v) => !v);
  };

  return (
    <div className="app-shell is-mobile mobile-screen-terminal">
      <header className="mobile-term-topbar" data-testid="mobile-terminal-header">
        <button
          type="button"
          className="mobile-back-btn"
          data-testid="mobile-back-btn"
          aria-label="Back to sessions"
          onClick={() => {
            setMobileSheetOpen(false);
            setMobileReaderOpen(false);
            onNavigateHome();
          }}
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
            onClick={onToggleViewOnly}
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
              onClick={() => onToggleDrawer('inbox')}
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
        {wasm && activeSessionId && sessionView?.session_id === activeSessionId && !activeWindow ? (
          <EmptySessionCard label={activeSessionLabel} onNewWindow={onNewWindow} onDestroySession={onDestroySession} />
        ) : mobileReaderOpen && activeWindow ? (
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
            onFocusBlock={(bid) => void onFocusBlock(bid)}
            onResizeFit={onResizeFit}
            onResizeSplit={() => {}}
            onCloseBlock={(bid) => void onCloseBlock(bid)}
            onError={onError}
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
          onNextPane={onNextPane}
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
        activeSessionId={activeSessionId}
        activeSessionLabel={activeSessionLabel}
        onDestroySession={(sid) => void onDestroySession(sid)}
        windows={sessionView?.windows ?? []}
        activeWindow={activeWindow}
        stashedLayers={stashedLayers}
        focusedBlockId={focusedBlockId}
        fontSize={fontSize}
        onClose={() => setMobileSheetOpen(false)}
        onSelectWindow={(wid) => void onFocusWindow(wid)}
        onNewWindow={() => void onNewWindow()}
        onCloseWindow={(wid) => void onCloseWindow(wid)}
        onFocusBlock={(bid) => void onFocusBlock(bid)}
        onSplit={() => void onSplitVertical()}
        onStashActiveBlock={() => {
          if (!activeWindow || !focusedBlockId) return;
          const ownerLayer = (activeWindow.layers ?? []).find((l) =>
            l.blocks?.some((b) => b.block_id === focusedBlockId),
          );
          if (ownerLayer) {
            void onStashBlock(focusedBlockId, ownerLayer.kind, ownerLayer.layer_id);
          }
        }}
        onRestoreLayer={(lid) => void onRestoreLayer(lid)}
        onZoomBlock={() => void onZoomBlock()}
        onUndoClose={() => void onUndoClose()}
        onFontChange={stepFontSize}
        onOpenFiles={() => onToggleDrawer('files')}
        onOpenInbox={() => onToggleDrawer('inbox')}
        onOpenSearch={() => setMobileSearchSignal((n) => n + 1)}
        onOpenDiagnostics={() => onToggleDrawer('diagnostics')}
      />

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
  );
}
