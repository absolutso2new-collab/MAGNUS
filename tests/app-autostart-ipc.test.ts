import { describe, expect, it, vi } from 'vitest';
import { registerIpc } from '../src/app/main/ipc.js';
import { CH, INVOKE_CHANNELS } from '../src/app/shared/channels.js';

// The channels of "Запускать вместе с Windows": the chat window only.

const WIN = { id: 'win' };
const good = { sender: WIN, senderFrame: { url: 'magnus://app/index.html', parent: null } };
const evil = [
  { sender: WIN, senderFrame: { url: 'https://evil.example/', parent: null } },
  { sender: { id: 'x' }, senderFrame: { url: 'magnus://app/index.html', parent: null } },
  { sender: WIN, senderFrame: { url: 'magnus://app/index.html', parent: {} } },
  { sender: WIN, senderFrame: null },
];

function setup() {
  const handlers = new Map<string, (e: any, payload: unknown) => Promise<any>>();
  const autostart = { state: vi.fn(() => ({ available: true, enabled: false })), set: vi.fn(async (v: boolean) => ({ available: true, enabled: v })) };
  registerIpc({
    ipcMain: { handle: (ch: string, fn: any) => void handlers.set(ch, fn) },
    trust: { getWebContents: () => WIN, origins: ['magnus://app'] },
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
    memory: {} as never,
    consent: {} as never, usage: {} as never, models: {} as never,
    autostart: autostart as never,
  } as never);
  return { handlers, autostart };
}

describe('the autostart channels', () => {
  it('are in the closed list', () => {
    expect(INVOKE_CHANNELS as readonly string[]).toContain(CH.autostartGet);
    expect(INVOKE_CHANNELS as readonly string[]).toContain(CH.autostartSet);
  });

  it('read and change the state through the service', async () => {
    const { handlers, autostart } = setup();
    expect(await handlers.get(CH.autostartGet)!(good, {})).toEqual({ ok: true, data: { available: true, enabled: false } });
    expect(await handlers.get(CH.autostartSet)!(good, { value: true })).toEqual({ ok: true, data: { available: true, enabled: true } });
    expect(autostart.set).toHaveBeenCalledWith(true);
  });

  it('the payload is strict', async () => {
    const { handlers, autostart } = setup();
    for (const payload of [{}, { value: 'true' }, { value: 1 }, { value: true, extra: 1 }, undefined, null]) {
      expect((await handlers.get(CH.autostartSet)!(good, payload)).ok, JSON.stringify(payload)).toBe(false);
    }
    expect(autostart.set).not.toHaveBeenCalled();
  });

  it('a foreign sender is refused on both channels', async () => {
    const { handlers, autostart } = setup();
    for (const e of evil) {
      expect((await handlers.get(CH.autostartGet)!(e, {})).ok).toBe(false);
      expect((await handlers.get(CH.autostartSet)!(e, { value: true })).ok).toBe(false);
    }
    expect(autostart.state).not.toHaveBeenCalled();
    expect(autostart.set).not.toHaveBeenCalled();
  });
});
