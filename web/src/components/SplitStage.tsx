import { useEffect, useRef } from 'react';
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
  onError?: (message: string) => void;
  compactMobile?: boolean;
  viewportHeight?: number;
  mobileRawMode?: boolean;
  externalSearchSignal?: number;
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

function subtreeHasBlock(node: LayoutNode | null | undefined, targetId: string): boolean {
  if (!node) return false;
  if (node.block_id) return node.block_id === targetId;
  if (node.split) return subtreeHasBlock(node.split.before, targetId) || subtreeHasBlock(node.split.after, targetId);
  return false;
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
  const dragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
    };
  }, []);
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
    onError,
  } = stageProps;

  if (node.block_id) {
    const bid = node.block_id;
    const blk = layer.blocks?.find((b) => b.block_id === bid);
    const zoomedId = windowView.zoomed_block_id || windowView.tiled_zoomed_block_id;
    const layerHasZoom = Boolean(zoomedId && layer.blocks?.some((b) => b.block_id === zoomedId));
    const hiddenByZoom = layerHasZoom && zoomedId !== bid;

    return (
      <div
        className="layout-leaf"
        style={{ flex: 1, minWidth: 0, minHeight: 0, display: hiddenByZoom ? 'none' : undefined }}
      >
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
          onError={onError}
        />
      </div>
    );
  }

  if (!node.split) return null;
  const { direction, ratio, before, after } = node.split;
  const isHoriz = direction === 'horizontal';
  const zoomedId = windowView.zoomed_block_id || windowView.tiled_zoomed_block_id;
  const layerHasZoom = Boolean(zoomedId && layer.blocks?.some((b) => b.block_id === zoomedId));
  const beforeHasZoom = Boolean(layerHasZoom && zoomedId && subtreeHasBlock(before, zoomedId));
  const afterHasZoom = Boolean(layerHasZoom && zoomedId && subtreeHasBlock(after, zoomedId));

  const startDrag = (e: React.PointerEvent) => {
    e.preventDefault();
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const beforeId = lastBlockId(before);
    const afterId = firstBlockId(after);
    if (!beforeId || !afterId) return;

    dragCleanupRef.current?.();
    let dragRaf: number | null = null;
    let pendingRatio: number | null = null;

    const onMove = (mv: PointerEvent) => {
      const next = isHoriz
        ? (mv.clientX - rect.left) / Math.max(1, rect.width)
        : (mv.clientY - rect.top) / Math.max(1, rect.height);
      pendingRatio = Math.min(0.85, Math.max(0.15, next));
      if (dragRaf === null) {
        dragRaf = requestAnimationFrame(() => {
          dragRaf = null;
          if (pendingRatio !== null) {
            const r = pendingRatio;
            pendingRatio = null;
            onResizeSplit(direction, beforeId, afterId, r);
          }
        });
      }
    };
    const cleanup = () => {
      if (dragRaf !== null) {
        cancelAnimationFrame(dragRaf);
        dragRaf = null;
      }
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', cleanup);
      window.removeEventListener('pointercancel', cleanup);
      if (dragCleanupRef.current === cleanup) {
        dragCleanupRef.current = null;
      }
    };
    dragCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', cleanup);
    window.addEventListener('pointercancel', cleanup);
  };

  return (
    <div
      ref={containerRef}
      className={`split-container ${isHoriz ? 'split-h' : 'split-v'}`}
      style={{ display: 'flex', flexDirection: isHoriz ? 'row' : 'column', flex: 1, minWidth: 0, minHeight: 0 }}
    >
      <div
        style={{
          flex: layerHasZoom ? (beforeHasZoom ? 1 : 0) : ratio,
          display: !layerHasZoom || beforeHasZoom ? 'flex' : 'none',
          minWidth: 0,
          minHeight: 0,
        }}
      >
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
        style={layerHasZoom ? { display: 'none' } : undefined}
        onPointerDown={startDrag}
        role="separator"
        aria-orientation={isHoriz ? 'vertical' : 'horizontal'}
      />
      <div
        style={{
          flex: layerHasZoom ? (afterHasZoom ? 1 : 0) : 1 - ratio,
          display: !layerHasZoom || afterHasZoom ? 'flex' : 'none',
          minWidth: 0,
          minHeight: 0,
        }}
      >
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

  let visibleBlockCount = 0;
  const visibleBlocks: Array<{ blockId: string; label?: string; layerKind: 'tiled' | 'floating' }> = [];
  for (const layer of layers) {
    if (layer.kind === 'floating' && layer.state === 'minimized') continue;
    for (const blk of layer.blocks ?? []) {
      visibleBlockCount++;
      if (blk.block_id) {
        visibleBlocks.push({ blockId: blk.block_id, label: blk.label, layerKind: layer.kind });
      }
    }
  }
  const canStash = visibleBlockCount > 1;
  const anchorTiledBlockId = tiled?.blocks?.[0]?.block_id ?? null;

  if (props.compactMobile && visibleBlocks.length > 0) {
    const activeBid =
      (props.windowView.focused_block_id && visibleBlocks.some((b) => b.blockId === props.windowView.focused_block_id)
        ? props.windowView.focused_block_id
        : visibleBlocks[0].blockId);
    const activeMeta = visibleBlocks.find((b) => b.blockId === activeBid) ?? visibleBlocks[0];
    return (
      <div className="split-stage split-stage-mobile" data-testid="split-stage">
        <div className="tiled-layer mobile-fullbleed">
          <TerminalPane
            key={`${props.hostId}-${props.sessionId}-${activeBid}`}
            hostId={props.hostId}
            sessionId={props.sessionId}
            blockId={activeBid}
            label={activeMeta.label}
            focused={true}
            ownershipMode={props.ownershipMode}
            control={props.control}
            wasm={props.wasm}
            fontSize={props.fontSize}
            metadata={props.paneMetaMap?.[activeBid]}
            canStash={canStash}
            layerKind={activeMeta.layerKind}
            compactMobile={true}
            viewportHeight={props.viewportHeight}
            mobileRawMode={props.mobileRawMode}
            externalSearchSignal={props.externalSearchSignal}
            onError={props.onError}
            onFocus={() => props.onFocusBlock(activeBid)}
            onResizeFit={(cols, rows) => props.onResizeFit(activeBid, cols, rows)}
          />
        </div>
      </div>
    );
  }

  const renderLayerContent = (layer: LayerView) => {
    if (!layer.layout) return null;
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
