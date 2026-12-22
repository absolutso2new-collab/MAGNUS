import { useCallback, useEffect, useState } from 'react';
import type { KillState, MagnusBridge } from '../shared/chat.js';
import { errorText } from './texts.js';

/** The kill switch as the window sees it: what main reports, plus the four requests the window may make. */
export function useKill(bridge: MagnusBridge) {
  const [state, setState] = useState<KillState | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const off = bridge.onKillState((s) => alive && setState(s));
    void bridge.getKillState().then((r) => {
      if (!alive) return;
      if (r.ok) setState((current) => current ?? r.data); // an event that arrived first is newer
      else setError(errorText(r.error));
    });
    return () => {
      alive = false;
      off();
    };
  }, [bridge]);

  const run = useCallback(async (call: () => ReturnType<MagnusBridge['killSwitch']>) => {
    setError(null);
    const r = await call();
    if (!r.ok) setError(errorText(r.error));
  }, []);

  return {
    state,
    error,
    killAll: useCallback(() => run(() => bridge.killSwitch()), [bridge, run]),
    resume: useCallback(() => run(() => bridge.resumeAfterKill()), [bridge, run]),
    retryHotkey: useCallback(() => run(() => bridge.retryKillHotkey()), [bridge, run]),
    continueWithoutHotkey: useCallback(() => run(() => bridge.continueWithoutKillHotkey()), [bridge, run]),
  };
}
