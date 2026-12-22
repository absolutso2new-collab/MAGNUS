import { useCallback, useEffect, useState } from 'react';
import type { PermissionKey, PermissionsState } from '../../security/permission-settings.js';
import type { MagnusBridge } from '../shared/chat.js';
import { errorText } from './texts.js';

/** The Read / Write / Cloud switches. The screen shows only what main reports: a click is a request, not a change. */
export function usePermissions(bridge: MagnusBridge) {
  const [state, setState] = useState<PermissionsState | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const off = bridge.onPermissions((s) => alive && setState(s));
    void bridge.getPermissions().then((r) => {
      if (!alive) return;
      if (r.ok) setState((current) => current ?? r.data); // an event that arrived first is newer
      else setError(errorText(r.error));
    });
    return () => {
      alive = false;
      off();
    };
  }, [bridge]);

  const set = useCallback(
    async (key: PermissionKey, value: boolean) => {
      setError(null);
      const r = await bridge.setPermission({ key, value });
      if (!r.ok) setError(errorText(r.error));
    },
    [bridge],
  );

  return { state, error, set };
}
