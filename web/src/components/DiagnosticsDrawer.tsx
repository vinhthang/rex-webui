import { Activity, Trash2, X } from 'lucide-react';
import type { OwnershipMode } from '../protocol/ownership';
import type { DiagnosticEvent } from '../protocol/types';

export interface ServerInfo {
  version?: string;
  commit?: string;
  build_time?: string;
}

export interface DiagnosticsDrawerProps {
  open: boolean;
  hostId: string | null;
  sessionId: string | null;
  clientId: string | null;
  lastSeq: number;
  apiRevision?: number;
  ownershipMode: OwnershipMode;
  wasmReady: boolean;
  serverInfo?: ServerInfo | null;
  events: DiagnosticEvent[];
  onClear: () => void;
  onClose: () => void;
}

export function DiagnosticsDrawer({
  open,
  hostId,
  sessionId,
  clientId,
  lastSeq,
  apiRevision,
  ownershipMode,
  wasmReady,
  serverInfo,
  events,
  onClear,
  onClose,
}: DiagnosticsDrawerProps) {
  if (!open) return null;

  return (
    <aside className="drawer" data-testid="diagnostics-drawer" aria-label="Protocol Diagnostics">
      <div className="drawer-header">
        <div className="drawer-title">
          <Activity size={16} />
          <span>Diagnostics</span>
          <span className="badge">rev {apiRevision ?? 31}</span>
        </div>
        <div className="drawer-subactions">
          <button type="button" className="btn-xs" onClick={onClear} title="Clear event log">
            <Trash2 size={12} /> Clear
          </button>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close diagnostics">
            <X size={16} />
          </button>
        </div>
      </div>

      <div className="drawer-toolbar">
        {serverInfo && (
          <div className="diag-kv">
            <span>Build</span>
            <code>{[serverInfo.version, serverInfo.commit].filter(Boolean).join(' · ') || '-'}</code>
            {serverInfo.build_time && <time dateTime={serverInfo.build_time}>{serverInfo.build_time}</time>}
          </div>
        )}
        <div className="diag-kv">
          <span>Host</span>
          <code>{hostId || '-'}</code>
        </div>
        <div className="diag-kv">
          <span>Session</span>
          <code>{sessionId ? sessionId.slice(0, 20) : '-'}</code>
        </div>
        <div className="diag-kv">
          <span>Client / Seq</span>
          <code>
            {clientId ? clientId.slice(0, 14) : '-'} · seq {lastSeq}
          </code>
        </div>
        <div className="diag-kv">
          <span>Mode / WASM</span>
          <code>
            {ownershipMode} · {wasmReady ? 'ghostsnp ready' : 'loading'}
          </code>
        </div>
      </div>

      <div className="drawer-body diag-list">
        {events.length === 0 ? (
          <div className="empty-state">
            Control events appear here while this drawer is open. Background monitoring stays off by default.
          </div>
        ) : (
          events.map((ev, idx) => (
            <div key={`${ev.seq}-${ev.eventType}-${idx}`} className="diag-row">
              <div className="diag-row-top">
                <span className="inbox-pill">{ev.eventType}</span>
                <span className="inbox-meta">
                  #{ev.seq} · {ev.at}
                </span>
              </div>
              <div className="diag-summary">{ev.summary}</div>
            </div>
          ))
        )}
      </div>
    </aside>
  );
}
