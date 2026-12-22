import type { Session } from 'electron';

/**
 * Content-Security-Policy of the renderer. Production: nothing from the network, nothing inline.
 * Note for the UI code: `style-src 'self'` also blocks style="..." attributes, so styling goes through CSS classes.
 */
export function buildCsp(opts: { dev: boolean }): string {
  if (!opts.dev) {
    return [
      "default-src 'none'",
      "script-src 'self'",
      "style-src 'self'",
      "img-src 'self'",
      "font-src 'self'",
      "connect-src 'none'",
      "object-src 'none'",
      "frame-src 'none'",
      "frame-ancestors 'none'",
      "base-uri 'none'",
      "form-action 'none'",
    ].join('; ');
  }
  // Development only (electron-vite dev): the Vite dev server injects an inline React-refresh script and uses a websocket.
  return [
    "default-src 'none'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    'connect-src ws://localhost:* http://localhost:*',
    "object-src 'none'",
    "frame-src 'none'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
}

/** Sets the CSP header on every response the session receives, replacing any CSP the response brought. */
export function applyCsp(session: Pick<Session, 'webRequest'>, csp: string): void {
  session.webRequest.onHeadersReceived((details, callback) => {
    const headers: Record<string, string[]> = {};
    for (const [name, value] of Object.entries(details.responseHeaders ?? {})) {
      if (name.toLowerCase() !== 'content-security-policy') headers[name] = value;
    }
    headers['Content-Security-Policy'] = [csp];
    callback({ responseHeaders: headers });
  });
}
