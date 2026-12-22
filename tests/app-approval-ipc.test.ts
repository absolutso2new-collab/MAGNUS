import { describe, expect, it, vi } from 'vitest';
import { registerApprovalIpc } from '../src/app/main/approval-ipc.js';
import { APPROVAL_INVOKE_CHANNELS, CH, INVOKE_CHANNELS } from '../src/app/shared/channels.js';

const APPROVAL_WIN = { id: 'approval-window' };
const CHAT_WIN = { id: 'chat-window' };
const ev = (sender: unknown, url = 'magnus://app/approval.html', parent: unknown = null) => ({ sender, senderFrame: { url, parent } });

function setup(result: unknown = { ok: true }) {
  const handlers = new Map<string, (e: any, payload: unknown) => Promise<any>>();
  const service = {
    snapshot: vi.fn(() => ({ views: [{ id: 'ap1' }], now: 123 })),
    decide: vi.fn(async () => result),
  };
  const kill = { kill: vi.fn(async () => ({ alreadyStopped: false, steps: [], errors: [], rejectedApprovals: 0 })) };
  registerApprovalIpc({
    ipcMain: { handle: (ch: string, fn: any) => void handlers.set(ch, fn) },
    // ONLY the approval window is trusted here: the chat window is a different web contents
    trust: { getWebContents: () => APPROVAL_WIN, origins: ['magnus://app'] },
    log: { error: vi.fn() },
    service: service as never,
    kill: kill as never,
  });
  return { handlers, service, kill };
}

describe('the approval channels', () => {
  it('are separate from the chat channels', () => {
    for (const ch of APPROVAL_INVOKE_CHANNELS) expect(INVOKE_CHANNELS as readonly string[]).not.toContain(ch);
  });

  it('registers exactly the declared approval channels', () => {
    const { handlers } = setup();
    expect([...handlers.keys()].sort()).toEqual([...APPROVAL_INVOKE_CHANNELS].sort());
  });

  it('the approval window gets the snapshot and can decide', async () => {
    const { handlers, service } = setup();
    expect(await handlers.get(CH.approvalSnapshot)!(ev(APPROVAL_WIN), {})).toEqual({ ok: true, data: { views: [{ id: 'ap1' }], now: 123 } });
    expect(await handlers.get(CH.approvalDecide)!(ev(APPROVAL_WIN), { id: 'ap1', decision: 'allow' })).toEqual({ ok: true, data: { ok: true } });
    expect(service.decide).toHaveBeenCalledWith('ap1', 'allow', 'user', undefined);
  });

  it('THE CHAT WINDOW CANNOT DECIDE: a request from it is refused and nothing is decided', async () => {
    const { handlers, service, kill } = setup();
    for (const ch of APPROVAL_INVOKE_CHANNELS) {
      expect(await handlers.get(ch)!(ev(CHAT_WIN, 'magnus://app/index.html'), { id: 'ap1', decision: 'allow' }), ch).toEqual({ ok: false, error: 'forbidden' });
    }
    expect(service.decide).not.toHaveBeenCalled();
    expect(service.snapshot).not.toHaveBeenCalled();
    expect(kill.kill).not.toHaveBeenCalled();
  });

  it('the approval window has its own emergency stop: it kills with the source "approval_window"', async () => {
    const { handlers, kill } = setup();
    expect((await handlers.get(CH.approvalKill)!(ev(APPROVAL_WIN), {})).ok).toBe(true);
    expect(kill.kill).toHaveBeenCalledWith('approval_window');
  });

  it('the emergency stop takes no payload (it cannot be told a source)', async () => {
    const { handlers, kill } = setup();
    expect(await handlers.get(CH.approvalKill)!(ev(APPROVAL_WIN), { source: 'hotkey' })).toEqual({ ok: false, error: 'invalid_request' });
    expect(kill.kill).not.toHaveBeenCalled();
  });

  for (const [name, event] of Object.entries({
    'foreign origin': ev(APPROVAL_WIN, 'https://evil.example/approval.html'),
    'sub frame': ev(APPROVAL_WIN, 'magnus://app/approval.html', {}),
    'no frame': { sender: APPROVAL_WIN, senderFrame: null },
  })) {
    it(`refuses ${name}`, async () => {
      const { handlers, service } = setup();
      expect(await handlers.get(CH.approvalDecide)!(event, { id: 'ap1', decision: 'allow' })).toEqual({ ok: false, error: 'forbidden' });
      expect(service.decide).not.toHaveBeenCalled();
    });
  }

  for (const bad of [{ id: 'ap1' }, { id: 'ap1', decision: 'yes' }, { id: '', decision: 'allow' }, { id: 5, decision: 'allow' }, { id: 'ap1', decision: 'allow', extra: 1 }, { id: 'x'.repeat(100), decision: 'allow' }, null, 'allow']) {
    it(`rejects a bad decision payload ${JSON.stringify(bad)}`, async () => {
      const { handlers, service } = setup();
      expect(await handlers.get(CH.approvalDecide)!(ev(APPROVAL_WIN), bad)).toEqual({ ok: false, error: 'invalid_request' });
      expect(service.decide).not.toHaveBeenCalled();
    });
  }

  it('the decision cannot carry arguments, a hash or a tool name (only the id and allow/decline)', async () => {
    const { handlers, service } = setup();
    const r = await handlers.get(CH.approvalDecide)!(ev(APPROVAL_WIN), { id: 'ap1', decision: 'allow', argsHash: 'f'.repeat(64), args: { path: '../x' } });
    expect(r).toEqual({ ok: false, error: 'invalid_request' });
    expect(service.decide).not.toHaveBeenCalled();
  });

  it('a refusal from the service (too early, closed) is passed on as a result, not as an error', async () => {
    const { handlers } = setup({ ok: false, reason: 'too_early' });
    expect(await handlers.get(CH.approvalDecide)!(ev(APPROVAL_WIN), { id: 'ap1', decision: 'allow' })).toEqual({ ok: true, data: { ok: false, reason: 'too_early' } });
  });
});
