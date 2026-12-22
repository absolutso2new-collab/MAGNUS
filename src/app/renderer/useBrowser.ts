import { useCallback, useEffect, useState } from 'react';
import type { IpcResult, MagnusBridge } from '../shared/chat.js';
import type { BrowserPanel } from '../shared/browser.js';
import { errorText } from './texts.js';

/** The "Браузер" tab's state: the panel from main (the one source of truth), pushed on every change, and the last refusal in words. */
export function useBrowser(bridge: MagnusBridge) {
  const [panel, setPanel] = useState<BrowserPanel | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void Promise.resolve(bridge.getBrowser?.()).then((r) => {
      if (!alive) return;
      if (r === undefined) setError('Браузер недоступен в этой сборке.');
      else if (r.ok) setPanel(r.data);
      else setError(errorText(r.error));
    });
    const off = bridge.onBrowser?.((p) => {
      if (alive) setPanel(p);
    });
    return () => {
      alive = false;
      off?.();
    };
  }, [bridge]);

  const run = useCallback(
    async (call: () => Promise<IpcResult<BrowserPanel>>): Promise<boolean> => {
      setError(null);
      const r = await call();
      if (!r.ok) {
        setError(errorText(r.error));
        return false;
      }
      setPanel(r.data);
      return true;
    },
    [],
  );

  return {
    panel,
    error,
    stop: () => run(() => bridge.stopBrowser()),
    setAllowInPrivate: (value: boolean) => run(() => bridge.setBrowserSettings({ allowInPrivate: value })),
  };
}
