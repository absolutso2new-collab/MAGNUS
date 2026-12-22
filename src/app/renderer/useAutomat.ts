import { useCallback, useEffect, useState } from 'react';
import type { IpcResult, MagnusBridge } from '../shared/chat.js';
import type { AutomatPanel } from '../shared/computer.js';
import { errorText } from './texts.js';

export const clockText = (ms: number): string => {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
};

/**
 * The session of "Автомат" for the window: the panel from main (the one source of truth), counted down by the main clock.
 * A bridge without these functions (a test fake of an older stage) simply shows nothing.
 */
export function useAutomat(bridge: MagnusBridge) {
  const [panel, setPanel] = useState<AutomatPanel | null>(null);
  const [offset, setOffset] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [, setTick] = useState(0);

  useEffect(() => {
    if (typeof bridge.getAutomat !== 'function') return undefined;
    let alive = true;
    const take = (p: AutomatPanel) => {
      setOffset(p.now - Date.now());
      setPanel(p);
    };
    void bridge.getAutomat().then((r) => {
      if (!alive) return;
      if (r.ok) take(r.data);
      else setError(errorText(r.error));
    });
    const off = bridge.onAutomat?.((p) => {
      if (alive) take(p);
    });
    return () => {
      alive = false;
      off?.();
    };
  }, [bridge]);

  const counting = panel !== null && ((panel.active && panel.endsAt !== null) || panel.uacWaitUntil !== null);
  useEffect(() => {
    if (!counting) return undefined;
    const t = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [counting]);

  const mainNow = Date.now() + offset;
  const left = panel?.active && panel.endsAt !== null ? clockText(panel.endsAt - mainNow) : null;
  const uacLeft = panel?.uacWaitUntil != null ? clockText(panel.uacWaitUntil - mainNow) : null;

  const panelCall = useCallback(async (call: () => Promise<IpcResult<AutomatPanel>> | undefined) => {
    setError(null);
    const r = await call();
    if (!r) return;
    if (r.ok) setPanel(r.data);
    else setError(errorText(r.error));
  }, []);
  const textCall = useCallback(async (call: () => Promise<IpcResult<{ ok: boolean; text?: string }>> | undefined) => {
    setError(null);
    const r = await call();
    if (!r) return;
    if (!r.ok) setError(errorText(r.error));
    else if (!r.data.ok && r.data.text) setError(r.data.text);
  }, []);

  const [autoBusy, setAutoBusy] = useState(false);
  const setAuto = useCallback(
    async (on: boolean) => {
      if (typeof bridge.setAutoMode !== 'function') return;
      setError(null);
      setAutoBusy(true);
      try {
        const r = await bridge.setAutoMode({ on });
        if (!r.ok) setError(errorText(r.error));
        else if (!r.data.ok && r.data.text) setError(r.data.text);
      } finally {
        setAutoBusy(false);
      }
    },
    [bridge],
  );

  return {
    panel,
    error,
    left,
    uacLeft,
    /** The one switch "Авто": this build has it (then the levels and the separate permissions are not shown). */
    canAuto: typeof bridge.setAutoMode === 'function',
    auto: panel?.auto === true,
    autoBusy,
    setAuto,
    start: () => textCall(() => bridge.startAutomat?.()),
    stop: () => panelCall(() => bridge.stopAutomat?.()),
    extend: () => textCall(() => bridge.extendAutomat?.()),
    setSettings: (input: Parameters<NonNullable<MagnusBridge['setAutomatSettings']>>[0]) => panelCall(() => bridge.setAutomatSettings?.(input)),
    setNoAsk: (input: Parameters<NonNullable<MagnusBridge['setAutomatNoAsk']>>[0]) => panelCall(() => bridge.setAutomatNoAsk?.(input)),
    rollback: (folder: string, id: string) => textCall(() => bridge.rollbackAutomat?.({ folder, id })),
    snapshot: () => textCall(() => bridge.snapshotAutomat?.({})),
    stopProcess: (id: string) => panelCall(() => bridge.stopAutomatProcess?.({ id })),
    setApps: (apps: AutomatPanel['apps']) => panelCall(() => bridge.setAutomatApps?.({ apps })),
    findApps: () => panelCall(() => bridge.findAutomatApps?.()),
    restartAsAdmin: () => textCall(() => bridge.restartAsAdmin?.()),
    decideCheckpoint: (go: boolean) => panelCall(() => bridge.decideCheckpoint?.({ continue: go })),
  };
}

export type AutomatApi = ReturnType<typeof useAutomat>;
