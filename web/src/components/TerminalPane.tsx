import { useEffect, useRef, useState } from 'react';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { WebglAddon } from '@xterm/addon-webgl';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import {
  ArrowDown,
  ChevronDown,
  ChevronUp,
  Columns2,
  Maximize2,
  Minimize2,
  RotateCcw,
  Search,
  X,
} from 'lucide-react';
import type { RexControlClient } from '../protocol/controlClient';
import { RexTerminalDataStream } from '../protocol/dataStream';
import { cleanPasteText, mapKeyboardEventToClientKey } from '../protocol/keyMapper';
import { uploadRexFileBatch } from '../protocol/bytesTransfer';
import type { OwnershipMode } from '../protocol/ownership';
import {
  formatShortCwd,
  selectTrustedResumeCommand,
  toXtermTheme,
} from '../protocol/paneMetadata';
import type { SnapshotWasmCodec } from '../protocol/snapshotWasm';
import type { PaneMetadata } from '../protocol/types';
import { installPassiveQuerySinks } from '../protocol/vtInputFilter';

export interface TerminalPaneProps {
  hostId: string;
  sessionId: string;
  blockId: string;
  label?: string;
  focused: boolean;
  ownershipMode: OwnershipMode;
  control: RexControlClient;
  wasm: SnapshotWasmCodec;
  metadata?: PaneMetadata;
  fontSize?: number;
  canStash?: boolean;
  layerKind?: 'tiled' | 'floating';
  onFocus: () => void;
  onResizeFit: (cols: number, rows: number, cw?: number, ch?: number) => void;
  onCloseBlock?: () => void;
  onStashBlock?: () => void;
  onDockBlock?: () => void;
  onZoomBlock?: () => void;
  onRenameBlock?: (label: string) => void;
  onError?: (message: string) => void;
  compactMobile?: boolean;
  viewportHeight?: number;
  mobileRawMode?: boolean;
  externalSearchSignal?: number;
}

export function TerminalPane({
  hostId,
  sessionId,
  blockId,
  label,
  focused,
  ownershipMode,
  control,
  wasm,
  metadata,
  fontSize,
  canStash = false,
  layerKind = 'tiled',
  onFocus,
  onResizeFit,
  onCloseBlock,
  onStashBlock,
  onDockBlock,
  onZoomBlock,
  onRenameBlock,
  onError,
  compactMobile = false,
  viewportHeight,
  mobileRawMode = false,
  externalSearchSignal = 0,
}: TerminalPaneProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const searchAddonRef = useRef<SearchAddon | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const touchDragRef = useRef<{ lastY: number; remPx: number } | null>(null);
  const ownershipRef = useRef<OwnershipMode>(ownershipMode);
  const compactRef = useRef<boolean>(compactMobile);
  const rawModeRef = useRef<boolean>(mobileRawMode);
  const onResizeFitRef = useRef(onResizeFit);
  const [dropActive, setDropActive] = useState(false);
  const [streamStatus, setStreamStatus] = useState<'connecting' | 'live' | 'exited'>('connecting');
  const [hydrating, setHydrating] = useState(true);
  const [remoteDims, setRemoteDims] = useState<string>('');
  const [localMeta, setLocalMeta] = useState<PaneMetadata>({ ports: [], resumeRecords: [] });
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [editingLabel, setEditingLabel] = useState(false);
  const [draftLabel, setDraftLabel] = useState(label || '');
  const [isScrolledUp, setIsScrolledUp] = useState(false);

  ownershipRef.current = ownershipMode;
  compactRef.current = compactMobile;
  rawModeRef.current = mobileRawMode;
  onResizeFitRef.current = onResizeFit;

  useEffect(() => {
    setDraftLabel(label || '');
  }, [label]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    setHydrating(true);
    setStreamStatus('connecting');

    const initialFont = fontSize ?? (window.innerWidth < 900 ? 12 : 13);
    const term = new Terminal({
      cursorBlink: true,
      allowProposedApi: true,
      fontFamily: '"JetBrains Mono", "SF Mono", Menlo, Consolas, monospace',
      fontSize: initialFont,
      lineHeight: 1.18,
      scrollback: 10000,
      theme: {
        background: '#0d1117',
        foreground: '#e6edf3',
        cursor: '#58a6ff',
        selectionBackground: '#264f78',
      },
    });
    const fit = new FitAddon();
    const searchAddon = new SearchAddon();
    term.loadAddon(fit);
    term.loadAddon(searchAddon);
    term.loadAddon(new WebLinksAddon());
    term.open(el);

    let webgl: WebglAddon | null = null;
    if (!compactRef.current) {
      try {
        webgl = new WebglAddon();
        webgl.onContextLoss(() => {
          webgl?.dispose();
          webgl = null;
        });
        term.loadAddon(webgl);
      } catch {
        // xterm keeps its default renderer when WebGL is unavailable.
      }
    }

    // Consume all terminal queries silently on the browser side because Rex's server-side
    // libghostty already answered them locally on the PTY.
    const queryGuard = installPassiveQuerySinks(term);

    termRef.current = term;
    fitRef.current = fit;
    searchAddonRef.current = searchAddon;

    const notifyFit = () => {
      try {
        fit.fit();
      } catch {
        return;
      }
      if (term.cols > 0 && term.rows > 0) {
        onResizeFitRef.current(term.cols, term.rows);
      }
    };
    const fitRaf = requestAnimationFrame(notifyFit);

    const onDataDisp = term.onData((data) => {
      const cleaned = queryGuard.filterOnData(data);
      if (!cleaned) return;
      void control.terminalWrite(sessionId, blockId, cleaned);
    });
    term.attachCustomKeyEventHandler((ev) => {
      const mapped = mapKeyboardEventToClientKey(ev, { hasSelection: term.hasSelection() });
      if (mapped.kind === 'xterm') return true;
      if (mapped.kind === 'browser') return false;
      ev.preventDefault();
      if (ev.type === 'keydown') {
        void control.sendClientKey(sessionId, blockId, mapped.payload);
      }
      return false;
    });
    const onPasteCapture = (e: ClipboardEvent) => {
      const raw = e.clipboardData?.getData('text/plain') ?? '';
      e.preventDefault();
      e.stopPropagation();
      const cleaned = cleanPasteText(raw);
      if (cleaned) {
        void control.sendPaste(sessionId, blockId, cleaned);
      }
    };
    el.addEventListener('paste', onPasteCapture, true);
    const onScrollDisp = term.onScroll(() => {
      const active = term.buffer.active;
      setIsScrolledUp(active.viewportY < active.baseY);
    });

    // Hydrate process, ports, and agent resume metadata on mount
    let alive = true;
    void Promise.allSettled([
      control.terminalProcess(sessionId, blockId),
      control.terminalPorts(sessionId, blockId),
      control.programResumeRecords(sessionId, blockId),
    ]).then(([procRes, portsRes, resumeRes]) => {
      if (!alive) return;
      setLocalMeta((prev) => ({
        ...prev,
        ...(procRes.status === 'fulfilled'
          ? {
              foregroundName: procRes.value.foreground?.name ?? procRes.value.child?.name ?? prev.foregroundName,
              cwd: procRes.value.foreground?.cwd ?? procRes.value.child?.cwd ?? prev.cwd,
              home: procRes.value.home ?? prev.home,
            }
          : {}),
        ports: portsRes.status === 'fulfilled' ? portsRes.value.ports ?? [] : prev.ports,
        resumeRecords: resumeRes.status === 'fulfilled' ? resumeRes.value.records ?? [] : prev.resumeRecords,
      }));
    });

    const wsBase = `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}`;
    const dataUrl = `${wsBase}/api/hosts/${encodeURIComponent(hostId)}/data`;
    let hydrationRaf: number | undefined;
    const markLive = () => {
      setHydrating(false);
      setStreamStatus((status) => (status === 'exited' ? 'exited' : 'live'));
    };
    const markExited = () => {
      setHydrating(false);
      setStreamStatus('exited');
    };

    const stream = new RexTerminalDataStream({
      url: dataUrl,
      wasm,
      fetchTicket: async () => {
        const res = await control.dataConnect(sessionId, blockId, 'terminal', 'rex.data.terminal.v1');
        return res.ticket;
      },
      fetchInitialVt: () => control.terminalFormatVt(sessionId, blockId),
      onVtData: (bytes) => {
        markLive();
        term.write(bytes);
      },
      onHydrated: () => {
        markLive();
        hydrationRaf = requestAnimationFrame(() => {
          const terminal = termRef.current;
          if (!terminal) return;
          fitRef.current?.fit();
          terminal.refresh(0, Math.max(0, terminal.rows - 1));
          if (ownershipRef.current === 'owner') {
            onResizeFitRef.current(terminal.cols, terminal.rows);
          }
        });
      },
      onApc: (msg) => {
        if (msg.type === 'resize' && typeof msg.cols === 'number' && typeof msg.rows === 'number') {
          setRemoteDims(`${msg.cols}×${msg.rows}`);
          if (ownershipRef.current === 'observer') {
            term.resize(msg.cols, msg.rows);
          }
        } else if (msg.type === 'theme') {
          const nextTheme = toXtermTheme(msg as {
            foreground?: string;
            background?: string;
            cursor?: string;
            palette?: string[];
          });
          if (Object.keys(nextTheme).length > 0) {
            term.options.theme = { ...term.options.theme, ...nextTheme };
          }
        } else if (msg.type === 'child_exited') {
          markExited();
        }
      },
      onClosedForever: markExited,
    });
    stream.start();

    const ro = new ResizeObserver(() => {
      if (ownershipRef.current === 'owner') {
        notifyFit();
      }
    });
    ro.observe(el);

    return () => {
      alive = false;
      cancelAnimationFrame(fitRaf);
      if (hydrationRaf !== undefined) cancelAnimationFrame(hydrationRaf);
      el.removeEventListener('paste', onPasteCapture, true);
      ro.disconnect();
      onScrollDisp.dispose();
      onDataDisp.dispose();
      queryGuard.dispose();
      stream.stop();
      searchAddon.dispose();
      webgl?.dispose();
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
      searchAddonRef.current = null;
    };
  }, [hostId, sessionId, blockId, control, wasm]);

  useEffect(() => {
    const term = termRef.current;
    if (!term || typeof fontSize !== 'number') return;
    if (term.options.fontSize !== fontSize) {
      term.options.fontSize = fontSize;
      if (ownershipRef.current === 'owner' && fitRef.current) {
        try {
          fitRef.current.fit();
          onResizeFitRef.current(term.cols, term.rows);
        } catch {
          // Ignore transient fit failure during unmount
        }
      }
    }
  }, [fontSize]);

  useEffect(() => {
    if (ownershipMode === 'owner' && fitRef.current && termRef.current) {
      try {
        fitRef.current.fit();
        onResizeFitRef.current(termRef.current.cols, termRef.current.rows);
      } catch {
        // Ignore transient unmounted size
      }
    }
    if (focused && (!compactRef.current || rawModeRef.current)) {
      termRef.current?.focus();
    }
  }, [ownershipMode, focused, mobileRawMode]);

  useEffect(() => {
    if (ownershipRef.current !== 'owner' || !fitRef.current || !termRef.current) return;
    const raf = requestAnimationFrame(() => {
      const t = termRef.current;
      const f = fitRef.current;
      if (!t || !f) return;
      try {
        f.fit();
        t.scrollToBottom();
        if (t.cols > 0 && t.rows > 0) {
          onResizeFitRef.current(t.cols, t.rows);
        }
      } catch {
        // Ignore transient resize failure
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [viewportHeight]);

  useEffect(() => {
    if (externalSearchSignal > 0) {
      setSearchOpen((v) => !v);
    }
  }, [externalSearchSignal]);

  useEffect(() => {
    if (searchOpen) {
      queueMicrotask(() => searchInputRef.current?.focus());
    } else {
      searchAddonRef.current?.clearDecorations();
    }
  }, [searchOpen]);

  const effectiveMeta: PaneMetadata = {
    foregroundName: metadata?.foregroundName ?? localMeta.foregroundName,
    cwd: metadata?.cwd ?? localMeta.cwd,
    home: metadata?.home ?? localMeta.home,
    title: metadata?.title ?? localMeta.title,
    ports: metadata?.ports?.length ? metadata.ports : localMeta.ports,
    resumeRecords: metadata?.resumeRecords?.length ? metadata.resumeRecords : localMeta.resumeRecords,
  };

  const shortCwd = formatShortCwd(effectiveMeta.cwd, effectiveMeta.home);
  const procCwdLabel = [effectiveMeta.foregroundName, shortCwd].filter(Boolean).join(' · ');
  const resumeChoice = selectTrustedResumeCommand(effectiveMeta.resumeRecords, effectiveMeta.foregroundName);

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setDropActive(false);
    const files = e.dataTransfer.files;
    if (!files || files.length === 0) return;

    try {
      const wsBase = `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}`;
      const dataUrl = `${wsBase}/api/hosts/${encodeURIComponent(hostId)}/data`;
      const batch = crypto.randomUUID();
      const items: Array<{ file: File; ticket: string }> = [];
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        const res = await control.uploadBegin(sessionId, blockId, {
          ref: `upload:${crypto.randomUUID()}`,
          name: f.name,
          size: f.size,
          batch,
          index: i,
          count: files.length,
        });
        items.push({ file: f, ticket: res.ticket });
      }
      await uploadRexFileBatch({ wsUrl: dataUrl, files: items });
    } catch (err) {
      onError?.(`File upload failed: ${(err as Error).message}`);
    }
  };

  const commitLabel = () => {
    setEditingLabel(false);
    const trimmed = draftLabel.trim();
    if (trimmed && trimmed !== (label || '') && onRenameBlock) {
      onRenameBlock(trimmed);
    }
  };

  return (
    <div
      className={`terminal-pane ${focused ? 'focused' : ''} ${compactMobile ? 'compact-mobile' : ''}`}
      data-testid={`terminal-pane-${blockId}`}
      onMouseDown={(e) => {
        if (compactMobile && !mobileRawMode && !searchOpen) {
          e.preventDefault();
        }
        onFocus();
        if (!searchOpen && !editingLabel && (!compactMobile || mobileRawMode)) {
          termRef.current?.focus();
        }
      }}
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
          e.preventDefault();
          e.stopPropagation();
          setSearchOpen(true);
        }
      }}
      onDragOver={(e) => {
        e.preventDefault();
        setDropActive(true);
      }}
      onDragLeave={() => setDropActive(false)}
      onDrop={(e) => void handleDrop(e)}
    >
      {!compactMobile && (
      <div className="pane-header">
        <span className="pane-title">
          <span className={`dot dot-${streamStatus}`} />
          {editingLabel ? (
            <input
              type="text"
              className="inline-rename-input"
              value={draftLabel}
              autoFocus
              onChange={(e) => setDraftLabel(e.target.value)}
              onBlur={commitLabel}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitLabel();
                if (e.key === 'Escape') {
                  setDraftLabel(label || '');
                  setEditingLabel(false);
                }
              }}
              onClick={(e) => e.stopPropagation()}
            />
          ) : (
            <span
              className="pane-label-text"
              title={onRenameBlock ? 'Double-click to rename pane' : undefined}
              onDoubleClick={(e) => {
                if (!onRenameBlock) return;
                e.stopPropagation();
                setEditingLabel(true);
              }}
            >
              {label || blockId.slice(0, 14)}
            </span>
          )}
          {procCwdLabel ? (
            <span className="pane-proc" data-testid="pane-proc-cwd" title={effectiveMeta.title || effectiveMeta.cwd}>
              {procCwdLabel}
            </span>
          ) : null}
          {remoteDims ? <span className="pane-dims">{remoteDims}</span> : null}
        </span>

        <div className="pane-meta">
          {effectiveMeta.ports.slice(0, 3).map((p) => (
            <span key={`${p.port}-${p.protocol ?? 'tcp'}`} className="port-pill" title={`${p.protocol ?? 'tcp'} listening port`}>
              :{p.port}
            </span>
          ))}
          {resumeChoice && (
            <button
              type="button"
              className="resume-chip"
              data-testid="pane-resume-btn"
              title={`Run: ${resumeChoice.commandLine}`}
              onClick={(e) => {
                e.stopPropagation();
                void control.terminalWrite(sessionId, blockId, `${resumeChoice.commandLine}\r`);
                termRef.current?.focus();
              }}
            >
              <RotateCcw size={11} />
              <span>Resume {resumeChoice.label}</span>
            </button>
          )}
          {ownershipMode === 'observer' && <span className="mode-badge observer">observer</span>}
          <button
            type="button"
            className="pane-icon-btn"
            title="Find in scrollback (Ctrl/Cmd+F)"
            aria-label="Search terminal"
            onClick={(e) => {
              e.stopPropagation();
              setSearchOpen((v) => !v);
            }}
          >
            <Search size={12} />
          </button>
          {layerKind === 'floating' && onDockBlock && (
            <button
              type="button"
              className="pane-icon-btn"
              title="Dock back into split layout"
              aria-label="Dock pane"
              onClick={(e) => {
                e.stopPropagation();
                onDockBlock();
              }}
            >
              <Columns2 size={12} />
            </button>
          )}
          {canStash && onStashBlock && (
            <button
              type="button"
              className="pane-icon-btn"
              data-testid="pane-stash-btn"
              title="Stash / minimize pane into tray"
              aria-label="Stash pane"
              onClick={(e) => {
                e.stopPropagation();
                onStashBlock();
              }}
            >
              <Minimize2 size={12} />
            </button>
          )}
          {onZoomBlock && (
            <button
              type="button"
              className="pane-icon-btn"
              title="Zoom / unzoom pane"
              aria-label="Zoom pane"
              onClick={(e) => {
                e.stopPropagation();
                onZoomBlock();
              }}
            >
              <Maximize2 size={12} />
            </button>
          )}
          {onCloseBlock && (
            <button
              type="button"
              className="pane-close"
              title="Close pane"
              onClick={(e) => {
                e.stopPropagation();
                onCloseBlock();
              }}
            >
              ×
            </button>
          )}
        </div>
      </div>
      )}

      {searchOpen && (
        <div className="pane-search-bar" onClick={(e) => e.stopPropagation()}>
          <input
            ref={searchInputRef}
            type="text"
            className="path-input"
            placeholder="Find in terminal..."
            value={searchQuery}
            onChange={(e) => {
              const q = e.target.value;
              setSearchQuery(q);
              if (q) searchAddonRef.current?.findNext(q, { incremental: true });
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && searchQuery) {
                e.preventDefault();
                if (e.shiftKey) {
                  searchAddonRef.current?.findPrevious(searchQuery);
                } else {
                  searchAddonRef.current?.findNext(searchQuery);
                }
              } else if (e.key === 'Escape') {
                setSearchOpen(false);
                if (!compactMobile || mobileRawMode) termRef.current?.focus();
              }
            }}
          />
          <button
            type="button"
            className="btn-xs"
            aria-label="Previous match"
            onClick={() => searchQuery && searchAddonRef.current?.findPrevious(searchQuery)}
          >
            <ChevronUp size={13} />
          </button>
          <button
            type="button"
            className="btn-xs"
            aria-label="Next match"
            onClick={() => searchQuery && searchAddonRef.current?.findNext(searchQuery)}
          >
            <ChevronDown size={13} />
          </button>
          <button
            type="button"
            className="btn-xs"
            aria-label="Close find bar"
            onClick={() => {
              setSearchOpen(false);
              if (!compactMobile || mobileRawMode) termRef.current?.focus();
            }}
          >
            <X size={13} />
          </button>
        </div>
      )}

      <div
        ref={containerRef}
        className={`xterm-mount ${ownershipMode === 'observer' ? 'observer-scroll' : ''}`}
        onTouchStart={(e) => {
          if (e.touches.length === 1) {
            touchDragRef.current = { lastY: e.touches[0].clientY, remPx: 0 };
          }
        }}
        onTouchMove={(e) => {
          const st = touchDragRef.current;
          const term = termRef.current;
          if (!st || !term || e.touches.length !== 1) return;
          const curY = e.touches[0].clientY;
          const dy = curY - st.lastY;
          st.lastY = curY;
          const total = st.remPx + dy;
          const stepPx = 14;
          const lines = Math.trunc(total / stepPx);
          st.remPx = total - lines * stepPx;
          if (lines !== 0) {
            if (term.buffer.active.type === 'alternate') {
              const keySeq = lines > 0 ? '\x1b[A' : '\x1b[B';
              void control.terminalWrite(sessionId, blockId, keySeq.repeat(Math.min(6, Math.abs(lines))));
            } else {
              term.scrollLines(-lines);
            }
          }
        }}
        onTouchEnd={() => {
          touchDragRef.current = null;
        }}
      />
      {hydrating && streamStatus === 'connecting' && (
        <div className="pane-hydrating-pill" data-testid="pane-hydrating-indicator" role="status">
          Syncing terminal…
        </div>
      )}
      {isScrolledUp && (
        <button
          type="button"
          className="scroll-bottom-pill"
          onClick={(e) => {
            e.stopPropagation();
            termRef.current?.scrollToBottom();
            setIsScrolledUp(false);
          }}
        >
          <ArrowDown size={12} /> Latest
        </button>
      )}
      {dropActive && <div className="drop-overlay">Drop files to upload & paste paths</div>}
    </div>
  );
}
