import { useCallback, useEffect, useState } from 'react';
import type { LocalModelInfo, MagnusBridge } from '../shared/chat.js';

/** The local vision model of the Settings: reads windows and screens locally. */
export function useLocalVisionModel(bridge: MagnusBridge) {
  const [info, setInfo] = useState<LocalModelInfo | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (typeof bridge.getLocalVisionModel !== 'function') return;
    const r = await bridge.getLocalVisionModel();
    if (r.ok) setInfo(r.data);
  }, [bridge]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const choose = useCallback(
    async (model: string | null) => {
      if (typeof bridge.setLocalVisionModel !== 'function') return;
      setError(null);
      const r = await bridge.setLocalVisionModel({ model });
      if (r.ok) setInfo(r.data);
      else setError(r.error);
    },
    [bridge],
  );

  return { info, error, choose, refresh };
}
