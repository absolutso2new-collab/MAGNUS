import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { registerTaintIpc } from '../src/app/main/taint-ipc.js';
import { CH, INVOKE_CHANNELS, TAINT_INVOKE_CHANNELS } from '../src/app/shared/channels.js';

// Audit M5: only the access window (not the chat window, which shows model text) can list and clear the marks.

const ACCESS_WIN = { id: 'access-window' };
const CHAT_WIN = { id: 'chat-window' };
const ev = (sender: unknown, url = 'magnus://app/access.html', parent: unknown = null) => ({ sender, senderFrame: { url, parent } });

function setup() {
  const handlers = new Map<string, (e: any, payload: unknown) => Promise<any>>();
  const taint = { list: vi.fn(() => ['c:\\x\\a.txt']), clear: vi.fn(async () => undefined) };
  registerTaintIpc({
    ipcMain: { handle: (ch: string, fn: any) => void handlers.set(ch, fn) },
    trust: { getWebContents: () => ACCESS_WIN, origins: ['magnus://app'] },
    log: { error: vi.fn() },
    taint,
  });
  return { handlers, taint };
}

describe('mark channels', () => {
  it('are not in the chat window list', () => {
    for (const ch of TAINT_INVOKE_CHANNELS) expect(INVOKE_CHANNELS as readonly string[]).not.toContain(ch);
  });

  it('registers exactly the declared channels', () => {
    expect([...setup().handlers.keys()].sort()).toEqual([...TAINT_INVOKE_CHANNELS].sort());
  });

  it('the access window lists the marks and clears one; the source is fixed in main', async () => {
    const { handlers, taint } = setup();
    expect(await handlers.get(CH.accessTaintList)!(ev(ACCESS_WIN), {})).toEqual({ ok: true, data: ['c:\\x\\a.txt'] });
    const r = await handlers.get(CH.accessTaintClear)!(ev(ACCESS_WIN), { path: 'c:\\x\\a.txt' });
    expect(r.ok).toBe(true);
    expect(taint.clear).toHaveBeenCalledWith('c:\\x\\a.txt', 'user');
  });

  it('THE CHAT WINDOW CANNOT LIST OR CLEAR: nothing happens', async () => {
    const { handlers, taint } = setup();
    for (const [ch, payload] of [[CH.accessTaintList, {}], [CH.accessTaintClear, { path: 'c:\\x\\a.txt' }]] as const) {
      expect(await handlers.get(ch)!(ev(CHAT_WIN, 'magnus://app/index.html'), payload), ch).toEqual({ ok: false, error: 'forbidden' });
    }
    expect(taint.clear).not.toHaveBeenCalled();
  });

  it('a page cannot add fields (a fake source)', async () => {
    const { handlers, taint } = setup();
    const r = await handlers.get(CH.accessTaintClear)!(ev(ACCESS_WIN), { path: 'c:\\x\\a.txt', source: 'kill' });
    expect(r).toEqual({ ok: false, error: 'invalid_request' });
    expect(taint.clear).not.toHaveBeenCalled();
  });

  it('the access preload and the window use the same channel names', () => {
    const src = readFileSync(join(__dirname, '..', 'src', 'app', 'preload', 'access.ts'), 'utf8');
    expect(src).toContain(`'${CH.accessTaintList}'`);
    expect(src).toContain(`'${CH.accessTaintClear}'`);
  });
});
