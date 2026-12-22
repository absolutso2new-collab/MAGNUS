import type { Session } from 'electron';

interface Options {
  /** "magnus://app" */
  origin: string;
  /** The webContents of the chat window (null when there is none). */
  mainContents: () => unknown;
  isListening: () => boolean;
  isStopped: () => boolean;
}

type RequestDetails = { mediaTypes?: unknown; requestingUrl?: unknown };
type CheckDetails = { mediaType?: unknown };

/**
 * Called AFTER hardenSession (which refuses every permission) and replaces its two handlers with the same refusal plus ONE narrow
 * exception: audio capture for the chat window of the app, while the owner has the microphone on and nothing is stopped.
 * Everything else stays refused: video, any other permission, any other window, any other page.
 */
export function installVoicePermissions(session: Pick<Session, 'setPermissionRequestHandler' | 'setPermissionCheckHandler'>, o: Options): void {
  const fromChatWindow = (contents: unknown): boolean => contents !== null && contents !== undefined && contents === o.mainContents();
  const on = (): boolean => o.isListening() && !o.isStopped();
  const sameOrigin = (url: unknown): boolean => {
    if (typeof url !== 'string') return false;
    try {
      const u = new URL(url);
      return `${u.protocol}//${u.host}` === o.origin && u.username === '' && u.password === '';
    } catch {
      return false;
    }
  };

  session.setPermissionRequestHandler((contents, permission, callback, details) => {
    try {
      const d = details as unknown as RequestDetails;
      const types = d.mediaTypes;
      const audioOnly = Array.isArray(types) && types.length === 1 && types[0] === 'audio';
      callback(permission === 'media' && audioOnly && fromChatWindow(contents) && sameOrigin(d.requestingUrl) && on());
    } catch {
      callback(false);
    }
  });
  session.setPermissionCheckHandler((contents, permission, requestingOrigin, details) => {
    try {
      const d = details as unknown as CheckDetails;
      return permission === 'media' && d.mediaType === 'audio' && fromChatWindow(contents) && sameOrigin(requestingOrigin) && on();
    } catch {
      return false;
    }
  });
}
