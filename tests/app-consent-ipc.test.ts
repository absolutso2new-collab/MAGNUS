import { describe, expect, it, vi } from 'vitest';
import { registerIpc } from '../src/app/main/ipc.js';
import { UserFacingError } from '../src/app/main/ipc-guard.js';
import { CH, INVOKE_CHANNELS } from '../src/app/shared/channels.js';

// P5: the channels of the consent. The chat window may read it and give or take it back for one provider.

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
  const consent = { state: vi.fn(() => ({ deepseek: false, openrouter: false })), set: vi.fn(async () => ({ deepseek: true, openrouter: false })) };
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
    consent: consent as never, usage: {} as never, models: {} as never, autostart: {} as never,
  } as never);
  return { handlers, consent };
}

describe('the consent channels', () => {
  it('are in the closed list', () => {
    expect(INVOKE_CHANNELS as readonly string[]).toContain(CH.consentGet);
    expect(INVOKE_CHANNELS as readonly string[]).toContain(CH.consentSet);
  });

  it('read the state and change it for one provider through the service', async () => {
    const { handlers, consent } = setup();
    expect(await handlers.get(CH.consentGet)!(good, {})).toEqual({ ok: true, data: { deepseek: false, openrouter: false } });
    expect(await handlers.get(CH.consentSet)!(good, { provider: 'deepseek', value: true })).toEqual({ ok: true, data: { deepseek: true, openrouter: false } });
    expect(consent.set).toHaveBeenCalledWith('deepseek', true);
  });

  it('the payload is strict', async () => {
    const { handlers, consent } = setup();
    for (const payload of [{}, { provider: 'deepseek' }, { provider: 'deepseek', value: 'true' }, { provider: 5, value: true }, { provider: 'deepseek', value: true, extra: 1 }, { provider: 'x'.repeat(33), value: true }, undefined]) {
      expect((await handlers.get(CH.consentSet)!(good, payload)).ok, JSON.stringify(payload)).toBe(false);
    }
    expect(consent.set).not.toHaveBeenCalled();
  });

  it('a refusal of the service is shown as its own text', async () => {
    const { handlers, consent } = setup();
    consent.set.mockRejectedValueOnce(new UserFacingError('Этот провайдер не требует согласия'));
    expect(await handlers.get(CH.consentSet)!(good, { provider: 'groq', value: true })).toEqual({ ok: false, error: 'Этот провайдер не требует согласия' });
  });

  it('refuse every other sender before the service is touched', async () => {
    const { handlers, consent } = setup();
    for (const event of evil) {
      expect(await handlers.get(CH.consentGet)!(event, {})).toEqual({ ok: false, error: 'forbidden' });
      expect(await handlers.get(CH.consentSet)!(event, { provider: 'deepseek', value: true })).toEqual({ ok: false, error: 'forbidden' });
    }
    expect(consent.state).not.toHaveBeenCalled();
    expect(consent.set).not.toHaveBeenCalled();
  });
});
