import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createAccessService, type AccessServiceDeps } from '../src/app/main/access-service.js';
import { decodeChallenge } from '../src/security/owner-challenge.js';
import { accessConfirmSchema, ENABLE_ARM_MS } from '../src/app/shared/access.js';
import { CH } from '../src/app/shared/channels.js';
import { makeTmpProject } from './helpers.js';

// Audit F2, access window: the click on "Включить" needs the code while an agent program may be running; the picture of
// the code reaches only the access window (its own channel), never the state the chat window gets.

const seq = (values: number[]) => {
  let i = 0;
  return (n: number) => values[i++ % values.length]! % n;
};

function make(over: { required?: () => boolean; stored?: Map<string, string> } = {}) {
  const p = makeTmpProject();
  const stored = over.stored ?? new Map<string, string>();
  let clock = 1_000_000;
  const svc = createAccessService({
    store: { getRaw: async (k) => stored.get(k), setRaw: async (k, v) => void stored.set(k, v) },
    actionLog: { append: () => undefined },
    zones: () => ({ sandbox: p.sandbox, protectedPaths: [join(p.root, 'data')], systemDirs: [join(p.root, 'fakewin')] }),
    profileDir: join(p.root, 'profile', 'user'),
    isStopped: () => false,
    now: () => clock,
    onChange: () => undefined,
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    challenge: { required: over.required ?? (() => true), rand: seq([8, 1, 3, 3, 7]) },
  } as AccessServiceDeps);
  return { svc, stored, advance: (ms: number) => void (clock += ms), cleanup: p.cleanup };
}

describe('F2: the access window with the code', () => {
  it('the state never carries the code or its picture; the picture comes from challenge()', async () => {
    const x = make();
    await x.svc.requestEnable(3);
    expect(JSON.stringify(x.svc.state())).not.toContain('81337');
    expect(JSON.stringify(x.svc.state())).not.toContain('bits');
    expect(decodeChallenge(x.svc.challenge()!)).toBe('81337');
    x.cleanup();
  });
  it('no picture when nothing is waiting', () => {
    const x = make();
    expect(x.svc.challenge()).toBeUndefined();
    x.cleanup();
  });
  it('a click without the code turns nothing on', async () => {
    const x = make();
    await x.svc.requestEnable(3);
    x.advance(ENABLE_ARM_MS + 1);
    expect(await x.svc.confirmEnable(3)).toEqual({ ok: false, reason: 'code_required' });
    expect(x.svc.state().level).toBe(1);
    x.cleanup();
  });
  it('the right code turns level 3 on', async () => {
    const x = make();
    await x.svc.requestEnable(3);
    x.advance(ENABLE_ARM_MS + 1);
    expect(await x.svc.confirmEnable(3, '81337')).toEqual({ ok: true });
    expect(x.svc.state().level).toBe(3);
    expect(x.svc.challenge()).toBeUndefined();
    x.cleanup();
  });
  it('wrong codes: two refused, the third cancels the request', async () => {
    const x = make();
    await x.svc.requestEnable(3);
    x.advance(ENABLE_ARM_MS + 1);
    expect(await x.svc.confirmEnable(3, '00000')).toEqual({ ok: false, reason: 'bad_code' });
    expect(await x.svc.confirmEnable(3, '00001')).toEqual({ ok: false, reason: 'bad_code' });
    expect(await x.svc.confirmEnable(3, '00002')).toEqual({ ok: false, reason: 'locked' });
    expect(x.svc.state().pending).toBeNull();
    expect(x.svc.state().level).toBe(1);
    expect(await x.svc.confirmEnable(3, '81337')).toEqual({ ok: false, reason: 'no_request' });
    x.cleanup();
  });
  it('the timer of 1.5 s still comes first', async () => {
    const x = make();
    await x.svc.requestEnable(3);
    expect(await x.svc.confirmEnable(3, '81337')).toEqual({ ok: false, reason: 'too_early' });
    x.cleanup();
  });
  it('no code is asked for while no agent program can be running', async () => {
    const x = make({ required: () => false });
    await x.svc.requestEnable(3);
    x.advance(ENABLE_ARM_MS + 1);
    expect(x.svc.challenge()).toBeUndefined();
    expect(await x.svc.confirmEnable(3)).toEqual({ ok: true });
    x.cleanup();
  });
  it('a code that became necessary after the request is asked for at the click', async () => {
    let on = false;
    const x = make({ required: () => on });
    await x.svc.requestEnable(3);
    x.advance(ENABLE_ARM_MS + 1);
    on = true;
    expect(await x.svc.confirmEnable(3)).toEqual({ ok: false, reason: 'code_required' });
    expect(x.svc.challenge()).toBeDefined();
    x.cleanup();
  });
  it('once level 3 was on, "an agent program may run" stays true after the level drops and after a restart', async () => {
    const x = make({ required: () => false });
    expect(x.svc.agentMayRun()).toBe(false);
    await x.svc.requestEnable(3);
    x.advance(ENABLE_ARM_MS + 1);
    await x.svc.confirmEnable(3);
    expect(x.svc.agentMayRun()).toBe(true);
    await x.svc.disable('user');
    expect(x.svc.state().level).toBe(1);
    expect(x.svc.agentMayRun()).toBe(true);
    const again = make({ required: () => false, stored: x.stored });
    await again.svc.load();
    expect(again.svc.agentMayRun()).toBe(true);
    x.cleanup();
    again.cleanup();
  });
});

describe('F2: the channels and the windows', () => {
  it('the confirm message takes only a five-digit code', () => {
    expect(accessConfirmSchema.safeParse({ level: 3, code: '12345' }).success).toBe(true);
    expect(accessConfirmSchema.safeParse({ level: 3 }).success).toBe(true);
    expect(accessConfirmSchema.safeParse({ level: 3, code: 'abcde' }).success).toBe(false);
    expect(accessConfirmSchema.safeParse({ level: 3, code: '12345', x: 1 }).success).toBe(false);
  });
  it('the picture channel is a channel of the access window only, not of the chat window', () => {
    const access = readFileSync('src/app/preload/access.ts', 'utf8');
    const chat = readFileSync('src/app/preload/index.ts', 'utf8');
    expect(access).toContain(`'${CH.accessChallenge}'`);
    expect(chat).not.toContain(CH.accessChallenge);
  });
  it('both windows are hidden from screen capture', () => {
    const src = readFileSync('src/app/main/index.ts', 'utf8');
    expect(src.match(/win\.setContentProtection\(true\)/g)?.length).toBe(2);
    const approval = src.slice(src.indexOf('function ensureApprovalWindow'), src.indexOf('function showApprovalWindow'));
    const access = src.slice(src.indexOf('function ensureAccessWindow'), src.indexOf('function showAccessWindow'));
    expect(approval).toContain('setContentProtection(true)');
    expect(access).toContain('setContentProtection(true)');
  });
  it('the approval service and the access service both get the rule from main', () => {
    const src = readFileSync('src/app/main/index.ts', 'utf8');
    expect(src.match(/challenge: \{ required: \(\) => challengeRequired\(\) \}/g)?.length).toBe(2);
    // stage 12 (the owner's order): with the switch "Авто" on the owner asked for no windows and no code; without it the rule is as before
    expect(src).toContain('const challengeRequired = (): boolean => autoRef?.isOn() !== true && (access.agentMayRun() || (computerRef?.automat.active() ?? false) || mcp.runningCount() > 0);');
  });
  it('the window of the code draws it from bits: no text node and no image file', () => {
    const box = readFileSync('src/app/renderer/challenge/ChallengeBox.tsx', 'utf8');
    expect(box).toContain('<canvas');
    expect(box).toContain('aria-hidden="true"');
    expect(box).not.toMatch(/<img|data:image|toDataURL/);
  });
});
