import { useCallback, useEffect, useState } from 'react';
import type { MagnusBridge, ModelSetState } from '../shared/chat.js';
import type { ModelSet } from '../shared/model-set.js';

/**
 * Which models may answer: the choice of this dialog and the default from the Settings. `epoch` changes with "Новый диалог",
 * so the choice is read again (the dialog goes back to the default). A bridge without the functions (an old preload, a test fake)
 * leaves the state empty and the selector off.
 */
export function useModelSet(bridge: MagnusBridge, epoch = 0) {
  const [state, setState] = useState<ModelSetState | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (typeof bridge.getModelSet !== 'function') return;
    let alive = true;
    void bridge.getModelSet().then((r) => {
      if (alive && r.ok) setState(r.data);
    });
    return () => {
      alive = false;
    };
  }, [bridge, epoch]);

  const save = useCallback(
    async (scope: 'dialog' | 'default', set: ModelSet) => {
      if (typeof bridge.setModelSet !== 'function') return;
      setError(null);
      const r = await bridge.setModelSet({ scope, set });
      if (r.ok) setState(r.data);
      else setError(r.error);
    },
    [bridge],
  );

  return { state, error, save };
}
