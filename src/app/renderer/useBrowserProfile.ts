import { useCallback, useEffect, useState } from 'react';
import type { BrowserProfileInfo } from '../shared/browser.js';
import type { IpcResult, MagnusBridge } from '../shared/chat.js';
import { errorText } from './texts.js';

/**
 * The sign-ins of the owner in the browser of Magnus. The state comes from main; every change is asked of main, which checks
 * level 3, the warning and the encryption. A bridge without the functions (an old preload, a test fake) shows nothing.
 */
export function useBrowserProfile(bridge: MagnusBridge) {
  const [info, setInfo] = useState<BrowserProfileInfo | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (typeof bridge.getBrowserProfile !== 'function') return;
    let alive = true;
    void bridge.getBrowserProfile().then((r) => {
      if (alive && r.ok) setInfo(r.data);
    });
    return () => {
      alive = false;
    };
  }, [bridge]);

  const run = useCallback(async (call: (() => Promise<IpcResult<BrowserProfileInfo>>) | undefined) => {
    if (!call) return;
    setError(null);
    const r = await call();
    if (r.ok) setInfo(r.data);
    else setError(errorText(r.error));
  }, []);

  return {
    info,
    error,
    setEnabled: (enabled: boolean, accepted: boolean) => run(bridge.setBrowserProfile ? () => bridge.setBrowserProfile({ enabled, accepted }) : undefined),
    openLogin: (url: string) => run(bridge.openBrowserLogin ? () => bridge.openBrowserLogin({ url }) : undefined),
    clear: () => run(bridge.clearBrowserProfile ? () => bridge.clearBrowserProfile() : undefined),
  };
}
