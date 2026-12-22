import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createAdminLimiter } from '../src/app/main/computer/admin-limiter.js';
import { createClaudeCode } from '../src/app/main/computer/claude-code.js';
import { createComputerService, type ComputerDeps } from '../src/app/main/computer/computer-service.js';
import { createComputerStack } from '../src/app/main/computer/stack.js';
import { createShell } from '../src/app/main/computer/shell-session.js';
import { DEFAULT_AUTOMAT_SETTINGS, type AutomatSettings, type ComputerCallMessage } from '../src/app/shared/computer.js';
import { defaultZoneConfig } from '../src/security/zones.js';
import { createFakeHost, type FakeChild } from './helpers/fake-host.js';

// Audit F6 (admin_run as administrator passes the same gate), F7 (the stop ends Claude Code), F9 (no Claude Code in "Приватно").

let dir: string;
let app: string;
let work: string;
beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'magnus-s11-'));
  app = path.join(dir, 'App');
  work = path.join(dir, 'WORK');
  mkdirSync(path.join(app, 'data'), { recursive: true });
  mkdirSync(path.join(app, 'sandbox'), { recursive: true });
  mkdirSync(work, { recursive: true });
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const MARK = /__MAGNUS_END_([A-Za-z0-9]+)__/;

function setup(over: Partial<ComputerDeps> & { auto?: boolean; answer?: 'allow' | 'decline' | 'timeout'; spendOk?: boolean } = {}) {
  const journal: { tool: string; args: unknown; decision: string; result: unknown }[] = [];
  const asks: { tool: string; args: Record<string, unknown> }[] = [];
  const spent: string[] = [];
  const settings: AutomatSettings = { ...DEFAULT_AUTOMAT_SETTINGS, workDir: work };
  const host = createFakeHost({
    onSpawn: (c) => {
      const w = c.write.bind(c);
      c.write = (t) => {
        w(t);
        const m = MARK.exec(t);
        if (m) setTimeout(() => c.emitOut(`out\n__MAGNUS_END_${m[1]}__ 0 ${work}\n`), 0);
      };
    },
  });
  const shell = createShell({ host, env: () => ({}), isCwdAllowed: () => true });
  const claudeRun = vi.fn(async () => ({ ok: true, text: 'done' }));
  const deps: ComputerDeps = {
    host,
    shell,
    zones: () => defaultZoneConfig(app, {}),
    env: () => ({ PATH: 'x' }),
    actionLog: { append: (e) => void journal.push(e as never) },
    isStopped: () => false,
    access: () => ({ level: 3, cloudFiles: true }),
    writeOn: () => true,
    readOn: () => true,
    automat: { active: () => over.auto ?? true, spend: (w) => (spent.push(w), over.spendOk !== false), settings: () => settings, note: () => undefined },
    askOwner: async (a) => {
      asks.push(a as never);
      return over.answer ?? 'allow';
    },
    secrets: () => [],
    secretNames: () => [],
    isElevated: () => false,
    admin: { run: async () => ({ ok: false as const, denied: 'timeout' as const }), restart: async () => ({ ok: false as const, denied: 'timeout' as const }), limiter: createAdminLimiter({ now: () => 0, retryMin: () => 10 }) },
    claude: { run: claudeRun },
    apps: { list: () => [] },
    snapshots: { make: vi.fn(async () => ({ ok: true, text: 'снимок' })) },
    mkdir: () => undefined,
    onChange: () => undefined,
    ...over,
  };
  return { svc: createComputerService(deps), journal, asks, host, spent, deps, claudeRun };
}
const call = (tool: string, args: Record<string, unknown>, localOnly = false): ComputerCallMessage => ({ type: 'computer_call', callId: 'c1', runId: 'r1', toolCallId: 't1', tool: tool as never, args, localOnly });

describe('F6: admin_run in an elevated Magnus passes the gate like shell_run', () => {
  it('outside a session the owner is asked, and "no" runs nothing', async () => {
    const t = setup({ isElevated: () => true, auto: false, answer: 'decline' });
    const r = await t.svc.call(call('admin_run', { command: 'whoami', why: 'x' }));
    expect(r.ok).toBe(false);
    expect(t.asks.map((a) => a.tool)).toEqual(['admin_run']);
    expect(t.host.children).toHaveLength(0);
  });
  it('outside a session "yes" runs it in the terminal, and the journal has the entry', async () => {
    const t = setup({ isElevated: () => true, auto: false });
    expect((await t.svc.call(call('admin_run', { command: 'whoami', why: 'x' }))).ok).toBe(true);
    expect(t.asks).toHaveLength(1);
    expect(t.host.children).toHaveLength(1);
    expect(t.journal.some((j) => j.tool === 'computer:admin_run' && j.decision === 'approved')).toBe(true);
  });
  it('in a session a step is spent and no window opens for an ordinary command', async () => {
    const t = setup({ isElevated: () => true });
    expect((await t.svc.call(call('admin_run', { command: 'whoami', why: 'x' }))).ok).toBe(true);
    expect(t.spent).toEqual(['step']);
    expect(t.asks).toHaveLength(0);
  });
  it('in a session a dangerous category still asks, and "no" runs nothing', async () => {
    const t = setup({ isElevated: () => true, answer: 'decline' });
    const r = await t.svc.call(call('admin_run', { command: 'Set-MpPreference -DisableRealtimeMonitoring $true', why: 'x' }));
    expect(r.ok).toBe(false);
    expect(t.asks).toHaveLength(1);
    expect(t.host.children).toHaveLength(0);
  });
  it('a spent budget stops it', async () => {
    const t = setup({ isElevated: () => true, spendOk: false });
    expect((await t.svc.call(call('admin_run', { command: 'whoami', why: 'x' }))).ok).toBe(false);
    expect(t.host.children).toHaveLength(0);
  });
  it('the boundaries still hold as administrator', async () => {
    const t = setup({ isElevated: () => true });
    expect((await t.svc.call(call('admin_run', { command: 'schtasks /create /tn x /tr y', why: 'x' }))).ok).toBe(false);
    expect(t.host.children).toHaveLength(0);
  });
});

describe('F9: Claude Code is not used in "Приватно"', () => {
  it('a private run is refused with a plain reason; nothing runs, nothing is spent, nobody is asked', async () => {
    const t = setup();
    const r = await t.svc.call(call('claude_code_run', { task: 'x' }, true));
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/Приватно/);
    expect(t.claudeRun).not.toHaveBeenCalled();
    expect(t.spent).not.toContain('claude');
    expect(t.asks).toHaveLength(0);
  });
  it('the refusal is in the journal', async () => {
    const t = setup();
    await t.svc.call(call('claude_code_run', { task: 'тайное задание' }, true));
    expect(t.journal.some((j) => j.tool === 'computer:claude_code_run' && j.decision === 'denied')).toBe(true);
    expect(JSON.stringify(t.journal)).not.toContain('тайное задание');
  });
  it('a run that may use the cloud still works', async () => {
    const t = setup();
    expect((await t.svc.call(call('claude_code_run', { task: 'x' }))).ok).toBe(true);
    expect(t.claudeRun).toHaveBeenCalledTimes(1);
  });
});

describe('F7: the stop ends the whole tree of Claude Code', () => {
  function claude(over: { startedAfterStop?: boolean } = {}) {
    const host = createFakeHost({ fixed: (command) => (command === 'where.exe' ? { code: 0, stdout: 'C:\\bin\\claude.exe\r\n', stderr: '' } : { code: 0, stdout: '2.1.300', stderr: '' }) });
    const cc = createClaudeCode({ host, env: () => ({}), settingsFile: 'C:\\d\\s.json', writeSettings: () => undefined, denyPaths: () => [], mode: () => 'auto' });
    return { host, cc };
  }
  const settle = () => new Promise((r) => setTimeout(r, 0));
  it('stopAll kills every running child and the run answers "stopped"', async () => {
    const { host, cc } = claude();
    const a = cc.run({ task: 'a', cwd: 'C:\\w' });
    const b = cc.run({ task: 'b', cwd: 'C:\\w' });
    await settle();
    expect(host.children).toHaveLength(2);
    await cc.stopAll();
    expect(host.children.every((c: FakeChild) => c.killed)).toBe(true);
    const [ra, rb] = await Promise.all([a, b]);
    expect(ra.ok).toBe(false);
    expect(rb.ok).toBe(false);
    expect(ra.text).toMatch(/останов/i);
  });
  it('a run that was still looking for the program when the stop came never starts', async () => {
    const { host, cc } = claude();
    const run = cc.run({ task: 'a', cwd: 'C:\\w' });
    await cc.stopAll();
    const r = await run;
    expect(r.ok).toBe(false);
    expect(host.children).toHaveLength(0);
  });
  it('after the stop a new run is possible again', async () => {
    const { host, cc } = claude();
    await cc.stopAll();
    const run = cc.run({ task: 'a', cwd: 'C:\\w' });
    await settle();
    expect(host.children).toHaveLength(1);
    host.children[0]!.emitOut(JSON.stringify({ result: 'ok', is_error: false }));
    host.children[0]!.exit(0);
    expect((await run).ok).toBe(true);
  });
  it('a child that finished is no longer tracked: stopAll does not touch it', async () => {
    const { host, cc } = claude();
    const run = cc.run({ task: 'a', cwd: 'C:\\w' });
    await settle();
    host.children[0]!.emitOut(JSON.stringify({ result: 'ok', is_error: false }));
    host.children[0]!.exit(0);
    await run;
    await cc.stopAll();
    expect(host.children[0]!.killed).toBe(false);
  });
  it('the stop of the whole computer stack stops Claude Code', async () => {
    const host = createFakeHost({ fixed: (command) => (command === 'where.exe' ? { code: 0, stdout: 'C:\\bin\\claude.exe\r\n', stderr: '' } : { code: 0, stdout: '2.1.300', stderr: '' }) });
    const store = new Map<string, string>();
    const stack = createComputerStack({
      dataDir: dir,
      installDir: '',
      packaged: false,
      exePath: 'C:\\m\\Magnus.exe',
      zones: () => defaultZoneConfig(app, {}),
      parentEnv: { PATH: 'x' },
      store: { getRaw: async (k: string) => store.get(k), setRaw: async (k: string, v: string) => void store.set(k, v) },
      actionLog: { append: () => undefined },
      isStopped: () => false,
      access: () => ({ level: 3, cloudFiles: true }),
      readOn: () => true,
      writeOn: () => true,
      secrets: () => [],
      secretNames: () => [],
      selfImages: () => [],
      selfPids: () => [],
      approvals: () => ({ request: async () => ({ id: 'x' }), decide: async () => undefined }),
      onWaitingOwner: () => undefined,
      onUacWait: () => undefined,
      activeTask: () => undefined,
      onSessionEnded: () => undefined,
      onChange: () => undefined,
      releaseLock: () => undefined,
      takeLock: () => undefined,
      quit: () => undefined,
      host,
    } as never);
    const run = stack.claude.run({ task: 'a', cwd: 'C:\\w' });
    await settle();
    expect(host.children.some((c: FakeChild) => c.spec.command.endsWith('claude.exe'))).toBe(true);
    await stack.stopAll();
    expect(host.children.filter((c: FakeChild) => c.spec.command.endsWith('claude.exe')).every((c: FakeChild) => c.killed)).toBe(true);
    expect((await run).ok).toBe(false);
  });
});
