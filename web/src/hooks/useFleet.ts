import { useEffect, useState } from 'react';
import type { FleetSnapshot, HostSummary } from '../protocol/types';

export interface UseFleetResult {
  fleet: FleetSnapshot;
  selectedHostId: string | null;
  setSelectedHostId: React.Dispatch<React.SetStateAction<string | null>>;
  activeHost: HostSummary | undefined;
}

/**
 * Tracks fleet hosts and cross-host OSC 7501 attention via /api/hosts and SSE.
 */
export function useFleet(): UseFleetResult {
  const [fleet, setFleet] = useState<FleetSnapshot>({ hosts: [], attention: [] });
  const [selectedHostId, setSelectedHostId] = useState<string | null>(null);

  useEffect(() => {
    let es: EventSource | null = null;
    void fetch('/api/hosts')
      .then((r) => (r.ok ? r.json() : null))
      .then((snap: FleetSnapshot | null) => {
        if (snap) {
          setFleet(snap);
          setSelectedHostId((cur) => cur ?? snap.hosts[0]?.id ?? null);
        }
      })
      .catch(() => {});

    try {
      es = new EventSource('/api/fleet/events');
      es.addEventListener('fleet', (ev) => {
        try {
          const snap = JSON.parse((ev as MessageEvent).data) as FleetSnapshot;
          setFleet(snap);
          setSelectedHostId((cur) => cur ?? snap.hosts[0]?.id ?? null);
        } catch {
          // Ignore malformed event
        }
      });
    } catch {
      // SSE unavailable in some test environments
    }

    return () => {
      es?.close();
    };
  }, []);

  const activeHost = fleet.hosts.find((h) => h.id === selectedHostId);

  return { fleet, selectedHostId, setSelectedHostId, activeHost };
}
