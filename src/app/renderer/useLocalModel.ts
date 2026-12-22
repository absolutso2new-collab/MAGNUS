import { useCallback, useEffect, useState } from 'react';
import type { LocalModelInfo, MagnusBridge } from '../shared/chat.js';

/** The local model of the Settings: the installed ones (asked from Ollama on this computer) and the choice. */
export function useLocalModel(bridge: MagnusBridge) {
  const [info, setInfo] = useState<LocalModelInfo | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (typeof bridge.getLocalModel !== 'function') return;
    const r = await bridge.getLocalModel();
    if (r.ok) setInfo(r.data);
  }, [bridge]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const choose = useCallback(
    async (model: string | null) => {
      if (typeof bridge.setLocalModel !== 'function') return;
      setError(null);
      const r = await bridge.setLocalModel({ model });
      if (r.ok) setInfo(r.data);
      else setError(r.error);
    },
    [bridge],
  );

  return { info, error, choose, refresh };
}
