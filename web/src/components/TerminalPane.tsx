import { useEffect, useRef, useState } from 'react';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { WebglAddon } from '@xterm/addon-webgl';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import type { RexControlClient } from '../protocol/controlClient';
import { RexTerminalDataStream } from '../protocol/dataStream';
import { uploadRexFileBatch } from '../protocol/bytesTransfer';
import type { OwnershipMode } from '../protocol/ownership';
import type { SnapshotWasmCodec } from '../protocol/snapshotWasm';

export interface TerminalPaneProps {
  hostId: string;
  sessionId: string;
  blockId: string;
  label?: string;
  focused: boolean;
  ownershipMode: OwnershipMode;
  control: RexControlClient;
  wasm: SnapshotWasmCodec;
  onFocus: () => void;
  onResizeFit: (cols: number, rows: number, cw?: number, ch?: number) => void;
  onCloseBlock?: () => void;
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
  onFocus,
  onResizeFit,
  onCloseBlock,
}: TerminalPaneProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const ownershipRef = useRef<OwnershipMode>(ownershipMode);
  const [dropActive, setDropActive] = useState(false);
  const [streamStatus, setStreamStatus] = useState<'connecting' | 'live' | 'exited'>('connecting');
  const [remoteDims, setRemoteDims] = useState<string>('');

  ownershipRef.current = ownershipMode;

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const term = new Terminal({
      cursorBlink: true,
      allowProposedApi: true,
      fontFamily: '"JetBrains Mono", "SF Mono", Menlo, Consolas, monospace',
      fontSize: window.innerWidth < 900 ? 12 : 13,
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
    term.loadAddon(fit);
    term.loadAddon(new WebLinksAddon());
    term.open(el);

    let webgl: WebglAddon | null = null;
    try {
      webgl = new WebglAddon();
      webgl.onContextLoss(() => {
        webgl?.dispose();
        webgl = null;
      });
      term.loadAddon(webgl);
    } catch {
      // Fallback transparently to DOM/Canvas renderer
    }

    termRef.current = term;
    fitRef.current = fit;

    const notifyFit = () => {
      try {
        fit.fit();
      } catch {
        return;
      }
      if (term.cols > 0 && term.rows > 0) {
        onResizeFit(term.cols, term.rows);
      }
    };
    requestAnimationFrame(notifyFit);

    const onDataDisp = term.onData((data) => {
      void control.terminalWrite(sessionId, blockId, data);
    });

    const wsBase = `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}`;
    const dataUrl = `${wsBase}/api/hosts/${encodeURIComponent(hostId)}/data`;

    const stream = new RexTerminalDataStream({
      url: dataUrl,
      wasm,
      fetchTicket: async () => {
        const res = await control.dataConnect(sessionId, blockId, 'terminal', 'rex.data.terminal.v1');
        return res.ticket;
      },
      fetchInitialVt: () => control.terminalFormatVt(sessionId, blockId),
      onVtData: (bytes) => {
        setStreamStatus('live');
        term.write(bytes);
      },
      onApc: (msg) => {
        if (msg.type === 'resize' && typeof msg.cols === 'number' && typeof msg.rows === 'number') {
          setRemoteDims(`${msg.cols}×${msg.rows}`);
          if (ownershipRef.current === 'observer') {
            term.resize(msg.cols, msg.rows);
          }
        } else if (msg.type === 'child_exited') {
          setStreamStatus('exited');
        }
      },
      onClosedForever: () => {
        setStreamStatus('exited');
      },
    });
    stream.start();

    const ro = new ResizeObserver(() => {
      if (ownershipRef.current === 'owner') {
        notifyFit();
      }
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      onDataDisp.dispose();
      stream.stop();
      webgl?.dispose();
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
  }, [hostId, sessionId, blockId, control, wasm]);

  useEffect(() => {
    if (ownershipMode === 'owner' && fitRef.current && termRef.current) {
      try {
        fitRef.current.fit();
        onResizeFit(termRef.current.cols, termRef.current.rows);
      } catch {
        // Ignore transient unmounted size
      }
    }
    if (focused) {
      termRef.current?.focus();
    }
  }, [ownershipMode, focused]);

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setDropActive(false);
    const files = e.dataTransfer.files;
    if (!files || files.length === 0) return;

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
  };

  return (
    <div
      className={`terminal-pane ${focused ? 'focused' : ''}`}
      data-testid={`terminal-pane-${blockId}`}
      onMouseDown={() => {
        onFocus();
        termRef.current?.focus();
      }}
      onDragOver={(e) => {
        e.preventDefault();
        setDropActive(true);
      }}
      onDragLeave={() => setDropActive(false)}
      onDrop={(e) => void handleDrop(e)}
    >
      <div className="pane-header">
        <span className="pane-title">
          <span className={`dot dot-${streamStatus}`} />
          {label || blockId.slice(0, 14)}
          {remoteDims ? <span className="pane-dims">{remoteDims}</span> : null}
        </span>
        <div className="pane-meta">
          <span className={`mode-badge ${ownershipMode}`}>{ownershipMode}</span>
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
      <div ref={containerRef} className="xterm-mount" />
      {dropActive && <div className="drop-overlay">Drop files to upload & paste paths</div>}
    </div>
  );
}
