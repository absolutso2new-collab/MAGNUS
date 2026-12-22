import { useCallback, useEffect, useState } from 'react';
import type { MagnusBridge } from '../shared/chat.js';
import type { DiscoveryInfo, FitResult } from '../shared/discovery.js';
import { errorText } from './texts.js';

/**
 * R3: the search for local models. It looks, the owner decides: nothing is connected until `connect` is called by a button.
 * The search runs when the screen opens (main keeps the answer for a few seconds) and again on "Искать снова".
 */
export function useDiscovery(bridge: MagnusBridge, onConnected?: () => void) {
  const [info, setInfo] = useState<DiscoveryInfo | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [fit, setFit] = useState<{ model: string; result: FitResult } | 'checking' | null>(null);

  const scan = useCallback(
    async (force: boolean) => {
      if (typeof bridge.discoverModels !== 'function') return;
      setLoading(true);
      setError(null);
      const r = await bridge.discoverModels({ force });
      setLoading(false);
      if (r.ok) setInfo(r.data);
      else setError(errorText(r.error));
    },
    [bridge],
  );

  useEffect(() => {
    void scan(false);
  }, [scan]);

  const startOllama = useCallback(async () => {
    setMessage(null);
    const r = await bridge.startOllama();
    if (!r.ok) setError(errorText(r.error));
    else {
      setMessage(r.data.text);
      if (r.data.ok) setTimeout(() => void scan(true), 3000);
    }
  }, [bridge, scan]);

  /** The owner pressed "Подключить" on a found model: it is chosen, then one short test request tells whether it fits the tools. */
  const connect = useCallback(
    async (model: string) => {
      setError(null);
      setFit(null);
      const r = await bridge.setLocalModel({ model });
      if (!r.ok) {
        setError(errorText(r.error));
        return;
      }
      onConnected?.();
      setFit('checking');
      const c = await bridge.checkLocalModel({ model });
      setFit(c.ok ? { model, result: c.data } : null);
      if (!c.ok) setError(errorText(c.error));
    },
    [bridge, onConnected],
  );

  return { info, loading, error, message, fit, scan, startOllama, connect };
}
