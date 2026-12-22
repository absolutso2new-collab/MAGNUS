import { useEffect, useState } from 'react';
import type { AccessSettingsInput, AccessState } from '../shared/access.js';
import type { MagnusBridge } from '../shared/chat.js';

const mmss = (ms: number): string => {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
};

/**
 * The access level for the header of the chat window. It can look, open the access window and press Stop (back to
 * level 1); it can never raise the level. At level 3 `left` is the time to the end as "мм:сс", counted from the end
 * that main sent and the offset between the main clock and this page's clock (the page clock is never trusted).
 * A bridge without the access functions (an old preload, a test fake) simply shows nothing.
 */
export function useAccess(bridge: MagnusBridge) {
  const [state, setState] = useState<AccessState | null>(null);
  const [offset, setOffset] = useState(0);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (typeof bridge.getAccess !== 'function' || typeof bridge.onAccess !== 'function') return;
    let alive = true;
    const take = (s: AccessState) => {
      setOffset(s.now - Date.now());
      setState(s);
    };
    void bridge.getAccess().then((r) => {
      if (alive && r.ok) take(r.data);
    });
    const off = bridge.onAccess((s) => {
      if (alive) take(s);
    });
    return () => {
      alive = false;
      off();
    };
  }, [bridge]);

  const counting = state?.level === 3 && state.until !== null;
  useEffect(() => {
    if (!counting) return;
    const timer = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, [counting]);

  void tick; // re-render every second while counting
  const left = counting && state ? mmss(state.until! - (Date.now() + offset)) : null;

  return {
    state,
    left,
    open: () => void bridge.showAccess?.(),
    /** Back to level 1. The reply is not needed: main sends the new state to every window. */
    stop: () => void bridge.stopAccess?.(),
    /** The duration of level 3 and the tick for system folders (neither turns a level on). */
    saveSettings: (input: AccessSettingsInput) => void bridge.setAccessSettings?.(input),
  };
}
