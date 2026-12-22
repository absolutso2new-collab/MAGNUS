import type { DriverHooks } from './browser-service.js';

type Details = { url: string; resourceType?: string; ip?: string; statusCode?: number; responseHeaders?: Record<string, string[] | string>; redirectURL?: string };
type Listener<R> = (details: Details, callback: (response: R) => void) => void;

/** The part of Electron's Session that the guard uses (a made-up one in tests). */
export interface GuardedSession {
  webRequest: {
    onBeforeRequest(listener: Listener<{ cancel?: boolean }>): void;
    onBeforeRedirect(listener: (details: Details) => void): void;
    onHeadersReceived(listener: Listener<{ cancel?: boolean }>): void;
    onResponseStarted(listener: (details: Details) => void): void;
  };
  setPermissionRequestHandler(handler: (contents: unknown, permission: string, callback: (granted: boolean) => void) => void): void;
  setPermissionCheckHandler(handler: () => boolean): void;
  setDevicePermissionHandler(handler: () => boolean): void;
  on(event: 'will-download', listener: (event: { preventDefault(): void }, item: { cancel(): void }) => void): unknown;
}

export interface GuardOptions {
  maxPageBytes: number;
  /** Something that must not happen happened (a download, a connection to an internal address). The driver stops the page. */
  onViolation: (reason: 'download' | 'connection' | 'redirect' | 'size') => void;
}

/** Schemes a page may use for its own parts; data and blob never leave the page, ws and wss are judged like http and https. */
const SUB_SCHEMES = new Set(['http:', 'https:', 'ws:', 'wss:', 'data:', 'blob:']);
const MAIN_SCHEMES = new Set(['http:', 'https:']);

const schemeOf = (raw: string): string => {
  try {
    return new URL(raw).protocol;
  } catch {
    return '';
  }
};

const lengthOf = (headers: Details['responseHeaders']): number | undefined => {
  if (!headers) return undefined;
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === 'content-length') {
      const n = Number(Array.isArray(v) ? v[0] : v);
      return Number.isFinite(n) ? n : undefined;
    }
  }
  return undefined;
};

/**
 * The rules of the browser's own session, installed once when it is made: only http(s) for the page itself, every request judged
 * (again after every redirect), the address of every connection judged, no permission of any kind, no download, a limit on the size of a
 * response. The session is in memory only: nothing is kept after it is closed.
 */
export function installBrowserSession(session: GuardedSession, hooks: DriverHooks, options: GuardOptions): void {
  session.webRequest.onBeforeRequest((details, callback) => {
    const kind = details.resourceType === 'mainFrame' ? 'main' : 'sub';
    const scheme = schemeOf(details.url);
    if (!(kind === 'main' ? MAIN_SCHEMES : SUB_SCHEMES).has(scheme)) {
      hooks.onBlocked('', 'scheme');
      callback({ cancel: true });
      return;
    }
    if (scheme === 'data:' || scheme === 'blob:') {
      callback({});
      return;
    }
    hooks.checkRequest(details.url, kind).then(
      (refusal) => callback(refusal === undefined ? {} : { cancel: true }),
      () => callback({ cancel: true }),
    );
  });
  session.webRequest.onBeforeRedirect((details) => {
    if (details.redirectURL !== undefined && !SUB_SCHEMES.has(schemeOf(details.redirectURL))) options.onViolation('redirect');
  });
  session.webRequest.onResponseStarted((details) => {
    const refusal = hooks.checkConnection(details.ip, details.url);
    if (refusal !== undefined) options.onViolation('connection');
  });
  session.webRequest.onHeadersReceived((details, callback) => {
    const length = lengthOf(details.responseHeaders);
    if (length !== undefined && length > options.maxPageBytes) {
      hooks.onBlocked('', 'size');
      options.onViolation('size');
      callback({ cancel: true });
      return;
    }
    callback({});
  });
  session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  session.setPermissionCheckHandler(() => false);
  session.setDevicePermissionHandler(() => false);
  session.on('will-download', (event, item) => {
    event.preventDefault();
    item.cancel();
    hooks.onBlocked('', 'download');
    options.onViolation('download');
  });
}
