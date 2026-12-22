import type { Session, WebContents } from 'electron';

const MAX_URL_LENGTH = 2048;

/** Only plain https links may leave the app, and only after the owner confirms. */
export function isSafeExternalUrl(raw: string): boolean {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_URL_LENGTH) return false;
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' && u.hostname !== '' && u.username === '' && u.password === '';
  } catch {
    return false;
  }
}

/** The window never navigates anywhere, never opens new windows and never attaches webviews. */
export function hardenWebContents(contents: WebContents, opts: { onExternalLink: (url: string) => void }): void {
  const block = (event: { preventDefault(): void }) => event.preventDefault();
  contents.on('will-navigate', block);
  contents.on('will-redirect', block);
  contents.on('will-frame-navigate', block);
  contents.on('will-attach-webview', block);
  contents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) opts.onExternalLink(url);
    return { action: 'deny' };
  });
}

/** Every permission (camera, microphone, geolocation, notifications, ...) is refused. */
export function hardenSession(session: Pick<Session, 'setPermissionRequestHandler' | 'setPermissionCheckHandler'>): void {
  session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  session.setPermissionCheckHandler(() => false);
}
