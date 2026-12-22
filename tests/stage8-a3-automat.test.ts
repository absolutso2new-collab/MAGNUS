import { describe, expect, it, vi } from 'vitest';
import { createAutomatService } from '../src/app/main/computer/automat-service.js';
import { classifyDanger } from '../src/security/danger-check.js';
import { createOwnerAsk } from '../src/app/main/computer/owner-ask.js';
import { hashToolArgs } from '../src/security/approval-hash.js';
import { AUTOMAT_CONSENT_TEXT, automatSettingsPatchSchema, DEFAULT_AUTOMAT_SETTINGS } from '../src/app/shared/computer.js';

function setup(over: { level3?: boolean; answer?: 'allow' | 'decline' | 'timeout'; saved?: string } = {}) {
  let now = 1_000_000;
  const raw = new Map<string, string>();
  if (over.saved) raw.set('automat_settings', over.saved);
  const log: { tool: string; args: unknown }[] = [];
  const ended: string[] = [];
  const asks: unknown[] = [];
  const svc = createAutomatService({
    store: { getRaw: async (k) => raw.get(k), setRaw: async (k, v) => void raw.set(k, v) },
    actionLog: { append: (e) => void log.push(e as never) },
    now: () => now,
    isStopped: () => false,
    level3: () => over.level3 ?? true,
    writeOn: () => true,
    askOwner: async (a) => {
      asks.push(a);
      return over.answer ?? 'allow';
    },
    onChange: () => undefined,
    onEnded: (why) => void ended.push(why),
  });
  return { svc, log, ended, asks, raw, tick: (ms: number) => void (now += ms) };
}

describe('A3: turning the mode on', () => {
  it('one window of consent with the exact text; nothing starts without the click', async () => {
    const a = setup({ answer: 'decline' });
    await a.svc.load();
    expect(await a.svc.start()).toMatchObject({ ok: false });
    expect(a.svc.active()).toBe(false);
    expect(JSON.stringify(a.asks[0])).toContain(AUTOMAT_CONSENT_TEXT);
    const b = setup();
    await b.svc.load();
    expect(await b.svc.start()).toMatchObject({ ok: true });
    expect(b.svc.active()).toBe(true);
    expect(b.asks).toHaveLength(1);
  });
  it('needs level 3: the window is not even shown', async () => {
    const a = setup({ level3: false });
    await a.svc.load();
    expect(await a.svc.start()).toMatchObject({ ok: false, reason: 'level3' });
    expect(a.asks).toHaveLength(0);
  });
  it('the journal has the start and the end', async () => {
    const a = setup();
    await a.svc.load();
    await a.svc.start();
    a.svc.stop('owner');
    expect(a.log.map((l) => l.tool)).toEqual(['automat:start', 'automat:stop']);
  });
});

describe('A3(д): the budget of the session', () => {
  it('time: the session ends by itself', async () => {
    const a = setup();
    await a.svc.load();
    await a.svc.start();
    a.tick(59 * 60_000);
    a.svc.tick();
    expect(a.svc.active()).toBe(true);
    a.tick(2 * 60_000);
    a.svc.tick();
    expect(a.svc.active()).toBe(false);
    expect(a.ended).toEqual(['time']);
  });
  it('steps: the 301st is refused and ends the session', async () => {
    const a = setup();
    await a.svc.load();
    await a.svc.start();
    for (let i = 0; i < 300; i++) expect(a.svc.spend('step')).toBe(true);
    expect(a.svc.spend('step')).toBe(false);
    expect(a.svc.active()).toBe(false);
    expect(a.ended).toEqual(['steps']);
  });
  it('Claude Code: 3 by default; the fourth is refused, the session goes on', async () => {
    const a = setup();
    await a.svc.load();
    await a.svc.start();
    for (let i = 0; i < 3; i++) expect(a.svc.spend('claude')).toBe(true);
    expect(a.svc.spend('claude')).toBe(false);
    expect(a.svc.active()).toBe(true);
  });
  it('«без лимита» really is', async () => {
    const a = setup();
    await a.svc.load();
    await a.svc.setSettings({ minutes: null, steps: null, claudeCalls: null });
    await a.svc.start();
    a.tick(1000 * 60 * 60 * 24 * 30);
    a.svc.tick();
    for (let i = 0; i < 1000; i++) expect(a.svc.spend('step')).toBe(true);
    expect(a.svc.panelPart().endsAt).toBeNull();
    expect(a.svc.active()).toBe(true);
  });
  it('extending is the owner button: the counters start again', async () => {
    const a = setup();
    await a.svc.load();
    await a.svc.start();
    for (let i = 0; i < 301; i++) a.svc.spend('step');
    expect(a.svc.active()).toBe(false);
    expect((await a.svc.extend()).ok).toBe(true);
    expect(a.svc.active()).toBe(true);
    expect(a.svc.panelPart().stepsUsed).toBe(0);
  });
  it('a long time after the end extending is a new start, with the window', async () => {
    const a = setup();
    await a.svc.load();
    await a.svc.start();
    a.svc.stop('owner');
    a.tick(60 * 60_000);
    await a.svc.extend();
    expect(a.asks).toHaveLength(2);
  });
  it('the level going down ends the session at once', async () => {
    const a = setup();
    await a.svc.load();
    await a.svc.start();
    a.svc.levelDropped();
    expect(a.svc.active()).toBe(false);
  });
});

describe('A3(в): the agent cannot change the rules', () => {
  it('the list of what is not asked about is not part of the settings a page sends', () => {
    expect(automatSettingsPatchSchema.safeParse({ noAsk: ['payment'] }).success).toBe(false);
  });
  it('turning off a question goes only through the window of the owner', async () => {
    const a = setup({ answer: 'decline' });
    await a.svc.load();
    await a.svc.setNoAsk('payment', true);
    expect(a.svc.settings().noAsk).toEqual([]);
    const b = setup();
    await b.svc.load();
    await b.svc.setNoAsk('payment', true);
    expect(b.svc.settings().noAsk).toEqual(['payment']);
    expect(b.asks).toHaveLength(1);
    await b.svc.setNoAsk('payment', false);
    expect(b.svc.settings().noAsk).toEqual([]);
    expect(b.asks).toHaveLength(1);
  });
  it('a damaged saved value falls back to the defaults: everything is asked', async () => {
    const a = setup({ saved: '{"noAsk":["payment"],"minutes":"много"}' });
    await a.svc.load();
    expect(a.svc.settings()).toEqual(DEFAULT_AUTOMAT_SETTINGS);
  });
});

describe('A3: dangerous categories', () => {
  it.each([
    ['shell_run', { command: 'Send-MailMessage -To a@b.c -From me@x.y -Subject hi' }, 'message'],
    ['shell_run', { command: 'Set-MpPreference -DisableRealtimeMonitoring $true' }, 'windows_security'],
    ['shell_run', { command: 'netsh advfirewall set allprofiles state off' }, 'windows_security'],
    ['shell_run', { command: 'bcdedit /set testsigning on' }, 'windows_security'],
    ['shell_run', { command: 'net user bob P4ss /add' }, 'password'],
    ['type_text', { text: '4111 1111 1111 1111' }, 'payment'],
    ['ui_set_text', { element: 'e1', text: '5500005555555559' }, 'payment'],
    ['admin_run', { command: 'Set-NetFirewallProfile -Enabled False', why: 'x' }, 'windows_security'],
  ])('%s %j is %s', (tool, args, cat) => {
    expect(classifyDanger(tool, args)).toBe(cat);
  });
  it.each([
    ['shell_run', { command: 'git clone https://github.com/a/b' }],
    ['shell_run', { command: 'pip install requests' }],
    ['type_text', { text: 'hello world 12345' }],
    ['launch_app', { name: 'Блокнот' }],
  ])('%s %j is ordinary', (tool, args) => {
    expect(classifyDanger(tool, args)).toBeUndefined();
  });
});

describe('asking the owner through the existing window', () => {
  function asker() {
    const requests: { toolCallId: string; tool: string; args: unknown; runId: string }[] = [];
    const decided: unknown[] = [];
    const ask = createOwnerAsk({
      approvals: {
        request: async (r) => {
          requests.push(r);
          return { id: `a${requests.length}` };
        },
        decide: async (id, d, via) => {
          decided.push([id, d, via]);
          return { ok: true };
        },
      },
      setTimer: (fn, ms) => {
        timers.push({ fn, ms });
        return { cancel: () => undefined };
      },
    });
    const timers: { fn: () => void; ms: number }[] = [];
    return { ask, requests, decided, timers };
  }
  it('allow only with the hash of exactly these arguments', async () => {
    const t = asker();
    const args = { command: 'whoami' };
    const p = t.ask.ask({ runId: 'r', private: false, tool: 'admin_run', args });
    await new Promise((r) => setTimeout(r, 0));
    const callId = t.requests[0]!.toolCallId;
    expect(t.ask.onDecision({ runId: 'r', toolCallId: callId, approvalId: 'a1', decision: 'allow', argsHash: 'другой' })).toBe(true);
    expect(await p).toBe('decline');
    const p2 = t.ask.ask({ runId: 'r', private: false, tool: 'admin_run', args });
    await new Promise((r) => setTimeout(r, 0));
    const call2 = t.requests[1]!.toolCallId;
    t.ask.onDecision({ runId: 'r', toolCallId: call2, approvalId: 'a2', decision: 'allow', argsHash: hashToolArgs('admin_run', args) });
    expect(await p2).toBe('allow');
  });
  it('a decision about a call of the agent itself is not taken', () => {
    const t = asker();
    expect(t.ask.onDecision({ runId: 'r', toolCallId: 'model-call-1', approvalId: 'a', decision: 'allow', argsHash: 'x' })).toBe(false);
  });
  it('no answer in the given time: the request is closed and the answer is "timeout"', async () => {
    const t = asker();
    const p = t.ask.ask({ runId: 'r', private: false, tool: 'admin_run', args: {}, timeoutMs: 60_000 });
    await new Promise((r) => setTimeout(r, 0));
    expect(t.timers[0]!.ms).toBe(60_000);
    t.timers[0]!.fn();
    expect(await p).toBe('timeout');
    expect(t.decided).toEqual([['a1', 'decline', 'timer']]);
  });
  it('closing everything answers decline to whoever waits', async () => {
    const t = asker();
    const fn = vi.fn();
    void t.ask.ask({ runId: 'r', private: false, tool: 'x', args: {} }).then(fn);
    await new Promise((r) => setTimeout(r, 0));
    t.ask.onDecision({ runId: 'r', toolCallId: t.requests[0]!.toolCallId, approvalId: 'a1', decision: 'decline', argsHash: '' });
    await new Promise((r) => setTimeout(r, 0));
    expect(fn).toHaveBeenCalledWith('decline');
  });
});
