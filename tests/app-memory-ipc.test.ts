import { describe, expect, it, vi } from 'vitest';
import { registerIpc } from '../src/app/main/ipc.js';
import { UserFacingError } from '../src/app/main/ipc-guard.js';
import { CH, INVOKE_CHANNELS } from '../src/app/shared/channels.js';

// M3: the channels of the memory. The window may read, add, change and delete notes; it cannot do anything else,
// and a request from anywhere but the chat window is refused before the service is touched.

const WIN = { id: 'win' };
const goodEvent = { sender: WIN, senderFrame: { url: 'magnus://app/index.html', parent: null } };
const evilEvents = {
  'foreign origin': { sender: WIN, senderFrame: { url: 'https://evil.example/', parent: null } },
  'another window': { sender: { id: 'x' }, senderFrame: { url: 'magnus://app/index.html', parent: null } },
  'sub frame': { sender: WIN, senderFrame: { url: 'magnus://app/index.html', parent: {} } },
  'no frame': { sender: WIN, senderFrame: null },
};

const PANEL = { entries: [], count: 0, maxEntries: 100, maxText: 500, chars: 0 };

function setup() {
  const handlers = new Map<string, (e: any, payload: unknown) => Promise<any>>();
  const memory = {
    panel: vi.fn(async () => PANEL),
    add: vi.fn(async () => ({ id: 1 })),
    addFromMessage: vi.fn(async () => ({ id: 1 })),
    update: vi.fn(async () => ({ id: 1 })),
    remove: vi.fn(async () => PANEL),
    clear: vi.fn(async () => PANEL),
  };
  registerIpc({
    ipcMain: { handle: (ch: string, fn: never) => void handlers.set(ch, fn) },
    trust: { getWebContents: () => WIN as never, origins: ['magnus://app'] } as never,
    log: { error: vi.fn() },
    chat: {} as never,
    openExternal: vi.fn(),
    settings: {} as never,
    approvalWindow: { show: vi.fn() },
    permissions: {} as never,
    limits: {} as never,
    kill: {} as never,
    connections: {} as never,
    logs: {} as never,
    access: {} as never,
    accessWindow: { show: vi.fn() },
    memory: memory as never,
    consent: {} as never, usage: {} as never, models: {} as never, autostart: {} as never,
  } as never);
  return { handlers, memory };
}

const MEMORY_CHANNELS = [CH.memoryGet, CH.memoryAdd, CH.memoryUpdate, CH.memoryDelete, CH.memoryClear, CH.memoryFromMessage, CH.memoryProposalDecide, CH.memoryAutoApprove] as const;

describe('the channels exist and are part of the closed list', () => {
  it('eight invoke channels for the chat window (six for the notes, two for the queue of suggested notes), no more', () => {
    for (const ch of MEMORY_CHANNELS) expect(INVOKE_CHANNELS as readonly string[]).toContain(ch);
    expect(INVOKE_CHANNELS.filter((c) => c.startsWith('memory:'))).toHaveLength(8);
  });
});

describe('what the window can do', () => {
  it('reads the panel, adds, changes, deletes and clears through the service', async () => {
    const { handlers, memory } = setup();
    expect(await handlers.get(CH.memoryGet)!(goodEvent, {})).toEqual({ ok: true, data: PANEL });
    expect((await handlers.get(CH.memoryAdd)!(goodEvent, { text: 'заметка', cloudOk: true })).ok).toBe(true);
    expect(memory.add).toHaveBeenCalledWith({ text: 'заметка', cloudOk: true });
    expect((await handlers.get(CH.memoryUpdate)!(goodEvent, { id: 3, cloudOk: false })).ok).toBe(true);
    expect(memory.update).toHaveBeenCalledWith({ id: 3, cloudOk: false });
    expect((await handlers.get(CH.memoryDelete)!(goodEvent, { id: 3 })).ok).toBe(true);
    expect(memory.remove).toHaveBeenCalledWith(3);
    expect((await handlers.get(CH.memoryClear)!(goodEvent, { confirm: true })).ok).toBe(true);
    expect(memory.clear).toHaveBeenCalledTimes(1);
    expect((await handlers.get(CH.memoryFromMessage)!(goodEvent, { messageId: 4, text: 'правка', cloudOk: false })).ok).toBe(true);
    expect(memory.addFromMessage).toHaveBeenCalledWith({ messageId: 4, text: 'правка', cloudOk: false });
  });

  it('"delete all" without the explicit confirmation is refused before the service', async () => {
    const { handlers, memory } = setup();
    for (const payload of [{}, { confirm: false }, { confirm: 'true' }, { confirm: 1 }, undefined]) {
      expect((await handlers.get(CH.memoryClear)!(goodEvent, payload)).ok, JSON.stringify(payload)).toBe(false);
    }
    expect(memory.clear).not.toHaveBeenCalled();
  });

  it('the payload is strict: extra fields, a wrong type, a note id that is not a positive whole number, an empty change', async () => {
    const { handlers, memory } = setup();
    const bad: Array<[string, unknown]> = [
      [CH.memoryAdd, { text: 'x', source: 'agent' }],
      [CH.memoryAdd, { text: 5 }],
      [CH.memoryAdd, { text: 'x'.repeat(2001) }],
      [CH.memoryAdd, {}],
      [CH.memoryUpdate, { id: 0, text: 'x' }],
      [CH.memoryUpdate, { id: 1.5, text: 'x' }],
      [CH.memoryUpdate, { id: '1', text: 'x' }],
      [CH.memoryUpdate, { id: 1 }],
      [CH.memoryUpdate, { id: 1, text: 'x', extra: true }],
      [CH.memoryFromMessage, { messageId: 0, text: 'x' }],
      [CH.memoryFromMessage, { messageId: 1 }],
      [CH.memoryFromMessage, { messageId: 1, text: 'x', source: 'manual' }],
      [CH.memoryFromMessage, { messageId: '1', text: 'x' }],
      [CH.memoryDelete, { id: -1 }],
      [CH.memoryDelete, { id: 1, all: true }],
      [CH.memoryGet, { x: 1 }],
    ];
    for (const [ch, payload] of bad) expect((await handlers.get(ch)!(goodEvent, payload)).ok, `${ch} ${JSON.stringify(payload)}`).toBe(false);
    expect(memory.add).not.toHaveBeenCalled();
    expect(memory.update).not.toHaveBeenCalled();
    expect(memory.remove).not.toHaveBeenCalled();
  });

  it('a refusal of the service reaches the window as its own readable text; any other error is generic', async () => {
    const { handlers, memory } = setup();
    memory.add.mockRejectedValueOnce(new UserFacingError('Похоже на ключ, токен или пароль. Такое в память не сохраняется'));
    expect(await handlers.get(CH.memoryAdd)!(goodEvent, { text: 'x' })).toEqual({ ok: false, error: 'Похоже на ключ, токен или пароль. Такое в память не сохраняется' });
    memory.add.mockRejectedValueOnce(new Error('SQLITE: disk I/O error at C:\\data\\state.db'));
    const r = await handlers.get(CH.memoryAdd)!(goodEvent, { text: 'x' });
    expect(r).toEqual({ ok: false, error: 'internal_error' });
  });
});

describe('who may ask', () => {
  for (const [name, event] of Object.entries(evilEvents)) {
    it(`every memory channel refuses a request from: ${name}`, async () => {
      const { handlers, memory } = setup();
      const payloads: Record<string, unknown> = {
        [CH.memoryGet]: {},
        [CH.memoryAdd]: { text: 'x' },
        [CH.memoryUpdate]: { id: 1, text: 'x' },
        [CH.memoryDelete]: { id: 1 },
        [CH.memoryClear]: { confirm: true },
        [CH.memoryFromMessage]: { messageId: 1, text: 'x' },
      };
      for (const ch of MEMORY_CHANNELS) expect(await handlers.get(ch)!(event, payloads[ch]), ch).toEqual({ ok: false, error: 'forbidden' });
      for (const fn of Object.values(memory)) expect(fn).not.toHaveBeenCalled();
    });
  }
});
