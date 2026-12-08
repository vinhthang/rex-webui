interface EmptySessionCardProps {
  label: string;
  onNewWindow: () => Promise<void>;
  onDestroySession: () => Promise<void>;
}

export function EmptySessionCard({ label, onNewWindow, onDestroySession }: EmptySessionCardProps) {
  return (
    <div className="empty-session-card" data-testid="empty-session-state">
      <strong>{label}</strong>
      <p>This session has no windows.</p>
      <div className="empty-session-actions">
        <button type="button" className="btn-sm btn-primary" data-testid="empty-session-new-window" onClick={() => void onNewWindow()}>
          + Open New Window
        </button>
        <button type="button" className="btn-sm session-delete-btn" data-testid="empty-session-destroy" onClick={() => void onDestroySession()}>
          Delete Session
        </button>
      </div>
    </div>
  );
}
