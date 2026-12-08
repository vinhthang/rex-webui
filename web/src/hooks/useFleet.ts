import { useEffect, useRef, useState } from 'react';
import type { FleetSnapshot, HostSummary } from '../protocol/types';

export interface UseFleetResult {
  fleet: FleetSnapshot;
  fleetReady: boolean;
  selectedHostId: string | null;
  setSelectedHostId: React.Dispatch<React.SetStateAction<string | null>>;
  activeHost: HostSummary | undefined;
}

/**
 * Tracks fleet hosts and cross-host OSC 7501 attention via /api/hosts and SSE.
 */
export function useFleet(preferredHostId?: string | null): UseFleetResult {
  const [fleet, setFleet] = useState<FleetSnapshot>({ hosts: [], attention: [] });
  const [fleetReady, setFleetReady] = useState(false);
  const [selectedHostId, setSelectedHostId] = useState<string | null>(null);
  const preferredHostRef = useRef(preferredHostId);
  preferredHostRef.current = preferredHostId;

  useEffect(() => {
    let es: EventSource | null = null;
    let alive = true;
    let receivedFleetEvent = false;
    const applySnapshot = (snap: FleetSnapshot) => {
      if (!alive) return;
      setFleet(snap);
      setFleetReady(true);
      setSelectedHostId((cur) =>
        cur ?? snap.hosts.find((host) => host.id === preferredHostRef.current)?.id ?? snap.hosts[0]?.id ?? null,
      );
    };
    void fetch('/api/hosts')
      .then((r) => (r.ok ? r.json() : null))
      .then((snap: FleetSnapshot | null) => {
        if (snap && !receivedFleetEvent) applySnapshot(snap);
      })
      .catch(() => {});

    try {
      es = new EventSource('/api/fleet/events');
      es.addEventListener('fleet', (ev) => {
        try {
          const snap = JSON.parse((ev as MessageEvent).data) as FleetSnapshot;
          receivedFleetEvent = true;
          applySnapshot(snap);
        } catch {
          // Ignore malformed event
        }
      });
    } catch {
      // SSE unavailable in some test environments
    }

    return () => {
      alive = false;
      es?.close();
    };
  }, []);

  const activeHost = fleet.hosts.find((h) => h.id === selectedHostId);

  return { fleet, fleetReady, selectedHostId, setSelectedHostId, activeHost };
}
