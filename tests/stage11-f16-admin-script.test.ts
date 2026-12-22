import { describe, expect, it } from 'vitest';
import { adminElevationScript, runElevated, type AdminFs } from '../src/app/main/computer/admin-run.js';
import { createFakeHost } from './helpers/fake-host.js';

// Audit F16: the script that runs as administrator (the details of path A that a text can close).

const base = { command: 'whoami', outPath: 'C:\\d\\x\\out.txt', exitPath: 'C:\\d\\x\\exit.txt', startedPath: 'C:\\d\\x\\started.txt', deadlineUtc: '2030-01-01T00:00:00.000Z' };

describe('F16: the script of the elevated command', () => {
  it('stops at the first failed step: a late click, a removed folder or a failed write does not run the command', () => {
    const lines = adminElevationScript(base).split('\n');
    expect(lines[0]).toBe("$ErrorActionPreference='Stop'");
    const startedWrite = lines.findIndex((l) => l.includes('started.txt'));
    const run = lines.findIndex((l) => l.includes('Invoke-Expression'));
    expect(startedWrite).toBeGreaterThan(0);
    expect(run).toBeGreaterThan(startedWrite);
  });
  it('the command itself runs with the usual behaviour of errors, not with Stop', () => {
    const lines = adminElevationScript(base).split('\n');
    const back = lines.findIndex((l) => l === "$ErrorActionPreference='Continue'");
    const run = lines.findIndex((l) => l.includes('Invoke-Expression'));
    expect(back).toBeGreaterThan(0);
    expect(back).toBeLessThan(run);
  });
  it('the folder of the output must still exist and no cancel mark may be there, or nothing runs', () => {
    const s = adminElevationScript(base);
    expect(s).toContain("if(-not (Test-Path -LiteralPath 'C:\\d\\x')){exit 96}");
    expect(s).toContain("if(Test-Path -LiteralPath 'C:\\d\\x\\cancel.txt'){exit 95}");
    expect(s.indexOf('exit 96')).toBeLessThan(s.indexOf('Invoke-Expression'));
    expect(s.indexOf('exit 95')).toBeLessThan(s.indexOf('Invoke-Expression'));
  });
  it('the command starts in the folder the guard checked it against, not in System32', () => {
    const s = adminElevationScript({ ...base, cwd: 'C:\\MAGNUS-WORK' });
    expect(s).toContain("Set-Location -LiteralPath 'C:\\MAGNUS-WORK'");
    expect(s.indexOf('Set-Location')).toBeLessThan(s.indexOf('Invoke-Expression'));
    expect(adminElevationScript(base)).not.toContain('Set-Location');
  });
  it('a quote in the folder name cannot end the string', () => {
    expect(adminElevationScript({ ...base, cwd: "C:\\it's" })).toContain("Set-Location -LiteralPath 'C:\\it''s'");
  });
  it('the exact command still travels as base64 and the deadline is still checked first after the preamble', () => {
    const s = adminElevationScript({ ...base, command: 'echo привет' });
    expect(s).toContain(Buffer.from('echo привет', 'utf8').toString('base64'));
    expect(s).toContain('exit 98');
  });
});

describe('F16: a stop or a timeout leaves a cancel mark for a click that comes later', () => {
  function run(over: { stopped?: boolean }) {
    const marks: string[] = [];
    const files = new Map<string, string>();
    let t = 0;
    const fs: AdminFs = {
      async mkdirSecure() {},
      exists: (p) => files.has(p),
      isPlainFile: (p) => files.has(p),
      readText: (p) => files.get(p) ?? '',
      removeDir: () => void marks.push('removed'),
      markCancelled: (d) => void marks.push(`cancel:${d}`),
    };
    const host = createFakeHost();
    return {
      marks,
      result: runElevated({ host, fs, dir: 'C:\\d\\x', command: 'whoami', waitMs: 1000, runMs: 1000, now: () => t, sleep: async (ms) => void (t += ms), env: {}, onWait: () => undefined, ...(over.stopped ? { stopped: () => true } : {}) }),
    };
  }
  it('the stop: the mark is made before the folder goes', async () => {
    const x = run({ stopped: true });
    expect(await x.result).toEqual({ ok: false, denied: 'stopped' });
    expect(x.marks).toEqual(['cancel:C:\\d\\x', 'removed']);
  });
  it('the time of waiting is over: the same', async () => {
    const x = run({});
    expect(await x.result).toEqual({ ok: false, denied: 'timeout' });
    expect(x.marks).toEqual(['cancel:C:\\d\\x', 'removed']);
  });
});
