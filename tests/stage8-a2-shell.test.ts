import { describe, expect, it } from 'vitest';
import { capOutput, createShell, SHELL_MAX_OUTPUT, wrapCommand } from '../src/app/main/computer/shell-session.js';
import { buildShellEnv } from '../src/app/main/computer/shell-env.js';
import { createFakeHost, type FakeChild } from './helpers/fake-host.js';

function setup(over: { allowed?: (cwd: string) => boolean } = {}) {
  const host = createFakeHost();
  const timers: { fn: () => void; ms: number; cancelled: boolean }[] = [];
  const shell = createShell({
    host,
    env: () => ({ PATH: 'x' }),
    isCwdAllowed: over.allowed ?? (() => true),
    setTimer: (fn, ms) => {
      const t = { fn, ms, cancelled: false };
      timers.push(t);
      return { cancel: () => void (t.cancelled = true) };
    },
    newId: () => 'ID',
  });
  return { host, shell, timers };
}
const MARK = '__MAGNUS_END_ID__';
const reply = (c: FakeChild, text: string, code = 0, cwd = 'C:\\w') => c.emitOut(`${text}\n${MARK} ${code} ${cwd}\n`);

describe('A2: the session', () => {
  it('runs a command in one lasting session, the code and the folder come back', async () => {
    const { shell, host } = setup();
    const p = shell.run('dir', { cwd: 'C:\\w' });
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    const c = host.children[0]!;
    expect(c.spec.command).toBe('powershell.exe');
    expect(c.spec.args).toContain('-NoProfile');
    reply(c, 'hello', 0, 'C:\\w\\sub');
    const r = await p;
    expect(r).toMatchObject({ ok: true, code: 0, output: 'hello', cwd: 'C:\\w\\sub', timedOut: false });
    const p2 = shell.run('dir', { cwd: 'C:\\w\\sub' });
    await new Promise((r2) => setTimeout(r2, 0));
    reply(c, 'x', 3);
    expect((await p2).code).toBe(3);
    expect(host.children).toHaveLength(1);
  });
  it('the command travels in base64: nothing of its text is in the session input as such', () => {
    const text = wrapCommand('echo "$(rm -rf)" ; secret', 'M');
    expect(text).not.toContain('rm -rf');
    expect(text).toContain(Buffer.from('echo "$(rm -rf)" ; secret', 'utf8').toString('base64'));
  });
  it('a time limit kills the whole tree and says so; the next command starts a new session', async () => {
    const { shell, host, timers } = setup();
    const p = shell.run('sleep', { cwd: 'C:\\w', timeoutSec: 5 });
    await new Promise((r) => setTimeout(r, 0));
    expect(timers[0]!.ms).toBe(5000);
    host.children[0]!.emitOut('partial');
    timers[0]!.fn();
    const r = await p;
    expect(r).toMatchObject({ ok: false, timedOut: true });
    expect(r.output).toContain('partial');
    expect(host.children[0]!.killed).toBe(true);
    const p2 = shell.run('dir', { cwd: 'C:\\w' });
    await new Promise((r2) => setTimeout(r2, 0));
    expect(host.children).toHaveLength(2);
    reply(host.children[1]!, 'ok');
    await p2;
  });
  it('a long output is cut, beginning and end stay', () => {
    const out = capOutput(`${'a'.repeat(SHELL_MAX_OUTPUT)}${'b'.repeat(1000)}`);
    expect(out.length).toBeLessThan(SHELL_MAX_OUTPUT + 200);
    expect(out.startsWith('aaa')).toBe(true);
    expect(out.endsWith('bbb')).toBe(true);
    expect(out).toContain('вырезано');
  });
  it('a folder that may not be used: the session ends and starts anew from the given folder', async () => {
    const { shell, host } = setup({ allowed: (c) => !c.includes('Magnus') });
    const p = shell.run('cd x', { cwd: 'C:\\w' });
    await new Promise((r) => setTimeout(r, 0));
    reply(host.children[0]!, '', 0, 'C:\\Magnus\\data');
    await p;
    expect(host.children[0]!.killed).toBe(true);
    expect(shell.cwd()).toBeUndefined();
  });
});

describe('A2: background processes', () => {
  it('list, read, stop', async () => {
    const { shell, host } = setup();
    const row = shell.startBackground('npm start', { cwd: 'C:\\w' });
    const c = host.children[0]!;
    expect(c.closed).toBe(true);
    c.emitOut('line 1');
    expect(shell.read(row.id)?.output).toContain('line 1');
    expect(shell.list()[0]).toMatchObject({ id: row.id, running: true });
    await shell.stop(row.id);
    expect(c.killed).toBe(true);
    expect(shell.list()[0]!.running).toBe(false);
  });
  it('«Остановить всё» kills the session and every process, whole trees', async () => {
    const { shell, host } = setup();
    const p = shell.run('long', { cwd: 'C:\\w' });
    await new Promise((r) => setTimeout(r, 0));
    shell.startBackground('a', { cwd: 'C:\\w' });
    shell.startBackground('b', { cwd: 'C:\\w' });
    await shell.stopAll();
    for (const c of host.children) expect(c.killed).toBe(true);
    expect((await p).killed).toBe(true);
  });
});

describe('A1/A2: the environment of what the agent starts', () => {
  const parent = {
    PATH: 'C:\\bin',
    USERPROFILE: 'C:\\Users\\a',
    MY_OWN_VAR: 'keep me',
    ANTHROPIC_API_KEY: 'owner-key-for-claude-code',
    GEMINI_API_KEY: 'AIzaSAMPLEKEY000000000000000000',
    GROQ_API_KEY: 'gsk_SAMPLEKEY0000000000000000',
    DEEPSEEK_API_KEY: 'sk-SAMPLE00000000000000000000',
    OPENROUTER_API_KEY: 'sk-or-SAMPLE0000000000000000',
    MAGNUS_GEMINI_PROXY: 'http://u:p@proxy:1',
    MAGNUS_DEVTOOLS: '1',
    ELECTRON_RUN_AS_NODE: '1',
    COPY_OF_KEY: 'prefix-gsk_SAMPLEKEY0000000000000000',
    OPENAI_VOICE: 'voice-secret-value',
  };
  const env = buildShellEnv(parent, { secretNames: ['OPENAI_VOICE'], secretValues: ['gsk_SAMPLEKEY0000000000000000', 'AIzaSAMPLEKEY000000000000000000'] });
  it('the keys of Magnus are not there, by name or by value', () => {
    const dump = JSON.stringify(env);
    for (const leak of ['AIzaSAMPLE', 'gsk_SAMPLE', 'sk-SAMPLE', 'sk-or-SAMPLE', 'proxy:1', 'voice-secret']) expect(dump).not.toContain(leak);
  });
  it('nothing of the app itself is passed on', () => {
    expect(Object.keys(env).filter((k) => /^(MAGNUS_|ELECTRON_)/.test(k))).toEqual([]);
  });
  it('the variables of the owner are there', () => {
    expect(env).toMatchObject({ PATH: 'C:\\bin', USERPROFILE: 'C:\\Users\\a', MY_OWN_VAR: 'keep me', ANTHROPIC_API_KEY: 'owner-key-for-claude-code' });
  });
});
