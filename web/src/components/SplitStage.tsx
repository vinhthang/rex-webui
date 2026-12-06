import { useRef } from 'react';
import type { RexControlClient } from '../protocol/controlClient';
import type { OwnershipMode } from '../protocol/ownership';
import type { SnapshotWasmCodec } from '../protocol/snapshotWasm';
import type { LayerView, LayoutNode, PaneMetadata, WindowView } from '../protocol/types';
import { TerminalPane } from './TerminalPane';

export interface SplitStageProps {
  hostId: string;
  sessionId: string;
  windowView: WindowView;
  ownershipMode: OwnershipMode;
  control: RexControlClient;
  wasm: SnapshotWasmCodec;
  fontSize?: number;
  paneMetaMap?: Record<string, PaneMetadata>;
  onFocusBlock: (blockId: string) => void;
  onResizeFit: (blockId: string, cols: number, rows: number) => void;
  onResizeSplit: (direction: 'horizontal' | 'vertical', beforeId: string, afterId: string, ratio: number) => void;
  onCloseBlock: (blockId: string) => void;
  onStashBlock?: (blockId: string, layerKind: 'tiled' | 'floating', layerId: string) => void;
  onDockBlock?: (blockId: string, anchorBlockId: string) => void;
  onZoomBlock?: (blockId: string) => void;
  onRenameBlock?: (blockId: string, label: string) => void;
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
  canStash,
  anchorTiledBlockId,
  ...stageProps
}: {
  node: LayoutNode;
  layer: LayerView;
  canStash: boolean;
  anchorTiledBlockId: string | null;
} & SplitStageProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const {
    hostId,
    sessionId,
    windowView,
    ownershipMode,
    control,
    wasm,
    fontSize,
    paneMetaMap,
    onFocusBlock,
    onResizeFit,
    onResizeSplit,
    onCloseBlock,
    onStashBlock,
    onDockBlock,
    onZoomBlock,
    onRenameBlock,
  } = stageProps;

  if (node.block_id) {
    const bid = node.block_id;
    const blk = layer.blocks?.find((b) => b.block_id === bid);
    const zoomedId = windowView.zoomed_block_id || windowView.tiled_zoomed_block_id;
    const isHiddenByZoom = Boolean(zoomedId && zoomedId !== bid && layer.kind === 'tiled');
    if (isHiddenByZoom) return null;

    return (
      <div className="layout-leaf" style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
        <TerminalPane
          key={`${hostId}-${sessionId}-${bid}`}
          hostId={hostId}
          sessionId={sessionId}
          blockId={bid}
          label={blk?.label}
          focused={windowView.focused_block_id === bid}
          ownershipMode={ownershipMode}
          control={control}
          wasm={wasm}
          fontSize={fontSize}
          metadata={paneMetaMap?.[bid]}
          canStash={canStash}
          layerKind={layer.kind}
          onFocus={() => onFocusBlock(bid)}
          onResizeFit={(cols, rows) => onResizeFit(bid, cols, rows)}
          onCloseBlock={() => onCloseBlock(bid)}
          onStashBlock={onStashBlock ? () => onStashBlock(bid, layer.kind, layer.layer_id) : undefined}
          onDockBlock={
            layer.kind === 'floating' && anchorTiledBlockId && anchorTiledBlockId !== bid && onDockBlock
              ? () => onDockBlock(bid, anchorTiledBlockId)
              : undefined
          }
          onZoomBlock={onZoomBlock ? () => onZoomBlock(bid) : undefined}
          onRenameBlock={onRenameBlock ? (nextLabel) => onRenameBlock(bid, nextLabel) : undefined}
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
          {...stageProps}
          node={before}
          layer={layer}
          canStash={canStash}
          anchorTiledBlockId={anchorTiledBlockId}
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
          {...stageProps}
          node={after}
          layer={layer}
          canStash={canStash}
          anchorTiledBlockId={anchorTiledBlockId}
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

  let visibleBlockCount = 0;
  for (const layer of layers) {
    if (layer.kind === 'floating' && layer.state === 'minimized') continue;
    visibleBlockCount += layer.blocks?.length ?? 0;
  }
  const canStash = visibleBlockCount > 1;
  const anchorTiledBlockId = tiled?.blocks?.[0]?.block_id ?? null;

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
          fontSize={props.fontSize}
          metadata={props.paneMetaMap?.[zoomedId]}
          canStash={canStash}
          layerKind={layer.kind}
          onFocus={() => props.onFocusBlock(zoomedId)}
          onResizeFit={(cols, rows) => props.onResizeFit(zoomedId, cols, rows)}
          onCloseBlock={() => props.onCloseBlock(zoomedId)}
          onStashBlock={
            props.onStashBlock ? () => props.onStashBlock!(zoomedId, layer.kind, layer.layer_id) : undefined
          }
          onZoomBlock={props.onZoomBlock ? () => props.onZoomBlock!(zoomedId) : undefined}
          onRenameBlock={
            props.onRenameBlock ? (nextLabel) => props.onRenameBlock!(zoomedId, nextLabel) : undefined
          }
        />
      );
    }
    return (
      <LayoutTree
        {...props}
        node={layer.layout}
        layer={layer}
        canStash={canStash}
        anchorTiledBlockId={anchorTiledBlockId}
      />
    );
  };

  return (
    <div className="split-stage" data-testid="split-stage">
      {tiled && tiled.layout && <div className="tiled-layer">{renderLayerContent(tiled)}</div>}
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
