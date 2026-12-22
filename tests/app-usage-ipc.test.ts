import { describe, expect, it, vi } from 'vitest';
import { registerIpc } from '../src/app/main/ipc.js';
import { UserFacingError } from '../src/app/main/ipc-guard.js';
import { CH, INVOKE_CHANNELS } from '../src/app/shared/channels.js';

// P7: the channels of the counter. The chat window reads the numbers and sets or removes a daily cap of one provider.

const WIN = { id: 'win' };
const good = { sender: WIN, senderFrame: { url: 'magnus://app/index.html', parent: null } };
const evil = [
  { sender: WIN, senderFrame: { url: 'https://evil.example/', parent: null } },
  { sender: { id: 'x' }, senderFrame: { url: 'magnus://app/index.html', parent: null } },
  { sender: WIN, senderFrame: { url: 'magnus://app/index.html', parent: {} } },
  { sender: WIN, senderFrame: null },
];
const PANEL = { day: '2026-10-28', today: [], limits: {} };

function setup() {
  const handlers = new Map<string, (e: any, payload: unknown) => Promise<any>>();
  const usage = { panel: vi.fn(async () => PANEL), setLimit: vi.fn(async () => PANEL) };
  registerIpc({
    ipcMain: { handle: (ch: string, fn: any) => void handlers.set(ch, fn) },
    trust: { getWebContents: () => WIN, origins: ['magnus://app'] },
    log: { error: vi.fn() },
    chat: {} as never, openExternal: vi.fn(), settings: {} as never, approvalWindow: { show: vi.fn() }, permissions: {} as never, limits: {} as never, kill: {} as never,
    connections: {} as never, logs: {} as never, access: {} as never, accessWindow: { show: vi.fn() }, memory: {} as never, consent: {} as never,
    usage: usage as never, models: {} as never, autostart: {} as never,
  } as never);
  return { handlers, usage };
}

describe('the usage channels', () => {
  it('are in the closed list', () => {
    expect(INVOKE_CHANNELS as readonly string[]).toContain(CH.usageGet);
    expect(INVOKE_CHANNELS as readonly string[]).toContain(CH.usageLimitSet);
  });

  it('read the numbers and set or remove a cap through the service', async () => {
    const { handlers, usage } = setup();
    expect(await handlers.get(CH.usageGet)!(good, {})).toEqual({ ok: true, data: PANEL });
    expect((await handlers.get(CH.usageLimitSet)!(good, { provider: 'deepseek', tokens: 50_000 })).ok).toBe(true);
    expect(usage.setLimit).toHaveBeenCalledWith('deepseek', 50_000);
    expect((await handlers.get(CH.usageLimitSet)!(good, { provider: 'deepseek', tokens: null })).ok).toBe(true);
    expect(usage.setLimit).toHaveBeenLastCalledWith('deepseek', null);
  });

  it('the payload is strict', async () => {
    const { handlers, usage } = setup();
    for (const payload of [{}, { provider: 'deepseek' }, { provider: 'deepseek', tokens: '5000' }, { provider: 'deepseek', tokens: 1.5 }, { provider: 5, tokens: 5000 }, { provider: 'deepseek', tokens: 5000, extra: 1 }, undefined]) {
      expect((await handlers.get(CH.usageLimitSet)!(good, payload)).ok, JSON.stringify(payload)).toBe(false);
    }
    expect(usage.setLimit).not.toHaveBeenCalled();
  });

  it('a refusal of the service is shown as its own text', async () => {
    const { handlers, usage } = setup();
    usage.setLimit.mockRejectedValueOnce(new UserFacingError('Лимит не меньше 1000 токенов'));
    expect(await handlers.get(CH.usageLimitSet)!(good, { provider: 'groq', tokens: 5 })).toEqual({ ok: false, error: 'Лимит не меньше 1000 токенов' });
  });

  it('refuse every other sender before the service is touched', async () => {
    const { handlers, usage } = setup();
    for (const event of evil) {
      expect(await handlers.get(CH.usageGet)!(event, {})).toEqual({ ok: false, error: 'forbidden' });
      expect(await handlers.get(CH.usageLimitSet)!(event, { provider: 'groq', tokens: 5000 })).toEqual({ ok: false, error: 'forbidden' });
    }
    expect(usage.panel).not.toHaveBeenCalled();
    expect(usage.setLimit).not.toHaveBeenCalled();
  });
});
