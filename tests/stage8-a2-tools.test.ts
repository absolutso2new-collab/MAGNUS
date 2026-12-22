import { describe, expect, it } from 'vitest';
import { claudeArgs, createClaudeCode, parseClaudeOutput, parseVersion } from '../src/app/main/computer/claude-code.js';
import { findApp, parseAppList } from '../src/app/main/computer/apps.js';
import { createSnapshots, snapshotKey } from '../src/app/main/computer/snapshots.js';
import { createFakeHost, type FakeChild } from './helpers/fake-host.js';

describe('claude_code_run', () => {
  const found = (where: { code: number; stdout: string }, version = '2.1.300 (Claude Code)') => (command: string) => (command === 'where.exe' ? { ...where, stderr: '' } : { code: 0, stdout: version, stderr: '' });
  const make = (over: { fixed?: (c: string, a: readonly string[]) => { code: number | null; stdout: string; stderr: string }; onSpawn?: (c: FakeChild) => void } = {}) => {
    const host = createFakeHost({ fixed: over.fixed ?? found({ code: 0, stdout: 'C:\\bin\\claude.exe\r\n' }), ...(over.onSpawn ? { onSpawn: over.onSpawn } : {}) });
    return { host, cc: createClaudeCode({ host, env: () => ({ PATH: 'x' }), settingsFile: 'C:\\d\\claude-settings.json', writeSettings: () => undefined, denyPaths: () => ['C:\\App'], mode: () => 'auto', outputLimit: 2000 }) };
  };
  it('the flags of the documentation: -p, json, max-turns, permission mode, settings file; the task goes through stdin only', () => {
    const args = claudeArgs({ maxTurns: 12, mode: 'auto', settingsFile: 'C:\\s.json', version: [2, 1, 300] });
    expect(args).toEqual(['-p', '--output-format', 'json', '--max-turns', '12', '--permission-mode', 'auto', '--settings', 'C:\\s.json', '--permission-prompts', 'none']);
    expect(claudeArgs({ maxTurns: 1, mode: 'auto', settingsFile: 'x', version: [2, 1, 200] })).not.toContain('--permission-prompts');
  });
  it('reads the version', () => {
    expect(parseVersion('2.1.300 (Claude Code)')).toEqual([2, 1, 300]);
    expect(parseVersion('нет')).toBeUndefined();
  });
  it('no CLI: a plain reason, nothing starts', async () => {
    const { cc, host } = make({ fixed: found({ code: 1, stdout: '' }) });
    expect(await cc.available()).toMatchObject({ ok: false });
    const r = await cc.run({ task: 'x', cwd: 'C:\\w', timeoutSec: 5 });
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/не установлен|не найден/);
    expect(host.children).toHaveLength(0);
  });
  it('the task is written to stdin, the answer is read from the json', async () => {
    const { cc, host } = make({
      onSpawn: (c) => {
        setTimeout(() => {
          c.emitOut(JSON.stringify({ result: 'готово', is_error: false, num_turns: 3, total_cost_usd: 0.12 }));
          c.exit(0);
        }, 0);
      },
    });
    const r = await cc.run({ task: 'сделай тайное', cwd: 'C:\\w', timeoutSec: 5 });
    const c = host.children[0]!;
    expect(c.input).toBe('сделай тайное');
    expect(c.closed).toBe(true);
    expect(c.spec.args.join(' ')).not.toContain('тайное');
    expect(r).toMatchObject({ ok: true, turns: 3 });
    expect(r.text).toContain('готово');
  });
  it('a .cmd of npm is started through cmd.exe with fixed arguments', async () => {
    const { cc, host } = make({ fixed: found({ code: 0, stdout: 'C:\\npm\\claude.cmd\r\n' }), onSpawn: (c) => setTimeout(() => { c.emitOut('{"result":"x"}'); c.exit(0); }, 0) });
    await cc.run({ task: 't', cwd: 'C:\\w', timeoutSec: 5 });
    expect(host.children[0]!.spec.command).toBe('cmd.exe');
    expect(host.children[0]!.spec.args.slice(0, 2)).toEqual(['/d', '/c']);
  });
  it('a time limit kills the tree', async () => {
    const { cc, host } = make();
    const r = await cc.run({ task: 't', cwd: 'C:\\w', timeoutSec: 0.01 });
    expect(r.ok).toBe(false);
    expect(host.children[0]!.killed).toBe(true);
    expect(r.text).toMatch(/врем/i);
  });
  it('output has a limit, and bad json is not a success', () => {
    expect(parseClaudeOutput('не json', 2000)).toMatchObject({ ok: false });
    expect(parseClaudeOutput(JSON.stringify({ result: 'a'.repeat(5000) }), 2000).text.length).toBeLessThan(2200);
    expect(parseClaudeOutput(JSON.stringify({ result: 'ошибка', is_error: true }), 2000).ok).toBe(false);
  });
});

describe('launch_app: the list of this computer', () => {
  it('parses what the helper printed, drops what is not a program', () => {
    const list = parseAppList(JSON.stringify([{ name: 'Notepad', path: 'C:\\Windows\\notepad.exe' }, { name: 'bad', path: 'C:\\x.txt' }, { name: '', path: 'C:\\a.exe' }, { name: 'Dup', path: 'C:\\b.exe' }, { name: 'dup', path: 'C:\\c.exe' }]));
    expect(list.map((a) => a.name)).toEqual(['Notepad', 'Dup']);
  });
  it('finds by a whole name or an unambiguous part; no guess among several', () => {
    const list = [{ name: 'Google Chrome', path: 'c' }, { name: 'Microsoft Edge', path: 'e' }, { name: 'Google Earth', path: 'g' }];
    expect(findApp(list, 'microsoft edge')?.name).toBe('Microsoft Edge');
    expect(findApp(list, 'edge')?.name).toBe('Microsoft Edge');
    expect(findApp(list, 'google')).toBeUndefined();
    expect(findApp(list, 'нет такой')).toBeUndefined();
  });
});

describe('the snapshots of working folders', () => {
  const git = (fixed: (a: readonly string[]) => { code: number; stdout: string } = (a) => (a.includes('rev-parse') ? { code: 0, stdout: 'abc1234def\n' } : { code: 0, stdout: '' })) => {
    const host = createFakeHost({ fixed: (_c, a) => ({ ...fixed(a), stderr: '' }) });
    const saved: unknown[] = [];
    const snaps = createSnapshots({ host, dataDir: 'C:\\data', folders: () => ['C:\\w'], env: () => ({}), now: () => 5, save: async (l) => void saved.push(l), load: async () => [], exists: () => true, mkdir: () => undefined });
    return { host, snaps, saved };
  };
  it('the history lives in the folder of the app, not in the working folder', async () => {
    const { host, snaps } = git();
    const r = await snaps.make('перед запуском');
    expect(r.ok).toBe(true);
    const add = host.fixedCalls.find((c) => c.args.includes('add'))!;
    expect(add.args).toContain(`--git-dir=C:\\data\\snapshots\\${snapshotKey('C:\\w')}.git`);
    expect(add.args).toContain('--work-tree=C:\\w');
    expect(add.command).toBe('git');
  });
  it('rolling back asks git for exactly that snapshot, of a known folder only', async () => {
    const { host, snaps } = git();
    await snaps.make('x');
    const ok = await snaps.rollback('C:\\w', 'abc1234def');
    expect(ok.ok).toBe(true);
    const reset = host.fixedCalls.find((c) => c.args.includes('reset'))!;
    expect(reset.args).toEqual(expect.arrayContaining(['--hard', 'abc1234def']));
    expect(host.fixedCalls.some((c) => c.args.includes('clean'))).toBe(true);
    expect((await snaps.rollback('C:\\other', 'abc1234def')).ok).toBe(false);
    expect((await snaps.rollback('C:\\w', '0000000')).ok).toBe(false);
  });
  it('no git: a plain reason', async () => {
    const { snaps } = git(() => ({ code: 1, stdout: '' }));
    expect((await snaps.make('x')).ok).toBe(false);
  });
});
