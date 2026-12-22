import { useCallback, useEffect, useState } from 'react';
import type { Limits } from '../../security/limits.js';
import type { LimitsPanel, MagnusBridge, ProviderOrderInput } from '../shared/chat.js';
import { errorText } from './texts.js';

/** The limits panel: the screen shows what main reports; Save is a request that main checks again. */
export function useLimits(bridge: MagnusBridge) {
  const [panel, setPanel] = useState<LimitsPanel | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const off = bridge.onLimits((p) => alive && setPanel(p));
    void bridge.getLimits().then((r) => {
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
    async (limits: Limits): Promise<boolean> => {
      setError(null);
      const r = await bridge.setLimits(limits);
      if (!r.ok) {
        setError(errorText(r.error));
        return false;
      }
      return true;
    },
    [bridge],
  );

  const [orderError, setOrderError] = useState<string | null>(null);
  const saveOrder = useCallback(
    async (input: ProviderOrderInput): Promise<boolean> => {
      setOrderError(null);
      const r = await bridge.setProviderOrder(input);
      if (!r.ok) {
        setOrderError(errorText(r.error));
        return false;
      }
      return true;
    },
    [bridge],
  );

  return { panel, error, save, orderError, saveOrder };
}
