import { describe, expect, it, vi } from 'vitest';
import { CH, INVOKE_CHANNELS } from '../src/app/shared/channels.js';
import { registerIpc } from '../src/app/main/ipc.js';
import { UserFacingError } from '../src/app/main/ipc-guard.js';

const WIN = { id: 'win' };
const good = { sender: WIN, senderFrame: { url: 'magnus://app/index.html', parent: null } };
const evil = [
  { name: 'foreign origin', event: { sender: WIN, senderFrame: { url: 'https://evil.example/', parent: null } } },
  { name: 'sub frame', event: { sender: WIN, senderFrame: { url: 'magnus://app/index.html', parent: {} } } },
  { name: 'another window', event: { sender: { id: 'other' }, senderFrame: { url: 'magnus://app/index.html', parent: null } } },
];
const STATUS = { openai: { set: true, source: 'keyring' }, elevenlabs: { set: false, source: 'none' }, yandex: { set: false, source: 'none' } };

function setup(withKeys = true) {
  const handlers = new Map<string, (e: any, payload: unknown) => Promise<any>>();
  const voiceKeys = {
    status: vi.fn(() => STATUS),
    set: vi.fn((_p: string, _v: string) => STATUS),
    remove: vi.fn(() => STATUS),
  };
  registerIpc({
    ipcMain: { handle: (ch: string, fn: any) => void handlers.set(ch, fn) },
    trust: { getWebContents: () => WIN, origins: ['magnus://app'] },
    log: { error: vi.fn() },
    chat: { send: vi.fn(), stop: vi.fn(), history: vi.fn(), newDialog: vi.fn(), state: vi.fn() } as never,
    openExternal: vi.fn() as never,
    settings: { getPrivate: vi.fn(), setPrivate: vi.fn() } as never,
    approvalWindow: { show: vi.fn() },
    permissions: { state: vi.fn(), set: vi.fn() } as never,
    limits: { panel: vi.fn(), set: vi.fn(), setProviderOrder: vi.fn() } as never,
    kill: { state: vi.fn(), kill: vi.fn(), resume: vi.fn(), retryHotkey: vi.fn(), continueWithoutHotkey: vi.fn() } as never,
    connections: { panel: vi.fn(), set: vi.fn(), remove: vi.fn(), probe: vi.fn() } as never,
    logs: { list: vi.fn(), read: vi.fn() } as never,
    access: { state: vi.fn(), stop: vi.fn() } as never,
    accessWindow: { show: vi.fn() },
    memory: {} as never,
    consent: {} as never,
    usage: {} as never,
    models: {} as never,
    autostart: {} as never,
    ...(withKeys ? { voiceKeys: voiceKeys as never } : {}),
  });
  return { handlers, voiceKeys };
}

describe('the voice key channels', () => {
  it('are in the closed list of invoke channels', () => {
    for (const ch of [CH.voiceKeysGet, CH.voiceKeySet, CH.voiceKeyRemove]) expect(INVOKE_CHANNELS as readonly string[]).toContain(ch);
  });
  it('status returns only "set / not set" and the source', async () => {
    const { handlers } = setup();
    const r = await handlers.get(CH.voiceKeysGet)!(good, {});
    expect(r).toEqual({ ok: true, data: STATUS });
    expect(JSON.stringify(r)).not.toMatch(/sk-|value|mask/);
  });
  it('set and remove take one of the three own-key services and a string value', async () => {
    const { handlers, voiceKeys } = setup();
    expect((await handlers.get(CH.voiceKeySet)!(good, { provider: 'openai', value: 'sk-123456789' })).ok).toBe(true);
    expect(voiceKeys.set).toHaveBeenCalledWith('openai', 'sk-123456789');
    expect((await handlers.get(CH.voiceKeyRemove)!(good, { provider: 'yandex' })).ok).toBe(true);
    expect(voiceKeys.remove).toHaveBeenCalledWith('yandex');
    voiceKeys.set.mockClear();
    for (const bad of [{ provider: 'gemini', value: 'x'.repeat(20) }, { provider: 'evil', value: 'x'.repeat(20) }, { provider: 'openai' }, { provider: 'openai', value: 5 }, { provider: 'openai', value: 'x'.repeat(2001) }, { provider: 'openai', value: 'abcdefghij', url: 'https://evil' }]) {
      expect((await handlers.get(CH.voiceKeySet)!(good, bad)).ok, JSON.stringify(bad)).toBe(false);
    }
    expect(voiceKeys.set).not.toHaveBeenCalled();
  });
  it('a refusal of the key service reaches the window as a plain message, other errors do not', async () => {
    const { handlers, voiceKeys } = setup();
    voiceKeys.set.mockImplementationOnce(() => {
      throw new UserFacingError('Ключ слишком короткий');
    });
    expect(await handlers.get(CH.voiceKeySet)!(good, { provider: 'openai', value: 'abcdefgh' })).toEqual({ ok: false, error: 'Ключ слишком короткий' });
    voiceKeys.set.mockImplementationOnce(() => {
      throw new Error('keyring says sk-secret');
    });
    expect(await handlers.get(CH.voiceKeySet)!(good, { provider: 'openai', value: 'abcdefgh' })).toEqual({ ok: false, error: 'internal_error' });
  });
  for (const { name, event } of evil) {
    it(`rejects a call from ${name}`, async () => {
      const { handlers, voiceKeys } = setup();
      for (const ch of [CH.voiceKeysGet, CH.voiceKeySet, CH.voiceKeyRemove]) expect(await handlers.get(ch)!(event, { provider: 'openai', value: 'abcdefghij' })).toEqual({ ok: false, error: 'forbidden' });
      expect(voiceKeys.set).not.toHaveBeenCalled();
    });
  }
  it('without the service the channels answer "Голос недоступен"', async () => {
    const { handlers } = setup(false);
    expect(await handlers.get(CH.voiceKeysGet)!(good, {})).toEqual({ ok: false, error: 'Голос недоступен' });
  });
});
