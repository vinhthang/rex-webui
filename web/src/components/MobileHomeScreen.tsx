import { useState } from 'react';
import {
  Activity,
  Bell,
  ChevronRight,
  Plus,
  Server,
  Terminal as TerminalIcon,
} from 'lucide-react';
import type { AttentionItem, HostSummary, SessionSummary } from '../protocol/types';
import { usePwaInstall } from '../hooks/usePwaInstall';
import { InstallAppButton, InstallAppModal } from './InstallAppModal';
import { SessionDeleteControl } from './SessionDeleteControl';

export interface MobileHomeScreenProps {
  hosts: HostSummary[];
  selectedHostId: string | null;
  activeSessionId: string | null;
  liveSessions: SessionSummary[];
  liveSessionsReady?: boolean;
  attention: AttentionItem[];
  unreadAttentionCount: number;
  onOpenSession: (hostId: string, sessionId: string) => void;
  onCreateSession: (hostId: string, label?: string) => void | Promise<void>;
  onDestroySession?: (sessionId: string, hostId: string) => Promise<void>;
  onOpenInbox: () => void;
  onOpenDiagnostics: () => void;
  onJumpAttention: (hostId: string, sessionId: string, blockId: string) => void;
}

export function MobileHomeScreen({
  hosts,
  selectedHostId,
  activeSessionId,
  liveSessions,
  liveSessionsReady = liveSessions.length > 0,
  attention,
  unreadAttentionCount,
  onOpenSession,
  onCreateSession,
  onDestroySession,
  onOpenInbox,
  onOpenDiagnostics,
  onJumpAttention,
}: MobileHomeScreenProps) {
  const [newLabelByHost, setNewLabelByHost] = useState<Record<string, string>>({});
  const onlineCount = hosts.filter((h) => h.status === 'online').length;
  const install = usePwaInstall();

  return (
    <div className="mobile-home" data-testid="mobile-home-screen">
      <header className="mobile-home-header">
        <div className="brand">
          <TerminalIcon size={17} />
          <span>REX</span>
          <span className="brand-tag">MOBILE</span>
        </div>
        <div className="mobile-home-header-actions">
          <InstallAppButton install={install} />
          <span className="host-pill status-online">
            {onlineCount}/{hosts.length} online
          </span>
          <button
            type="button"
            className="btn-sm"
            data-testid="inbox-toggle"
            onClick={onOpenInbox}
          >
            <Bell size={14} />
            {unreadAttentionCount > 0 && <span className="badge">{unreadAttentionCount}</span>}
          </button>
          <button
            type="button"
            className="btn-sm"
            data-testid="diagnostics-toggle"
            aria-label="Diagnostics"
            onClick={onOpenDiagnostics}
          >
            <Activity size={14} />
          </button>
        </div>
      </header>

      <div className="mobile-home-body">
        {attention.length > 0 && (
          <section className="mobile-section">
            <div className="mobile-section-title">Active Agents & Alerts</div>
            <div className="mobile-card-stack">
              {attention.slice(0, 4).map((item) => (
                <button
                  key={item.key}
                  type="button"
                  className="mobile-attention-card"
                  onClick={() => onJumpAttention(item.host_id, item.session_id, item.block_id)}
                >
                  <div className="mobile-attention-top">
                    <span className={`inbox-pill state-${item.state}`}>{item.state}</span>
                    <span className="inbox-host">{item.host_label || item.host_id}</span>
                    <span className="inbox-meta">{item.app || item.kind || 'agent'}</span>
                  </div>
                  <div className="mobile-attention-msg">{item.msg || item.title || 'Needs attention'}</div>
                </button>
              ))}
            </div>
          </section>
        )}

        <section className="mobile-section">
          <div className="mobile-section-title">Hosts & Sessions</div>
          {hosts.length === 0 ? (
            <div className="empty-state">Connecting to Rex hosts...</div>
          ) : (
            hosts.map((host) => {
              const hostSessions =
                host.id === selectedHostId && liveSessionsReady
                  ? liveSessions
                  : host.sessions ?? [];
              const draft = newLabelByHost[host.id] ?? '';

              return (
                <div key={host.id} className="mobile-host-card" data-testid={`mobile-host-${host.id}`}>
                  <div className="mobile-host-head">
                    <div className="mobile-host-id">
                      <span className={`dot dot-${host.status}`} />
                      <Server size={15} />
                      <strong>{host.label || host.id}</strong>
                      {host.arch && <span className="mobile-arch">{host.arch}</span>}
                    </div>
                    <span className="nav-meta">
                      {host.status === 'online' ? `${hostSessions.length} sessions` : host.status}
                    </span>
                  </div>

                  <div className="mobile-session-list">
                    {hostSessions.length === 0 ? (
                      <div data-testid="no-sessions-state">
                        <button
                          type="button"
                          className="mobile-empty-start-btn"
                          onClick={() => void onCreateSession(host.id, 'mobile')}
                        >
                          <Plus size={15} />
                          <span>Start shell session on {host.label || host.id}</span>
                        </button>
                      </div>
                    ) : (
                      hostSessions.map((s) => {
                        const isCurrent = host.id === selectedHostId && s.session_id === activeSessionId;
                        return (
                          <div key={s.session_id} className="session-row">
                            <button
                              type="button"
                              className={`mobile-session-row ${isCurrent ? 'current' : ''}`}
                              data-testid={`mobile-session-${host.id}-${s.label || s.session_id}`}
                              onClick={() => onOpenSession(host.id, s.session_id)}
                            >
                              <div className="mobile-session-main">
                                <TerminalIcon size={15} className="folder-ico" />
                                <span className="mobile-session-name">
                                  {s.label || s.session_id.slice(0, 14)}
                                </span>
                                {isCurrent && <span className="mobile-live-tag">active</span>}
                              </div>
                              <ChevronRight size={16} className="mobile-row-chev" />
                            </button>
                            {onDestroySession && (
                              <SessionDeleteControl
                                sessionId={s.session_id}
                                label={s.label || s.session_id}
                                onDelete={() => void onDestroySession(s.session_id, host.id)}
                              />
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>

                  <form
                    className="mobile-new-session-form"
                    onSubmit={(e) => {
                      e.preventDefault();
                      const clean = draft.trim() || undefined;
                      setNewLabelByHost((prev) => ({ ...prev, [host.id]: '' }));
                      void onCreateSession(host.id, clean);
                    }}
                  >
                    <input
                      type="text"
                      className="path-input"
                      placeholder={`New session on ${host.label || host.id}...`}
                      aria-label={`New session on ${host.label || host.id}`}
                      value={draft}
                      onChange={(e) =>
                        setNewLabelByHost((prev) => ({ ...prev, [host.id]: e.target.value }))
                      }
                    />
                    <button
                      type="submit"
                      className="btn-sm btn-primary"
                      aria-label={`Create on ${host.label || host.id}`}
                    >
                      <Plus size={14} /> New
                    </button>
                  </form>
                </div>
              );
            })
          )}
        </section>
      </div>
      <InstallAppModal install={install} />
    </div>
  );
}
