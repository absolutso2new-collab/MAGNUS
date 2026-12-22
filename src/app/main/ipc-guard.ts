import type { ZodType } from 'zod';
import type { IpcResult } from '../shared/chat.js';

export interface TrustOptions {
  /** The web contents of our main window (null when it does not exist). */
  getWebContents: () => unknown;
  /** Allowed origins as "protocol//host", e.g. "magnus://app". */
  origins: readonly string[];
}

interface IpcEventLike {
  sender: unknown;
  senderFrame: { url: string; parent: unknown } | null;
}

/** Only the top frame of our own window, on our own origin, may call us. */
export function isTrustedSender(event: IpcEventLike, opts: TrustOptions): boolean {
  const contents = opts.getWebContents();
  if (!contents || event.sender !== contents) return false;
  const frame = event.senderFrame;
  if (!frame || frame.parent !== null) return false;
  try {
    const u = new URL(frame.url);
    return opts.origins.includes(`${u.protocol}//${u.host}`);
  } catch {
    return false;
  }
}

/** An error whose short message may be shown to the user (everything else becomes "internal_error"). */
export class UserFacingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UserFacingError';
  }
}

/**
 * Wraps one IPC handler: sender check, zod validation (strict schemas), generic errors.
 * The renderer only ever sees "forbidden", "invalid_request", "internal_error" or a UserFacingError message.
 */
export function createIpcHandler<I, O>(opts: {
  schema: ZodType<I>;
  trust: TrustOptions;
  log: { error(msg: string, fields?: Record<string, unknown>): void };
  run: (input: I) => Promise<O>;
}): (event: IpcEventLike, payload: unknown) => Promise<IpcResult<O>> {
  return async (event, payload) => {
    if (!isTrustedSender(event, opts.trust)) {
      opts.log.error('ipc: request from an untrusted sender was refused', { url: event.senderFrame?.url });
      return { ok: false, error: 'forbidden' };
    }
    const parsed = opts.schema.safeParse(payload);
    if (!parsed.success) return { ok: false, error: 'invalid_request' };
    try {
      return { ok: true, data: await opts.run(parsed.data) };
    } catch (e) {
      if (e instanceof UserFacingError) return { ok: false, error: e.message };
      opts.log.error('ipc: handler failed', { error: e instanceof Error ? e : String(e) });
      return { ok: false, error: 'internal_error' };
    }
  };
}
