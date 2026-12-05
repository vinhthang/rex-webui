import { useRef } from 'react';
import type { RexControlClient } from '../protocol/controlClient';
import type { OwnershipMode } from '../protocol/ownership';
import type { SnapshotWasmCodec } from '../protocol/snapshotWasm';
import type { LayerView, LayoutNode, WindowView } from '../protocol/types';
import { TerminalPane } from './TerminalPane';

export interface SplitStageProps {
  hostId: string;
  sessionId: string;
  windowView: WindowView;
  ownershipMode: OwnershipMode;
  control: RexControlClient;
  wasm: SnapshotWasmCodec;
  onFocusBlock: (blockId: string) => void;
  onResizeFit: (blockId: string, cols: number, rows: number) => void;
  onResizeSplit: (direction: 'horizontal' | 'vertical', beforeId: string, afterId: string, ratio: number) => void;
  onCloseBlock: (blockId: string) => void;
}

function firstBlockId(node: LayoutNode | null | undefined): string | null {
  if (!node) return null;
  if (node.block_id) return node.block_id;
  if (node.split) return firstBlockId(node.split.before) ?? firstBlockId(node.split.after);
  return null;
}

function lastBlockId(node: LayoutNode | null | undefined): string | null {
  if (!node) return null;
  if (node.block_id) return node.block_id;
  if (node.split) return lastBlockId(node.split.after) ?? lastBlockId(node.split.before);
  return null;
}

function LayoutTree({
  node,
  layer,
  windowView,
  hostId,
  sessionId,
  ownershipMode,
  control,
  wasm,
  onFocusBlock,
  onResizeFit,
  onResizeSplit,
  onCloseBlock,
}: {
  node: LayoutNode;
  layer: LayerView;
} & SplitStageProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);

  if (node.block_id) {
    const blk = layer.blocks?.find((b) => b.block_id === node.block_id);
    const zoomedId = windowView.zoomed_block_id || windowView.tiled_zoomed_block_id;
    const isHiddenByZoom = Boolean(zoomedId && zoomedId !== node.block_id && layer.kind === 'tiled');
    if (isHiddenByZoom) return null;

    return (
      <div className="layout-leaf" style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
        <TerminalPane
          key={`${hostId}-${sessionId}-${node.block_id}`}
          hostId={hostId}
          sessionId={sessionId}
          blockId={node.block_id}
          label={blk?.label}
          focused={windowView.focused_block_id === node.block_id}
          ownershipMode={ownershipMode}
          control={control}
          wasm={wasm}
          onFocus={() => onFocusBlock(node.block_id!)}
          onResizeFit={(cols, rows) => onResizeFit(node.block_id!, cols, rows)}
          onCloseBlock={() => onCloseBlock(node.block_id!)}
        />
      </div>
    );
  }

  if (!node.split) return null;
  const { direction, ratio, before, after } = node.split;
  const isHoriz = direction === 'horizontal';

  const startDrag = (e: React.PointerEvent) => {
    e.preventDefault();
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const beforeId = lastBlockId(before);
    const afterId = firstBlockId(after);
    if (!beforeId || !afterId) return;

    const onMove = (mv: PointerEvent) => {
      const next = isHoriz
        ? (mv.clientX - rect.left) / Math.max(1, rect.width)
        : (mv.clientY - rect.top) / Math.max(1, rect.height);
      const clamped = Math.min(0.85, Math.max(0.15, next));
      onResizeSplit(direction, beforeId, afterId, clamped);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  return (
    <div
      ref={containerRef}
      className={`split-container ${isHoriz ? 'split-h' : 'split-v'}`}
      style={{ display: 'flex', flexDirection: isHoriz ? 'row' : 'column', flex: 1, minWidth: 0, minHeight: 0 }}
    >
      <div style={{ flex: ratio, display: 'flex', minWidth: 0, minHeight: 0 }}>
        <LayoutTree
          node={before}
          layer={layer}
          hostId={hostId}
          sessionId={sessionId}
          windowView={windowView}
          ownershipMode={ownershipMode}
          control={control}
          wasm={wasm}
          onFocusBlock={onFocusBlock}
          onResizeFit={onResizeFit}
          onResizeSplit={onResizeSplit}
          onCloseBlock={onCloseBlock}
        />
      </div>
      <div
        className={`split-divider ${isHoriz ? 'div-h' : 'div-v'}`}
        onPointerDown={startDrag}
        role="separator"
        aria-orientation={isHoriz ? 'vertical' : 'horizontal'}
      />
      <div style={{ flex: 1 - ratio, display: 'flex', minWidth: 0, minHeight: 0 }}>
        <LayoutTree
          node={after}
          layer={layer}
          hostId={hostId}
          sessionId={sessionId}
          windowView={windowView}
          ownershipMode={ownershipMode}
          control={control}
          wasm={wasm}
          onFocusBlock={onFocusBlock}
          onResizeFit={onResizeFit}
          onResizeSplit={onResizeSplit}
          onCloseBlock={onCloseBlock}
        />
      </div>
    </div>
  );
}

export function SplitStage(props: SplitStageProps) {
  const layers = props.windowView.layers ?? [];
  const tiled = layers.find((l) => l.kind === 'tiled') ?? layers[0];
  const floating = layers.filter((l) => l.kind === 'floating' && l.state !== 'minimized');
  const zoomedId = props.windowView.zoomed_block_id || props.windowView.tiled_zoomed_block_id;

  // If a tiled block is zoomed cleanly render just that leaf
  const renderLayerContent = (layer: LayerView) => {
    if (!layer.layout) return null;
    if (zoomedId && layer.blocks?.some((b) => b.block_id === zoomedId)) {
      const blk = layer.blocks.find((b) => b.block_id === zoomedId);
      return (
        <TerminalPane
          hostId={props.hostId}
          sessionId={props.sessionId}
          blockId={zoomedId}
          label={blk?.label}
          focused={true}
          ownershipMode={props.ownershipMode}
          control={props.control}
          wasm={props.wasm}
          onFocus={() => props.onFocusBlock(zoomedId)}
          onResizeFit={(cols, rows) => props.onResizeFit(zoomedId, cols, rows)}
          onCloseBlock={() => props.onCloseBlock(zoomedId)}
        />
      );
    }
    return <LayoutTree {...props} node={layer.layout} layer={layer} />;
  };

  return (
    <div className="split-stage" data-testid="split-stage">
      {tiled && <div className="tiled-layer">{renderLayerContent(tiled)}</div>}
      {floating.map((layer) => {
        const [x, y, w, h] = layer.bounds;
        return (
          <div
            key={layer.layer_id}
            className="floating-layer"
            style={{
              left: `${x * 100}%`,
              top: `${y * 100}%`,
              width: `${w * 100}%`,
              height: `${h * 100}%`,
            }}
          >
            {renderLayerContent(layer)}
          </div>
        );
      })}
    </div>
  );
}
