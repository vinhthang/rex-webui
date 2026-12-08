import {
  Activity,
  Bell,
  Columns2,
  FolderOpen,
  Maximize2,
  Minimize2,
  Minus,
  Plus,
  RotateCcw,
  Search,
  X,
} from 'lucide-react';
import type { LayerView, WindowView } from '../protocol/types';
import { SessionDeleteControl } from './SessionDeleteControl';

export interface MobileActionSheetProps {
  open: boolean;
  activeSessionId: string | null;
  activeSessionLabel: string;
  onDestroySession: (sessionId: string) => void;
  windows: WindowView[];
  activeWindow?: WindowView;
  stashedLayers: LayerView[];
  focusedBlockId: string | null;
  fontSize: number;
  onClose: () => void;
  onSelectWindow: (windowId: string) => void;
  onNewWindow: () => void;
  onCloseWindow: (windowId: string) => void;
  onFocusBlock: (blockId: string) => void;
  onSplit: () => void;
  onStashActiveBlock?: () => void;
  onRestoreLayer: (layerId: string) => void;
  onZoomBlock: () => void;
  onUndoClose: () => void;
  onFontChange: (delta: number) => void;
  onOpenFiles: () => void;
  onOpenInbox: () => void;
  onOpenSearch: () => void;
  onOpenDiagnostics: () => void;
}

export function MobileActionSheet({
  open,
  activeSessionId,
  activeSessionLabel,
  onDestroySession,
  windows,
  activeWindow,
  stashedLayers,
  focusedBlockId,
  fontSize,
  onClose,
  onSelectWindow,
  onNewWindow,
  onCloseWindow,
  onFocusBlock,
  onSplit,
  onStashActiveBlock,
  onRestoreLayer,
  onZoomBlock,
  onUndoClose,
  onFontChange,
  onOpenFiles,
  onOpenInbox,
  onOpenSearch,
  onOpenDiagnostics,
}: MobileActionSheetProps) {
  if (!open) return null;

  const visibleBlocks = (activeWindow?.layers ?? [])
    .filter((l) => !(l.kind === 'floating' && l.state === 'minimized'))
    .flatMap((l) => l.blocks ?? []);

  return (
    <div className="mobile-sheet-backdrop" onClick={onClose} data-testid="mobile-action-sheet">
      <div className="mobile-sheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Session Controls">
        <div className="mobile-sheet-head">
          <strong>Session Controls</strong>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close session controls">
            <X size={16} />
          </button>
        </div>

        {activeSessionId && (
          <div className="mobile-sheet-section">
            <div className="mobile-sheet-label">
              <span>{activeSessionLabel}</span>
              <SessionDeleteControl
                key={activeSessionId}
                sessionId={activeSessionId}
                label={activeSessionLabel}
                onDelete={() => {
                  onDestroySession(activeSessionId);
                  onClose();
                }}
              />
            </div>
          </div>
        )}

        <div className="mobile-sheet-section">
          <div className="mobile-sheet-label">
            <span>Windows</span>
            <button
              type="button"
              className="btn-xs"
              onClick={() => {
                onNewWindow();
                onClose();
              }}
            >
              <Plus size={12} /> Window
            </button>
          </div>
          <div className="mobile-chip-row">
            {windows.map((w, idx) => {
              const active = w.window_id === activeWindow?.window_id;
              return (
                <div key={w.window_id} className={`mobile-sheet-chip ${active ? 'active' : ''}`}>
                  <button
                    type="button"
                    className="mobile-chip-btn"
                    onClick={() => {
                      onSelectWindow(w.window_id);
                      onClose();
                    }}
                  >
                    {w.label || `Window ${idx + 1}`}
                  </button>
                  {windows.length > 1 && (
                    <button
                      type="button"
                      className="mobile-chip-x"
                      aria-label={`Close ${w.label || idx + 1}`}
                      onClick={() => onCloseWindow(w.window_id)}
                    >
                      ×
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        <div className="mobile-sheet-section">
          <div className="mobile-sheet-label">
            <span>Panes ({visibleBlocks.length})</span>
            <div className="drawer-subactions">
              <button
                type="button"
                className="btn-xs"
                onClick={() => {
                  onSplit();
                  onClose();
                }}
              >
                <Columns2 size={12} /> Split
              </button>
              {visibleBlocks.length > 1 && onStashActiveBlock && (
                <button
                  type="button"
                  className="btn-xs"
                  onClick={() => {
                    onStashActiveBlock();
                    onClose();
                  }}
                >
                  <Minimize2 size={12} /> Stash
                </button>
              )}
              <button
                type="button"
                className="btn-xs"
                onClick={() => {
                  onZoomBlock();
                  onClose();
                }}
              >
                <Maximize2 size={12} /> Zoom
              </button>
            </div>
          </div>
          <div className="mobile-chip-row">
            {visibleBlocks.map((b, idx) => (
              <button
                key={b.block_id}
                type="button"
                className={`mobile-sheet-chip mobile-chip-btn ${b.block_id === focusedBlockId ? 'active' : ''}`}
                onClick={() => {
                  onFocusBlock(b.block_id);
                  onClose();
                }}
              >
                {idx + 1}: {b.label || 'shell'}
              </button>
            ))}
          </div>
        </div>

        {stashedLayers.length > 0 && (
          <div className="mobile-sheet-section">
            <div className="mobile-sheet-label">Stashed Panes</div>
            <div className="mobile-chip-row">
              {stashedLayers.map((l) => {
                const name = l.blocks?.[0]?.label || l.layer_id.slice(0, 10);
                return (
                  <button
                    key={l.layer_id}
                    type="button"
                    className="stashed-pill"
                    onClick={() => {
                      onRestoreLayer(l.layer_id);
                      onClose();
                    }}
                  >
                    Restore {name}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div className="mobile-sheet-section">
          <div className="mobile-sheet-label">
            <span>Tools & Font ({fontSize}px)</span>
            <div className="font-ctrl">
              <button type="button" className="btn-xs" onClick={() => onFontChange(-1)} aria-label="Mobile decrease font">
                <Minus size={12} />
              </button>
              <button type="button" className="btn-xs" onClick={() => onFontChange(1)} aria-label="Mobile increase font">
                <Plus size={12} />
              </button>
            </div>
          </div>
          <div className="mobile-tools-grid">
            <button type="button" className="btn-sm" onClick={() => { onOpenSearch(); onClose(); }}>
              <Search size={14} /> Find
            </button>
            <button type="button" className="btn-sm" onClick={() => { onOpenFiles(); onClose(); }}>
              <FolderOpen size={14} /> Files
            </button>
            <button type="button" className="btn-sm" onClick={() => { onOpenInbox(); onClose(); }}>
              <Bell size={14} /> Inbox
            </button>
            <button type="button" className="btn-sm" onClick={() => { onUndoClose(); onClose(); }}>
              <RotateCcw size={14} /> Undo
            </button>
            <button type="button" className="btn-sm" onClick={() => { onOpenDiagnostics(); onClose(); }}>
              <Activity size={14} /> Diag
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
