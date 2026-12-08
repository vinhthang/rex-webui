import { useState } from 'react';
import { Trash2 } from 'lucide-react';

interface SessionDeleteControlProps {
  sessionId: string;
  label: string;
  onDelete: () => void;
}

export function SessionDeleteControl({ sessionId, label, onDelete }: SessionDeleteControlProps) {
  const [confirming, setConfirming] = useState(false);

  return (
    <div className="session-delete-controls" onClick={(e) => e.stopPropagation()}>
      {confirming ? (
        <>
          <button
            type="button"
            className="btn-xs session-delete-btn"
            data-testid={`confirm-delete-session-${sessionId}`}
            aria-label={`Confirm delete session ${label}`}
            onClick={() => {
              setConfirming(false);
              onDelete();
            }}
          >
            Delete?
          </button>
          <button type="button" className="btn-xs" onClick={() => setConfirming(false)}>Cancel</button>
        </>
      ) : (
        <button
          type="button"
          className="icon-btn session-delete-btn"
          aria-label={`Delete session ${label}`}
          title={`Delete session ${label}`}
          onClick={() => setConfirming(true)}
        >
          <Trash2 size={14} />
        </button>
      )}
    </div>
  );
}
