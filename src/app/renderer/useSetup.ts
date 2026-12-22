import { useCallback, useEffect, useRef, useState } from 'react';
import type { MagnusBridge } from '../shared/chat.js';
import type { SetupPlan, SetupRunInput } from '../shared/setup.js';
import { errorText } from './texts.js';

const LATER_KEY = 'magnus.setup.later';

const readLater = (): boolean => {
  try {
    return localStorage.getItem(LATER_KEY) === '1';
  } catch {
    return false;
  }
};

const writeLater = (on: boolean): void => {
  try {
    if (on) localStorage.setItem(LATER_KEY, '1');
    else localStorage.removeItem(LATER_KEY);
  } catch {
    // the choice is only a convenience of this window
  }
};

/** First-run setup: what is missing on this computer and the buttons that install it. The progress is asked once a second while a job runs. */
export function useSetup(bridge: MagnusBridge, onChanged?: () => void) {
  const [plan, setPlan] = useState<SetupPlan | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [later, setLaterState] = useState(readLater);
  const doneSeen = useRef<string>('');

  const refresh = useCallback(async () => {
    if (typeof bridge.getSetup !== 'function') return;
    const r = await bridge.getSetup();
    if (r.ok) setPlan(r.data);
  }, [bridge]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const running = plan?.job?.state === 'running';
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void refresh(), 1000);
    return () => clearInterval(timer);
  }, [running, refresh]);

  const job = plan?.job;
  useEffect(() => {
    if (job?.state !== 'done') return;
    const key = `${job.kind}:${job.model ?? ''}`;
    if (doneSeen.current === key) return;
    doneSeen.current = key;
    onChanged?.();
  }, [job, onChanged]);

  const act = useCallback(
    async (action: SetupRunInput['action']) => {
      if (typeof bridge.runSetup !== 'function') return;
      setMessage(null);
      const r = await bridge.runSetup({ action });
      if (!r.ok) setMessage(errorText(r.error));
      else if (!r.data.ok) setMessage(r.data.text);
      await refresh();
    },
    [bridge, refresh],
  );

  const startOllama = useCallback(async () => {
    if (typeof bridge.startOllama !== 'function') return;
    setMessage(null);
    const r = await bridge.startOllama();
    if (r.ok) setMessage(r.data.text);
    else setMessage(errorText(r.error));
    setTimeout(() => void refresh(), 3000);
  }, [bridge, refresh]);

  const setLater = useCallback((on: boolean) => {
    writeLater(on);
    setLaterState(on);
  }, []);

  return { plan, message, later, setLater, act, startOllama, refresh };
}
