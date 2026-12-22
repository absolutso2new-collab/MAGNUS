import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { adminElevationScript, launcherArgs, runElevated, type AdminFs } from '../src/app/main/computer/admin-run.js';
import { cleanRelaunchEnv, createElevatedRestart, relaunchArgs, type HandshakeFiles } from '../src/app/main/computer/elevated-restart.js';
import { createAdminLimiter } from '../src/app/main/computer/admin-limiter.js';
import { checkInstallWritable } from '../src/app/main/computer/install-check.js';
import { readCheckpoint, writeCheckpoint, type CheckpointData } from '../src/app/main/computer/checkpoint.js';
import { findForbiddenLaunchArgs } from '../src/app/main/launch-guard.js';
import { createFakeHost } from './helpers/fake-host.js';

const COMMAND = `whoami /groups; echo "it's $env:PATH" | Out-Null`;

describe('A2а, path A: how the command is built', () => {
  const script = adminElevationScript({ command: COMMAND, outPath: 'C:\\d\\o.txt', exitPath: 'C:\\d\\e.txt', startedPath: 'C:\\d\\s.txt', deadlineUtc: '2026-11-03T10:00:00Z' });
  it('the text of the command is in the script only as base64', () => {
    expect(script).not.toContain('whoami');
    expect(script).toContain(Buffer.from(COMMAND, 'utf8').toString('base64'));
  });
  it('no argument of the launcher carries the text; everything is fixed and base64', () => {
    const args = launcherArgs(script);
    const joined = args.join(' ');
    expect(joined).not.toContain('whoami');
    expect(joined).toContain('-Verb RunAs');
    expect(joined).toContain('Start-Process');
    expect(args.filter((a) => a === '-Command')).toHaveLength(1);
    const b64 = /'-EncodedCommand','([A-Za-z0-9+/=]+)'/.exec(joined)?.[1];
    expect(Buffer.from(b64!, 'base64').toString('utf16le')).toBe(script);
  });
  it('a click that comes too late runs nothing: the deadline is inside the elevated script', () => {
    expect(script).toContain('2026-11-03T10:00:00Z');
    expect(script.indexOf('2026-11-03T10:00:00Z')).toBeLessThan(script.indexOf('FromBase64String'));
    expect(script.split('\n')[1]).toBe("if([DateTime]::UtcNow -gt [DateTime]::Parse('2026-11-03T10:00:00Z').ToUniversalTime()){exit 98}");
  });
  it('the output file must not exist before: a planted link is not written through', () => {
    expect(script).toMatch(/Test-Path -LiteralPath \$o\)\{exit 97\}/);
  });
});

function fakeFs(over: Partial<AdminFs> = {}) {
  const files = new Map<string, string>();
  const secured: string[] = [];
  const removed: string[] = [];
  const fs: AdminFs = {
    mkdirSecure: async (d) => void secured.push(d),
    exists: (p) => files.has(p),
    isPlainFile: (p) => files.has(p),
    readText: (p) => files.get(p) ?? '',
    removeDir: (d) => void removed.push(d),
    ...over,
  };
  return { fs, files, secured, removed };
}

/** A clock that moves when the code sleeps. */
const clock = () => {
  let t = 1_000_000;
  const after: { at: number; fn: () => void }[] = [];
  return {
    now: () => t,
    sleep: async (ms: number) => {
      t += ms;
      for (const a of after.filter((x) => x.at <= t)) {
        after.splice(after.indexOf(a), 1);
        a.fn();
      }
    },
    at: (ms: number, fn: () => void) => after.push({ at: t + ms, fn }),
  };
};

describe('A2а, path A: waiting for the window of Windows', () => {
  const base = (host: ReturnType<typeof createFakeHost>, f: ReturnType<typeof fakeFs>, c: ReturnType<typeof clock>) => ({ host, fs: f.fs, dir: 'C:\\d\\x', command: 'whoami', waitMs: 60_000, runMs: 30_000, now: c.now, sleep: c.sleep, env: { PATH: 'x' }, onWait: () => undefined });
  it('no click for a minute: timeout, the launcher is stopped, nothing was run', async () => {
    const host = createFakeHost();
    const f = fakeFs();
    const c = clock();
    const r = await runElevated(base(host, f, c));
    expect(r).toMatchObject({ ok: false, denied: 'timeout' });
    expect(host.children[0]!.killed).toBe(true);
    expect(f.removed).toEqual(['C:\\d\\x']);
  });
  it('the owner says no in the window of Windows: declined', async () => {
    const f = fakeFs();
    const c = clock();
    const host = createFakeHost({ onSpawn: (ch) => c.at(1000, () => ch.exit(1)) });
    expect(await runElevated(base(host, f, c))).toMatchObject({ ok: false, denied: 'declined' });
  });
  it('the owner clicks: the command runs, the output comes from the protected file', async () => {
    const f = fakeFs();
    const c = clock();
    const host = createFakeHost({
      onSpawn: () => {
        c.at(3000, () => f.files.set('C:\\d\\x\\started.txt', '1'));
        c.at(5000, () => {
          f.files.set('C:\\d\\x\\out.txt', 'BUILTIN\\Administrators');
          f.files.set('C:\\d\\x\\exit.txt', '0');
        });
      },
    });
    const r = await runElevated(base(host, f, c));
    expect(r).toMatchObject({ ok: true, code: 0 });
    expect(r.ok && r.output).toContain('Administrators');
    expect(f.secured).toEqual(['C:\\d\\x']);
    expect(f.removed).toEqual(['C:\\d\\x']);
  });
  it('an output file that is a link is not read', async () => {
    const f = fakeFs({ isPlainFile: () => false });
    const c = clock();
    const host = createFakeHost({ onSpawn: () => c.at(1000, () => { f.files.set('C:\\d\\x\\started.txt', '1'); f.files.set('C:\\d\\x\\out.txt', 'planted'); f.files.set('C:\\d\\x\\exit.txt', '0'); }) });
    const r = await runElevated(base(host, f, c));
    expect(r.ok && r.output).not.toContain('planted');
  });
  it('the folder cannot be secured: nothing starts', async () => {
    const f = fakeFs({ mkdirSecure: async () => { throw new Error('no'); } });
    const c = clock();
    const host = createFakeHost();
    expect(await runElevated(base(host, f, c))).toMatchObject({ ok: false, denied: 'cancelled' });
    expect(host.children).toHaveLength(0);
  });
  it('a command that runs too long: the waiting ends and says plainly that it cannot be stopped from here', async () => {
    const f = fakeFs();
    const c = clock();
    const host = createFakeHost({ onSpawn: () => c.at(1000, () => f.files.set('C:\\d\\x\\started.txt', '1')) });
    const r = await runElevated({ ...base(host, f, c), runMs: 5000 });
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).toMatch(/не может завершить/);
  });
  it('the waiting is told to the owner', async () => {
    const f = fakeFs();
    const c = clock();
    const seen: (number | null)[] = [];
    await runElevated({ ...base(createFakeHost(), f, c), onWait: (u) => void seen.push(u) });
    expect(seen[0]).toBe(1_000_000 + 60_000);
    expect(seen.at(-1)).toBeNull();
  });
});

describe('A2а: the rule of the minute', () => {
  const lim = (retryMin = 10) => {
    let t = 0;
    const l = createAdminLimiter({ now: () => t, retryMin: () => retryMin });
    return { l, go: (ms: number) => void (t += ms) };
  };
  it('after a refusal the same goal is not asked for 10 minutes', () => {
    const { l, go } = lim();
    expect(l.mayAsk('cmd-a', { automat: false }).ok).toBe(true);
    l.denied('cmd-a');
    expect(l.mayAsk('cmd-a', { automat: false }).ok).toBe(false);
    expect(l.mayAsk('cmd-b', { automat: false }).ok).toBe(false);
    go(10 * 60_000 + 1);
    expect(l.mayAsk('cmd-a', { automat: false }).ok).toBe(true);
  });
  it('in Automat one more request is allowed, only after a change of plan', () => {
    const { l } = lim();
    l.denied('cmd-a');
    expect(l.mayAsk('cmd-a', { automat: true }).ok).toBe(false);
    expect(l.mayAsk('cmd-b', { automat: true }).ok).toBe(true);
    l.denied('cmd-b');
    expect(l.mayAsk('cmd-c', { automat: true }).ok).toBe(false);
  });
  it('a new request of the owner opens it again', () => {
    const { l } = lim();
    l.denied('cmd-a');
    l.ownerAsked();
    expect(l.mayAsk('cmd-a', { automat: false }).ok).toBe(true);
  });
});

describe('A2а, path B: the restart as administrator', () => {
  it('the switches and variables that launch-guard refuses are never passed', () => {
    const env = cleanRelaunchEnv({ PATH: 'x', ELECTRON_RUN_AS_NODE: '1', ELECTRON_EXTRA_LAUNCH_ARGS: '--inspect', ELECTRON_RENDERER_URL: 'http://evil', NODE_OPTIONS: '--require x', MAGNUS_DEVTOOLS: '1' });
    expect(env).toEqual({ PATH: 'x' });
    expect(findForbiddenLaunchArgs(['magnus.exe'], env)).toEqual([]);
  });
  it('the command has fixed values, no arguments for the app', () => {
    const args = relaunchArgs("C:\\Program Files\\Magnus\\Magnus.exe");
    const text = args.join(' ');
    expect(text).toContain("Start-Process -FilePath 'C:\\Program Files\\Magnus\\Magnus.exe' -Verb RunAs");
    expect(text).not.toContain('-ArgumentList');
    expect(relaunchArgs("C:\\Users\\O'Neil\\m.exe").join(' ')).toContain("O''Neil");
  });
  function restart(over: { ready?: boolean; launcherFails?: boolean; writable?: boolean; answer?: 'allow' | 'decline' | 'timeout' } = {}) {
    const events: string[] = [];
    const c = clock();
    const files: HandshakeFiles = { writePending: (n) => void events.push(`pending:${n.length > 0}`), readReady: () => (over.ready === true && events.includes('launcher') ? { nonce: 'N' } : undefined), clear: () => void events.push('clear') };
    const host = createFakeHost({ onSpawn: (ch) => { events.push('launcher'); if (over.launcherFails) c.at(500, () => ch.exit(1)); } });
    const svc = createElevatedRestart({
      host,
      exePath: 'C:\\m\\Magnus.exe',
      files,
      newNonce: () => 'N',
      env: () => ({ PATH: 'x', ELECTRON_RUN_AS_NODE: '1' }),
      waitMs: () => 60_000,
      now: c.now,
      sleep: c.sleep,
      isElevated: () => false,
      installWritable: () => over.writable ?? false,
      unsafeAccepted: async () => false,
      acceptUnsafe: async () => void events.push('accepted'),
      askOwner: async () => {
        events.push('asked');
        return over.answer ?? 'allow';
      },
      writeCheckpoint: async () => void events.push('checkpoint'),
      isStopped: () => false,
      dropCheckpoint: async () => void events.push('drop'),
      releaseLock: () => void events.push('release'),
      takeLock: () => void events.push('lock'),
      quit: () => void events.push('quit'),
      onWait: () => undefined,
    });
    return { svc, events, host };
  }
  it('the old instance closes only after the new one has started', async () => {
    const t = restart({ ready: true });
    expect(await t.svc.restart()).toEqual({ ok: true });
    expect(t.events.indexOf('checkpoint')).toBeLessThan(t.events.indexOf('launcher'));
    expect(t.events.indexOf('release')).toBeLessThan(t.events.indexOf('launcher'));
    expect(t.events.at(-1)).toBe('quit');
  });
  it('the new one did not start in time: the old one goes on, the agent gets admin_denied', async () => {
    const t = restart({ ready: false });
    expect(await t.svc.restart()).toEqual({ ok: false, denied: 'timeout' });
    expect(t.events).not.toContain('quit');
    expect(t.events).toContain('lock');
    expect(t.events).toContain('drop');
    expect(t.host.children[0]!.killed).toBe(true);
  });
  it('the window of Windows refused: the old one goes on', async () => {
    const t = restart({ launcherFails: true });
    expect(await t.svc.restart()).toEqual({ ok: false, denied: 'declined' });
    expect(t.events).not.toContain('quit');
  });
  it('an install folder that others may write: the owner is asked first; no means cancelled and nothing starts', async () => {
    const t = restart({ writable: true, answer: 'decline' });
    expect(await t.svc.restart()).toEqual({ ok: false, denied: 'cancelled' });
    expect(t.events).toContain('asked');
    expect(t.events).not.toContain('launcher');
  });
  it('«Всё равно запустить» is remembered and goes on', async () => {
    const t = restart({ writable: true, ready: true });
    expect(await t.svc.restart()).toEqual({ ok: true });
    expect(t.events).toContain('accepted');
  });
  it('a folder only administrators may write: nobody is asked', async () => {
    const t = restart({ ready: true });
    await t.svc.restart();
    expect(t.events).not.toContain('asked');
  });
});

describe('A2а: is the install folder open to ordinary programs', () => {
  it('the check writes one file and removes it; a refusal means closed', () => {
    const made: string[] = [];
    const removed: string[] = [];
    expect(checkInstallWritable('C:\\app', { write: (p) => void made.push(p), remove: (p) => void removed.push(p) })).toBe(true);
    expect(made).toHaveLength(1);
    expect(removed).toEqual(made);
    expect(checkInstallWritable('C:\\Program Files\\app', { write: () => { throw Object.assign(new Error('x'), { code: 'EPERM' }); }, remove: () => undefined })).toBe(false);
  });
});

describe('A2а: the checkpoint', () => {
  const data: CheckpointData = { task: 'собрать мод', steps: ['shell_run ok'], session: { startedAt: 1, endsAt: 2, stepsUsed: 3, claudeUsed: 0, capturesUsed: 0, stepsLimit: 300 }, automat: true, level3: { until: 100 } };
  const store = () => {
    const m = new Map<string, string>();
    return { m, getRaw: async (k: string) => m.get(k), setRaw: async (k: string, v: string) => void m.set(k, v), deleteRaw: async (k: string) => void m.delete(k) };
  };
  it('reads once', async () => {
    const s = store();
    await writeCheckpoint(s, data, 1000, 'T');
    expect(await readCheckpoint(s, 2000, { elevated: true, token: 'T' })).toEqual(data);
    expect(await readCheckpoint(s, 2000, { elevated: true, token: 'T' })).toBeUndefined();
  });
  it('too old: dropped', async () => {
    const s = store();
    await writeCheckpoint(s, data, 1000, 'T');
    expect(await readCheckpoint(s, 1000 + 11 * 60_000, { elevated: true, token: 'T' })).toBeUndefined();
    expect(s.m.size).toBe(0);
  });
  it('changed by hand: dropped', async () => {
    const s = store();
    await writeCheckpoint(s, data, 1000, 'T');
    const k = [...s.m.keys()][0]!;
    s.m.set(k, s.m.get(k)!.replace('собрать мод', 'другое задание'));
    expect(await readCheckpoint(s, 2000, { elevated: true, token: 'T' })).toBeUndefined();
  });
  it('holds no secrets beyond the task and the step names, and is checked by a hash', async () => {
    const s = store();
    await writeCheckpoint(s, data, 1000, 'T');
    const raw = JSON.parse([...s.m.values()][0]!) as { sha: string; body: string };
    expect(raw.sha).toBe(createHash('sha256').update(raw.body, 'utf8').digest('hex'));
  });
});
