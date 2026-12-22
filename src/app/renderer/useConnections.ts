import { useCallback, useEffect, useState } from 'react';
import type { MagnusBridge } from '../shared/chat.js';
import type { ConnectionId, ConnectionsPanel, ProbeResult, ProbeTarget } from '../shared/connections.js';
import { errorText } from './texts.js';

/**
 * The connections window: the screen shows what main reports (set / not set, source). A typed value is handed to
 * `save` and goes straight to main; this hook never stores it.
 */
export function useConnections(bridge: MagnusBridge) {
  const [panel, setPanel] = useState<ConnectionsPanel | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [probes, setProbes] = useState<Partial<Record<ProbeTarget, ProbeResult | 'running'>>>({});
  const [probeError, setProbeError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const off = bridge.onConnections((p) => alive && setPanel(p));
    void bridge.getConnections().then((r) => {
      if (!alive) return;
      if (r.ok) setPanel((current) => current ?? r.data); // an event that arrived first is newer
      else setError(errorText(r.error));
    });
    return () => {
      alive = false;
      off();
    };
  }, [bridge]);

  const save = useCallback(
    async (id: ConnectionId, value: string): Promise<void> => {
      setError(null);
      const r = await bridge.setConnection({ id, value });
      if (r.ok) setPanel(r.data);
      else setError(errorText(r.error));
    },
    [bridge],
  );

  const remove = useCallback(
    async (id: ConnectionId): Promise<void> => {
      setError(null);
      const r = await bridge.removeConnection({ id });
      if (r.ok) setPanel(r.data);
      else setError(errorText(r.error));
    },
    [bridge],
  );

  const probe = useCallback(
    async (target: ProbeTarget): Promise<void> => {
      setProbeError(null);
      setProbes((p) => ({ ...p, [target]: 'running' }));
      const r = await bridge.probeConnection({ target });
      if (r.ok) setProbes((p) => ({ ...p, [target]: r.data }));
      else {
        setProbes((p) => {
          const { [target]: _gone, ...rest } = p;
          return rest;
        });
        setProbeError(errorText(r.error));
      }
    },
    [bridge],
  );

  return { panel, error, save, remove, probes, probeError, probe };
}
