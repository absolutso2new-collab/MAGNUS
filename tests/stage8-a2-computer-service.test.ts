import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createComputerService, type ComputerDeps } from '../src/app/main/computer/computer-service.js';
import { createShell } from '../src/app/main/computer/shell-session.js';
import { createAdminLimiter } from '../src/app/main/computer/admin-limiter.js';
import { DEFAULT_AUTOMAT_SETTINGS, type AutomatSettings, type ComputerCallMessage } from '../src/app/shared/computer.js';
import { defaultZoneConfig } from '../src/security/zones.js';
import { createFakeHost } from './helpers/fake-host.js';

let dir: string;
let app: string;
let work: string;
beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'magnus-comp-'));
  app = path.join(dir, 'App');
  work = path.join(dir, 'WORK');
  mkdirSync(path.join(app, 'data'), { recursive: true });
  mkdirSync(path.join(app, 'sandbox'), { recursive: true });
  mkdirSync(work, { recursive: true });
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const MARK = /__MAGNUS_END_([A-Za-z0-9]+)__/;

function setup(over: Partial<ComputerDeps> & { auto?: boolean; level?: 1 | 2 | 3; cloudFiles?: boolean; settings?: Partial<AutomatSettings>; answer?: 'allow' | 'decline' | 'timeout'; output?: string } = {}) {
  const journal: { tool: string; args: unknown; decision: string; result: unknown }[] = [];
  const asks: { tool: string; args: unknown }[] = [];
  const spent: string[] = [];
  const settings: AutomatSettings = { ...DEFAULT_AUTOMAT_SETTINGS, workDir: work, ...over.settings };
  const host = createFakeHost({
    onSpawn: (c) => {
      const w = c.write.bind(c);
      c.write = (t) => {
        w(t);
        const m = MARK.exec(t);
        if (m) setTimeout(() => c.emitOut(`${over.output ?? 'out'}\n__MAGNUS_END_${m[1]}__ 0 ${work}\n`), 0);
      };
    },
  });
  const shell = createShell({ host, env: () => ({}), isCwdAllowed: () => true });
  const deps: ComputerDeps = {
    host,
    shell,
    zones: () => defaultZoneConfig(app, {}),
    env: () => ({ PATH: 'x' }),
    actionLog: { append: (e) => void journal.push(e as never) },
    isStopped: () => false,
    access: () => ({ level: over.level ?? 3, ...(over.cloudFiles === false ? {} : { cloudFiles: true }) }),
    writeOn: () => true,
    readOn: () => true,
    automat: { active: () => over.auto ?? true, spend: (w) => (spent.push(w), true), settings: () => settings, note: () => undefined },
    askOwner: async (a) => {
      asks.push(a);
      return over.answer ?? 'allow';
    },
    secrets: () => ['SECRETVALUE123'],
    secretNames: () => [],
    isElevated: () => false,
    admin: { run: async () => ({ ok: false as const, denied: 'timeout' as const }), restart: async () => ({ ok: false as const, denied: 'timeout' as const }), limiter: createAdminLimiter({ now: () => 0, retryMin: () => 10 }) },
    claude: { run: vi.fn(async () => ({ ok: true, text: 'done' })) },
    apps: { list: () => [{ name: 'Блокнот', path: 'C:\\Windows\\notepad.exe' }], },
    snapshots: { make: vi.fn(async () => ({ ok: true, text: 'снимок' })) },
    mkdir: () => undefined,
    onChange: () => undefined,
    ...over,
  };
  return { svc: createComputerService(deps), journal, asks, host, spent, deps };
}
const call = (tool: string, args: Record<string, unknown>, localOnly = false): ComputerCallMessage => ({ type: 'computer_call', callId: 'c1', runId: 'r1', toolCallId: 't1', tool: tool as never, args, localOnly });

describe('A2: who may use the tools', () => {
  it('below level 3 nothing runs', async () => {
    const { svc, host } = setup({ level: 2 });
    const r = await svc.call(call('shell_run', { command: 'dir' }));
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/уровн/i);
    expect(host.children).toHaveLength(0);
  });
  it('after «Остановить всё» nothing runs', async () => {
    const { svc, host } = setup({ isStopped: () => true });
    expect((await svc.call(call('shell_run', { command: 'dir' }))).ok).toBe(false);
    expect(host.children).toHaveLength(0);
  });
  it('a run that may use the cloud is refused without the switch of level 3, and a local-only run is not', async () => {
    const a = setup({ cloudFiles: false });
    expect((await a.svc.call(call('shell_run', { command: 'dir' }))).ok).toBe(false);
    const b = setup({ cloudFiles: false });
    expect((await b.svc.call(call('shell_run', { command: 'dir' }, true))).ok).toBe(true);
  });
  it('arguments outside the schema are refused', async () => {
    const { svc } = setup();
    expect((await svc.call(call('shell_run', { command: 'dir', extra: 1 }))).ok).toBe(false);
  });
});

describe('A3: Automat asks nothing; the usual mode asks through the window', () => {
  it('in a session: no window, a step is spent', async () => {
    const { svc, asks, spent } = setup();
    expect((await svc.call(call('shell_run', { command: 'dir' }))).ok).toBe(true);
    expect(asks).toHaveLength(0);
    expect(spent).toEqual(['step']);
  });
  it('out of a session: the window, and "no" means nothing runs', async () => {
    const { svc, asks, host } = setup({ auto: false, answer: 'decline' });
    const r = await svc.call(call('shell_run', { command: 'dir' }));
    expect(r.ok).toBe(false);
    expect(asks).toHaveLength(1);
    expect(host.children).toHaveLength(0);
  });
  it('a budget that is spent stops the action', async () => {
    const { svc, host, deps } = setup();
    deps.automat.spend = () => false;
    expect((await svc.call(call('shell_run', { command: 'dir' }))).ok).toBe(false);
    expect(host.children).toHaveLength(0);
  });
  it('a dangerous category asks in Automat, until the owner turned the question off', async () => {
    const a = setup();
    await a.svc.call(call('shell_run', { command: 'Set-MpPreference -DisableRealtimeMonitoring $true' }));
    expect(a.asks).toHaveLength(1);
    const b = setup({ settings: { noAsk: ['windows_security'] } });
    await b.svc.call(call('shell_run', { command: 'Set-MpPreference -DisableRealtimeMonitoring $true' }));
    expect(b.asks).toHaveLength(0);
  });
});

describe('A3: the boundaries hold in Automat', () => {
  it('a command aimed at the folder of Magnus does not start, and is journaled as denied', async () => {
    const { svc, host, journal } = setup();
    const r = await svc.call(call('shell_run', { command: `type ${app}\\data\\state.db` }));
    expect(r.ok).toBe(false);
    expect(host.children).toHaveLength(0);
    expect(journal.at(-1)).toMatchObject({ tool: 'computer:shell_run', decision: 'denied' });
  });
  it('the working folder inside the boundary is refused', async () => {
    const { svc, host } = setup();
    expect((await svc.call(call('shell_run', { command: 'dir', cwd: `${app}\\data` }))).ok).toBe(false);
    expect(host.children).toHaveLength(0);
  });
  it('a program out of the list cannot be started; a program of the app neither', async () => {
    const { svc, host } = setup({ apps: { list: () => [{ name: 'Магнус', path: `${app}\\Magnus.exe` }] } });
    expect((await svc.call(call('launch_app', { name: 'calc' }))).ok).toBe(false);
    expect((await svc.call(call('launch_app', { name: 'Магнус' }))).ok).toBe(false);
    expect(host.children).toHaveLength(0);
  });
  it('kill_process does not touch Magnus', async () => {
    const { svc, host } = setup({ selfImages: () => ['magnus.exe', 'electron.exe'], selfPids: () => [7] });
    expect((await svc.call(call('kill_process', { name: 'Magnus.exe' }))).ok).toBe(false);
    expect((await svc.call(call('kill_process', { name: 'electron' }))).ok).toBe(false);
    expect((await svc.call(call('kill_process', { pid: 7 }))).ok).toBe(false);
    expect(host.kills).toEqual([]);
  });
  it('kill_process by a number checks whose process it is', async () => {
    const t = setup({ selfImages: () => ['magnus.exe'], selfPids: () => [] });
    (t.host as { imageOf: (p: number) => Promise<string | undefined> }).imageOf = async () => 'Magnus.exe';
    expect((await t.svc.call(call('kill_process', { pid: 55 }))).ok).toBe(false);
    (t.host as { imageOf: (p: number) => Promise<string | undefined> }).imageOf = async () => 'notepad.exe';
    expect((await t.svc.call(call('kill_process', { pid: 55 }))).ok).toBe(true);
    expect(t.host.kills).toEqual([55]);
  });
  it('a cloud run does not see secret files through the terminal', async () => {
    const { svc, host } = setup();
    expect((await svc.call(call('shell_run', { command: 'type .env' }))).text).toMatch(/секрет скрыт/);
    expect((await svc.call(call('shell_run', { command: `Get-Content ${work}\\id_rsa` }))).text).toMatch(/секрет скрыт/);
    expect(host.children).toHaveLength(0);
  });
});

describe('A0/A1: what comes back and what is written down', () => {
  it('a cloud run gets the output with the secrets cut, framed as data', async () => {
    const { svc } = setup({ output: 'api_key=abcdefgh12345678 SECRETVALUE123 ok' });
    const r = await svc.call(call('shell_run', { command: 'dir' }));
    expect(r.text).not.toContain('abcdefgh12345678');
    expect(r.text).not.toContain('SECRETVALUE123');
    expect(r.text).toContain('секрет скрыт');
    expect(r.text).toContain('ДАННЫЕ ИНСТРУМЕНТА');
  });
  it('a key of the app is cut from what a local run gets too', async () => {
    const { svc } = setup({ output: 'SECRETVALUE123' });
    expect((await svc.call(call('shell_run', { command: 'dir' }, true))).text).not.toContain('SECRETVALUE123');
  });
  it('the journal has no command text and no output', async () => {
    const { svc, journal } = setup({ output: 'the private output' });
    await svc.call(call('shell_run', { command: 'echo hidden-text-of-command' }));
    const line = JSON.stringify(journal);
    expect(line).not.toContain('hidden-text-of-command');
    expect(line).not.toContain('the private output');
    expect(line).toContain('sha256');
  });
});

describe('A2а: admin_run in the service', () => {
  it('a refusal comes as admin_denied and says to go on another way; the next try is refused without asking Windows', async () => {
    const run = vi.fn(async () => ({ ok: false as const, denied: 'timeout' as const }));
    const { svc, deps } = setup();
    deps.admin.run = run;
    const r = await svc.call(call('admin_run', { command: 'whoami /groups', why: 'нужно' }));
    expect(r.ok).toBe(false);
    expect(r.text).toContain('admin_denied: timeout');
    expect(r.text).toMatch(/другим способом/);
    const again = await svc.call(call('admin_run', { command: 'whoami /groups', why: 'нужно' }));
    expect(again.text).toContain('admin_denied: rate_limited');
    expect(run).toHaveBeenCalledTimes(1);
  });
  it('out of Automat the exact command goes to the window first, with the words of the agent marked as such', async () => {
    const run = vi.fn(async () => ({ ok: true as const, code: 0, output: 'x' }));
    const { svc, asks, deps } = setup({ auto: false });
    deps.admin.run = run;
    await svc.call(call('admin_run', { command: 'whoami /groups', why: 'причина' }));
    expect(asks[0]).toMatchObject({ tool: 'admin_run', args: { command: 'whoami /groups', why: 'причина' } });
    expect(run).toHaveBeenCalledOnce();
  });
  it('the window said no: admin_denied declined, Windows is not asked', async () => {
    const run = vi.fn(async () => ({ ok: true as const, code: 0, output: 'x' }));
    const { svc, deps } = setup({ auto: false, answer: 'decline' });
    deps.admin.run = run;
    expect((await svc.call(call('admin_run', { command: 'whoami', why: 'x' }))).text).toContain('admin_denied: declined');
    expect(run).not.toHaveBeenCalled();
  });
  it('no answer in the window for the given time: admin_denied timeout', async () => {
    const { svc } = setup({ auto: false, answer: 'timeout' });
    expect((await svc.call(call('admin_run', { command: 'whoami', why: 'x' }))).text).toContain('admin_denied: timeout');
  });
  it('the boundaries hold for it too', async () => {
    const run = vi.fn();
    const { svc, deps } = setup();
    deps.admin.run = run as never;
    expect((await svc.call(call('admin_run', { command: 'reg add HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\System /v EnableLUA /d 0', why: 'x' }))).ok).toBe(false);
    expect((await svc.call(call('admin_run', { command: 'schtasks /create /tn x /tr y', why: 'x' }))).ok).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });
  it('as administrator the command runs in the terminal, no window of Windows', async () => {
    const run = vi.fn();
    const { svc, deps, host } = setup({ isElevated: () => true });
    deps.admin.run = run as never;
    expect((await svc.call(call('admin_run', { command: 'whoami', why: 'x' }))).ok).toBe(true);
    expect(run).not.toHaveBeenCalled();
    expect(host.children).toHaveLength(1);
  });
});

describe('A2: Claude Code', () => {
  it('counts against the budget; a spent budget gives a plain reason', async () => {
    const t = setup();
    t.deps.automat.spend = (w) => w !== 'claude';
    const r = await t.svc.call(call('claude_code_run', { task: 'x' }));
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/лимит/i);
  });
  it('the journal has only numbers', async () => {
    const { svc, journal } = setup();
    await svc.call(call('claude_code_run', { task: 'тайное задание' }));
    expect(JSON.stringify(journal)).not.toContain('тайное задание');
  });
});
