import { describe, expect, it, vi } from 'vitest';
import { createIpcHandler, isTrustedSender, UserFacingError } from '../src/app/main/ipc-guard.js';
import { chatHistorySchema, chatSendSchema, MAX_MESSAGE_CHARS } from '../src/app/shared/chat.js';

const WIN = { id: 'our-window' };
const trust = { getWebContents: () => WIN, origins: ['magnus://app', 'http://localhost:5173'] };
const frame = (url: string, parent: unknown = null) => ({ url, parent });
const ev = (over: Record<string, unknown> = {}) => ({ sender: WIN, senderFrame: frame('magnus://app/index.html'), ...over });

describe('isTrustedSender', () => {
  it('accepts the top frame of our window on our origin', () => {
    expect(isTrustedSender(ev() as never, trust)).toBe(true);
    expect(isTrustedSender(ev({ senderFrame: frame('http://localhost:5173/') }) as never, trust)).toBe(true);
  });
  it('rejects another webContents', () => {
    expect(isTrustedSender(ev({ sender: { id: 'other' } }) as never, trust)).toBe(false);
  });
  it('rejects when our window does not exist', () => {
    expect(isTrustedSender(ev() as never, { ...trust, getWebContents: () => null })).toBe(false);
  });
  it('rejects a missing or sub-frame sender', () => {
    expect(isTrustedSender(ev({ senderFrame: null }) as never, trust)).toBe(false);
    expect(isTrustedSender(ev({ senderFrame: frame('magnus://app/x', {}) }) as never, trust)).toBe(false);
  });
  for (const url of ['https://evil.example/', 'magnus://evil/index.html', 'magnus://app.evil.com/', 'http://localhost:6666/', 'file:///C:/x.html', 'about:blank', 'not a url']) {
    it(`rejects a foreign origin: ${url}`, () => expect(isTrustedSender(ev({ senderFrame: frame(url) }) as never, trust)).toBe(false));
  }
});

describe('createIpcHandler', () => {
  const make = (fn = vi.fn(async (_input: any) => ({ done: true }))) => {
    const log = { error: vi.fn() };
    return { fn, log, handler: createIpcHandler({ schema: chatSendSchema, trust, log, run: fn }) };
  };

  it('runs the handler with the validated payload', async () => {
    const { fn, handler } = make();
    expect(await handler(ev() as never, { text: ' привет ', private: false })).toEqual({ ok: true, data: { done: true } });
    expect(fn).toHaveBeenCalledWith({ text: 'привет', private: false });
  });

  it('a foreign sender is refused and the handler never runs', async () => {
    const { fn, handler } = make();
    const r = await handler(ev({ senderFrame: frame('https://evil.example/') }) as never, { text: 'x', private: false });
    expect(r).toEqual({ ok: false, error: 'forbidden' });
    expect(fn).not.toHaveBeenCalled();
  });

  for (const [name, payload] of [
    ['wrong type', { text: 5, private: false }],
    ['missing field', { text: 'x' }],
    ['unknown extra property', { text: 'x', private: false, admin: true }],
    ['empty text', { text: '   ', private: false }],
    ['text over the limit', { text: 'a'.repeat(MAX_MESSAGE_CHARS + 1), private: false }],
    ['not an object', 'text'],
    ['null', null],
    ['array', []],
  ] as const) {
    it(`rejects an invalid payload (${name}) with a generic message`, async () => {
      const { fn, handler } = make();
      const r = await handler(ev() as never, payload);
      expect(r).toEqual({ ok: false, error: 'invalid_request' });
      expect(fn).not.toHaveBeenCalled();
    });
  }

  it('history limits are enforced', async () => {
    const h = createIpcHandler({ schema: chatHistorySchema, trust, log: { error: vi.fn() }, run: async () => ({}) });
    expect((await h(ev() as never, { limit: 100 })).ok).toBe(true);
    expect((await h(ev() as never, { limit: 101 })).ok).toBe(false);
    expect((await h(ev() as never, { limit: 0 })).ok).toBe(false);
    expect((await h(ev() as never, { limit: 5, before: -1 })).ok).toBe(false);
  });

  it('an unexpected error becomes "internal_error": no message, stack or path leaks, the details go to the log', async () => {
    const { log, handler } = make(vi.fn(async () => Promise.reject(new Error('ENOENT C:\\secret\\path at stack...'))));
    const r = await handler(ev() as never, { text: 'x', private: false });
    expect(r).toEqual({ ok: false, error: 'internal_error' });
    expect(JSON.stringify(r)).not.toContain('secret');
    expect(log.error).toHaveBeenCalled();
  });

  it('a UserFacingError shows its short message', async () => {
    const { handler } = make(vi.fn(async () => Promise.reject(new UserFacingError('Агент занят'))));
    expect(await handler(ev() as never, { text: 'x', private: false })).toEqual({ ok: false, error: 'Агент занят' });
  });
});
