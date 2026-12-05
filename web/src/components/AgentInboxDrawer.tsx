import { AlertTriangle, Bell, CheckCircle2, Clock3, Loader2, X } from 'lucide-react';
import type { AttentionItem } from '../protocol/types';

export interface AgentInboxDrawerProps {
  open: boolean;
  items: AttentionItem[];
  onClose: () => void;
  onJump: (hostId: string, sessionId: string, blockId: string) => void;
}

function StateIcon({ state }: { state: string }) {
  switch (state) {
    case 'working':
      return <Loader2 size={15} className="spin state-working" />;
    case 'done':
      return <CheckCircle2 size={15} className="state-done" />;
    case 'blocked':
    case 'error':
      return <AlertTriangle size={15} className="state-error" />;
    default:
      return <Clock3 size={15} className="state-idle" />;
  }
}

export function AgentInboxDrawer({ open, items, onClose, onJump }: AgentInboxDrawerProps) {
  if (!open) return null;

  return (
    <aside className="drawer" data-testid="agent-inbox-drawer" aria-label="Agent Attention Inbox">
      <header className="drawer-header">
        <div className="drawer-title">
          <Bell size={16} />
          <span>Agent Attention Inbox (OSC 7501)</span>
        </div>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="Close inbox">
          <X size={16} />
        </button>
      </header>
      <div className="drawer-body">
        {items.length === 0 ? (
          <div className="empty-state">
            No active or completed OSC 7501 agent notifications yet across hosts.
          </div>
        ) : (
          items.map((item) => (
            <div key={item.key} className={`inbox-card state-border-${item.state}`}>
              <div className="inbox-top">
                <span className="inbox-host">{item.host_label || item.host_id}</span>
                <span className={`inbox-pill state-pill-${item.state}`}>
                  <StateIcon state={item.state} />
                  {item.state}
                </span>
              </div>
              <div className="inbox-meta">
                {item.app || 'terminal'} {item.title ? `· ${item.title}` : ''}
              </div>
              {item.msg && <div className="inbox-msg">{item.msg}</div>}
              <div className="inbox-actions">
                <code className="block-chip">{item.block_id.slice(0, 18)}</code>
                <button
                  type="button"
                  className="btn-sm btn-primary"
                  onClick={() => onJump(item.host_id, item.session_id, item.block_id)}
                >
                  Jump
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </aside>
  );
}
