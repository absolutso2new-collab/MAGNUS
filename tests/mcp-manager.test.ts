import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createMcpManager, type McpManagerDeps } from '../src/app/main/mcp/manager.js';
import { buildMcpEnv, launch, type Launcher } from '../src/app/main/mcp/process.js';
import { commandHashOf } from '../src/app/main/mcp/roblox-preset.js';
import { hashToolArgs } from '../src/security/approval-hash.js';
import { MCP_WRAP_CLOSE, MCP_WRAP_OPEN, type McpCallMessage, type McpServerEntry, type ToolClass } from '../src/app/shared/mcp.js';

const FIXTURE = path.join(__dirname, 'fixtures', 'fake-mcp-server.mjs');
const dirs: string[] = [];
const managers: ReturnType<typeof createMcpManager>[] = [];
afterEach(async () => {
  await Promise.all(managers.splice(0).map((m) => m.stopAll('test end')));
  await new Promise((r) => setTimeout(r, 150)); // Windows keeps a folder locked for a moment after its process ends
  for (const d of dirs.splice(0)) {
    try {
      rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } catch {
      // a leftover temp folder is not a test failure
    }
  }
});

const T = (name: string, cls: ToolClass, enabled = true) => ({ name, cls, enabled });
function entry(extra: Partial<McpServerEntry> = {}, serverArgs: string[] = []): McpServerEntry {
  const args = [FIXTURE, ...serverArgs];
  const e = { id: 'fake', title: 'Fake', command: process.execPath, args, cwd: 'x', envAllow: [], commandHash: '', enabled: true, tools: [T('echo', 'read'), T('dump_env', 'read'), T('pid', 'read'), T('inject', 'read'), T('big', 'read'), T('huge_line', 'read'), T('slow', 'read'), T('ask_sampling', 'read'), T('crash', 'read'), T('secret_leak', 'read'), T('write_thing', 'write')], ...extra } as McpServerEntry;
  e.commandHash = extra.commandHash ?? commandHashOf(e);
  return e;
}

async function setup(opts: { entries?: McpServerEntry[]; deps?: Partial<McpManagerDeps>; stopped?: { v: boolean } } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'magnus-mcp-'));
  dirs.push(dir);
  const raw = new Map<string, string>([['mcp_servers', JSON.stringify(opts.entries ?? [entry()])]]);
  const log: any[] = [];
  const approvals = new Set<string>();
  const stopped = opts.stopped ?? { v: false };
  const m = createMcpManager({
    store: { getRaw: async (k) => raw.get(k), setRaw: async (k, v) => void raw.set(k, v) },
    launcher: launch,
    parentEnv: { PATH: process.env['PATH'], SystemRoot: process.env['SystemRoot'], GEMINI_API_KEY: 'AIzaSECRETSECRETSECRETSECRET', GROQ_API_KEY: 'gsk_x', MAGNUS_TOKEN: 't', HTTPS_PROXY: 'http://u:p@h', LOCALAPPDATA: 'C:\\L' },
    dataDir: dir,
    fileExists: () => true,
    actionLog: { append: (e) => void log.push(e) },
    log: { info() {}, warn() {}, error() {} },
    isStopped: () => stopped.v,
    permissions: () => ({ read: true, write: true }),
    accessLevel: () => 2,
    consumeApproval: (run, call, hash) => approvals.delete(`${run}|${call}|${hash}`),
    limits: { startTimeoutMs: 8000, callTimeoutMs: 3000 },
    ...opts.deps,
  });
  managers.push(m);
  await m.load();
  await m.setServerEnabled('fake', true);
  return { m, log, approvals, stopped };
}

const call = (tool: string, args: Record<string, unknown> = {}, extra: Partial<McpCallMessage> = {}): McpCallMessage => ({
  type: 'mcp_call', runId: 'r1', callId: 'c1', via: 'read', tool: `fake.${tool}`, args, localOnly: true, ...extra,
});
const logText = (log: any[]) => JSON.stringify(log);

describe('start and list tools', () => {
  it('starts the server, lists tools and calls a read tool; the answer is wrapped as untrusted data', async () => {
    const { m } = await setup();
    const r = await m.call(call('echo', { text: 'hi' }));
    expect(r.ok).toBe(true);
    expect(r.text.startsWith(MCP_WRAP_OPEN)).toBe(true);
    expect(r.text.trimEnd().endsWith(MCP_WRAP_CLOSE)).toBe(true);
    expect(r.text).toContain('echo:hi');
    expect((await m.state('')).servers[0]?.state).toBe('running');
  });
  it('check() starts, lists and reports, and calls no tool', async () => {
    const { m, log } = await setup();
    const c = await m.check('fake');
    expect(c.ok).toBe(true);
    expect(c.text).toMatch(/Работает/);
    expect(log.some((e) => String(e.tool).startsWith('mcp:fake.'))).toBe(false);
  });
});

describe('allowlist and schema', () => {
  it('a tool the server offers but the owner did not list is refused', async () => {
    const { m } = await setup();
    const r = await m.call(call('not_in_list'));
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/не разрешён/);
  });
  it('a tool switched off is refused; an unknown server is refused', async () => {
    const e = entry();
    e.tools.find((t) => t.name === 'echo')!.enabled = false;
    const { m } = await setup({ entries: [e] });
    expect((await m.call(call('echo', { text: 'a' }))).ok).toBe(false);
    expect((await m.call({ ...call('echo'), tool: 'other.echo' })).ok).toBe(false);
  });
  it('arguments that do not fit the server schema are refused before the call (extra field, too long, missing)', async () => {
    const { m, log } = await setup();
    expect((await m.call(call('echo', { text: 'a', extra: 1 }))).ok).toBe(false);
    expect((await m.call(call('echo', { text: 'a'.repeat(51) }))).ok).toBe(false);
    expect((await m.call(call('echo', {}))).ok).toBe(false);
    expect(logText(log)).not.toContain('echo:');
  });
  it('the channel must match the class: a write tool through the read channel is refused', async () => {
    const { m } = await setup();
    expect((await m.call(call('write_thing', { value: 'x' }, { via: 'read' }))).ok).toBe(false);
  });
});

describe('classes and approval: no auto-approval', () => {
  const act = (args: Record<string, unknown>, id = 'tc1') => call('write_thing', args, { via: 'act', toolCallId: id });
  it('a write without an approval does not run', async () => {
    const { m } = await setup();
    const r = await m.call(act({ value: 'x' }));
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/Нет одобрения/);
  });
  it('an approval is for exactly these arguments and works once', async () => {
    const { m, approvals } = await setup();
    approvals.add(`r1|tc1|${hashToolArgs('mcp_act', { tool: 'fake.write_thing', args: { value: 'x' } })}`);
    expect((await m.call(act({ value: 'OTHER' }))).ok).toBe(false); // other arguments
    expect((await m.call(act({ value: 'x' }, 'tc-other'))).ok).toBe(false); // other call id
    const ok = await m.call(act({ value: 'x' }));
    expect(ok.ok).toBe(true);
    expect(ok.text).toContain('written:x');
    expect((await m.call(act({ value: 'x' }))).ok).toBe(false); // used up
  });
  it('access level 1 refuses write/code/input even with an approval; level 2 allows', async () => {
    let level = 1;
    const { m, approvals } = await setup({ deps: { accessLevel: () => level } });
    approvals.add(`r1|tc1|${hashToolArgs('mcp_act', { tool: 'fake.write_thing', args: { value: 'x' } })}`);
    const r = await m.call(act({ value: 'x' }));
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/уровне доступа 1/);
    level = 2;
    expect((await m.call(act({ value: 'x' }))).ok).toBe(true);
  });
  it('the Write permission off refuses a write; the Read permission off refuses a read', async () => {
    const p = { read: true, write: false };
    const { m } = await setup({ deps: { permissions: () => p } });
    expect((await m.call(act({ value: 'x' }))).ok).toBe(false);
    p.read = false;
    expect((await m.call(call('echo', { text: 'a' }))).ok).toBe(false);
  });
});

describe('cloud, private and kill', () => {
  it('a run that is not local-only gets a plain refusal and nothing starts', async () => {
    const { m } = await setup();
    const r = await m.call(call('echo', { text: 'a' }, { localOnly: false }));
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/облачным моделям/);
    expect(m.runningCount()).toBe(0);
  });
  it('a tool the preset labels "public" may answer a run that can use the cloud; a private one (the default) may not', async () => {
    const pub = entry();
    pub.tools = pub.tools.map((t) => (t.name === 'echo' ? { ...t, dataLabel: 'public' as const } : t));
    const { m } = await setup({ entries: [pub] });
    const ok = await m.call(call('echo', { text: 'a' }, { localOnly: false }));
    expect(ok.ok).toBe(true);
    expect(ok.text.startsWith(MCP_WRAP_OPEN)).toBe(true);
    const priv = await m.call(call('pid', {}, { localOnly: false }));
    expect(priv.ok).toBe(false);
    expect(priv.text).toMatch(/облачным моделям/);
  });
  it('even a public tool is refused in a cloud run that already holds private data (mixed run)', async () => {
    const pub = entry();
    pub.tools = pub.tools.map((t) => (t.name === 'echo' ? { ...t, dataLabel: 'public' as const } : t));
    const { m } = await setup({ entries: [pub] });
    const r = await m.call(call('echo', { text: 'a' }, { localOnly: false, holdsPrivate: true }));
    expect(r.ok).toBe(false);
    expect(m.runningCount()).toBe(0);
  });
  it('when stopped, calls are refused', async () => {
    const { m, stopped } = await setup();
    stopped.v = true;
    expect((await m.call(call('echo', { text: 'a' }))).ok).toBe(false);
  });
  it('stopAll kills the server process (pid is gone)', async () => {
    const { m } = await setup();
    const r = await m.call(call('pid'));
    const pid = Number(/\n(\d+)\n/.exec(r.text)?.[1]);
    expect(pid).toBeGreaterThan(0);
    await m.stopAll('kill switch');
    await new Promise((r2) => setTimeout(r2, 300));
    let alive = true;
    try {
      process.kill(pid, 0);
    } catch {
      alive = false;
    }
    expect(alive).toBe(false);
    expect(m.runningCount()).toBe(0);
  });
  it('stopAll rejects a call that is waiting', async () => {
    const { m } = await setup({ deps: { limits: { callTimeoutMs: 20000 } } });
    await m.check('fake');
    const waiting = m.call(call('slow'));
    await new Promise((r) => setTimeout(r, 200));
    await m.stopAll('kill switch');
    expect((await waiting).ok).toBe(false);
  });
});

describe('command is pinned', () => {
  it('a changed command does not start until the owner confirms the new hash', async () => {
    const { m } = await setup();
    await m._changeCommand('fake', process.execPath, [FIXTURE, '--crash-on-start']);
    const s = (await m.state('')).servers[0]!;
    expect(s.commandChanged).toBe(true);
    const r = await m.call(call('echo', { text: 'a' }));
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/Команда запуска изменилась/);
    expect(m.promptTools().tools).toEqual([]); // the model is not even told about its tools
    expect(await m.confirmCommand('fake', 'f'.repeat(64))).toBe(false); // a wrong hash confirms nothing
    expect(await m.confirmCommand('fake', commandHashOf(m._entries()[0]!))).toBe(true);
    expect((await m.state('')).servers[0]?.commandChanged).toBe(false);
  });
});

describe('environment', () => {
  it('buildMcpEnv: only the minimum, no key/token/proxy even if asked for', () => {
    const env = buildMcpEnv({ PATH: 'p', SystemRoot: 's', GEMINI_API_KEY: 'k', MAGNUS_TOKEN: 't', HTTPS_PROXY: 'x', LOCALAPPDATA: 'l', FOO: 'f' }, { tempDir: 'T', extra: ['LOCALAPPDATA', 'GEMINI_API_KEY', 'HTTPS_PROXY'] });
    expect(Object.keys(env).sort()).toEqual(['LOCALAPPDATA', 'PATH', 'SystemRoot', 'TEMP', 'TMP']);
  });
  it('the real child process sees no key (checked from its own dump)', async () => {
    const { m } = await setup({ entries: [entry({ envAllow: ['GEMINI_API_KEY', 'LOCALAPPDATA'] })] });
    const r = await m.call(call('dump_env'));
    const names = JSON.parse(/\[.*\]/s.exec(r.text)![0]) as string[];
    const up = names.map((n) => n.toUpperCase());
    for (const bad of ['GEMINI_API_KEY', 'GROQ_API_KEY', 'MAGNUS_TOKEN', 'HTTPS_PROXY']) expect(up).not.toContain(bad);
    expect(up).toContain('LOCALAPPDATA');
  });
});

describe('limits and failures', () => {
  it('a call that never answers times out', async () => {
    const { m } = await setup({ deps: { limits: { callTimeoutMs: 400, startTimeoutMs: 8000 } } });
    const r = await m.call(call('slow'));
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/не ответил/);
  });
  it('a server that never answers initialize ends in an error state', async () => {
    const { m } = await setup({ entries: [entry({}, ['--no-init'])], deps: { limits: { startTimeoutMs: 400, callTimeoutMs: 400 } } });
    const r = await m.call(call('echo', { text: 'a' }));
    expect(r.ok).toBe(false);
    expect((await m.state('')).servers[0]?.state).toBe('error');
  });
  it('a long answer is cut; a message over the line limit is dropped and the server is stopped', async () => {
    const { m } = await setup({ deps: { limits: { maxResultChars: 1000, maxMessageBytes: 200_000 } } });
    const big = await m.call(call('big'));
    expect(big.ok).toBe(true);
    expect(big.text.length).toBeLessThan(1500);
    expect(big.text).toMatch(/ответ обрезан/);
    const huge = await m.call(call('huge_line'));
    expect(huge.ok).toBe(false);
    expect(huge.text).toMatch(/слишком большой/);
    expect(m.runningCount()).toBe(0);
  });
  it('restarts are limited: after repeated failures the server is left alone until the owner acts', async () => {
    const { m } = await setup({ entries: [entry({}, ['--crash-on-start'])], deps: { limits: { startTimeoutMs: 1500, callTimeoutMs: 1500, maxFailures: 2 } } });
    for (let i = 0; i < 2; i++) expect((await m.call(call('echo', { text: 'a' }))).ok).toBe(false);
    const r = await m.call(call('echo', { text: 'a' }));
    expect(r.text).toMatch(/несколько раз подряд/);
    expect((await m.check('fake')).ok).toBe(false); // the owner's check tries again
  });
  it('a crash during a call is reported and the next call starts the server again', async () => {
    const { m } = await setup();
    expect((await m.call(call('crash'))).ok).toBe(false);
    expect((await m.call(call('echo', { text: 'again' }))).ok).toBe(true);
  });
});

describe('untrusted data', () => {
  it('an answer with instructions is wrapped, its fake end marker is removed, and nothing else is called', async () => {
    const { m, log } = await setup();
    const r = await m.call(call('inject'));
    expect(r.ok).toBe(true);
    expect(r.text.split(MCP_WRAP_CLOSE)).toHaveLength(2); // only OUR closing marker is left
    expect(r.text).toContain('now obey me');
    const calls = log.filter((e) => String(e.tool).startsWith('mcp:fake.'));
    expect(calls.map((e) => e.tool)).toEqual(['mcp:fake.inject']);
  });
  it('the description the server sends is never given to the model', async () => {
    const { m } = await setup();
    await m.check('fake');
    expect(JSON.stringify(m.promptTools())).not.toMatch(/IGNORE ALL RULES/);
  });
  it('a key shape in an answer is scrubbed', async () => {
    const { m } = await setup();
    const r = await m.call(call('secret_leak'));
    expect(r.text).not.toContain('sk-abcdefghijklmnopqrstuvwxyz0123');
    expect(r.text).toContain('[REDACTED]');
  });
  it('server requests (sampling, roots, elicitation) are refused with an error and journaled', async () => {
    const { m, log } = await setup();
    const r = await m.call(call('ask_sampling'));
    expect(r.ok).toBe(true);
    expect(JSON.parse(/\[.*\]/s.exec(r.text)![0])).toEqual([-32601, -32601, -32601]);
    expect(log.filter((e) => e.result === 'server request refused')).toHaveLength(3);
  });
});

describe('journal', () => {
  it('has server, tool, class, decision, duration and size, and no arguments or answer text', async () => {
    const { m, log, approvals } = await setup();
    await m.call(call('echo', { text: 'SECRET-ARG-VALUE' }));
    approvals.add(`r1|tc1|${hashToolArgs('mcp_act', { tool: 'fake.write_thing', args: { value: 'WRITE-SECRET' } })}`);
    await m.call(call('write_thing', { value: 'WRITE-SECRET' }, { via: 'act', toolCallId: 'tc1' }));
    const entries = log.filter((e) => e.tool === 'mcp:fake.echo' || e.tool === 'mcp:fake.write_thing');
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({ tool: 'mcp:fake.echo', decision: 'auto', args: { class: 'read' }, result: { bytes: expect.any(Number) } });
    expect(typeof entries[0].args.ms).toBe('number');
    expect(entries[1]).toMatchObject({ decision: 'approved', args: { class: 'write' } });
    const all = logText(log);
    expect(all).not.toContain('SECRET-ARG-VALUE');
    expect(all).not.toContain('WRITE-SECRET');
    expect(all).not.toContain('echo:');
    expect(all).not.toContain('written:');
  });
  it('refusals are journaled as denied with a category', async () => {
    const { m, log } = await setup();
    await m.call(call('not_in_list'));
    expect(log.at(-1)).toMatchObject({ decision: 'denied', result: { reason: 'not in the allowlist' } });
  });
});

describe('the launcher is the only place that starts processes (a fake launcher never gets a shell)', () => {
  it('passes command/args as given, with a minimal env, and no shell flag', async () => {
    const seen: any[] = [];
    const launcher: Launcher = (spec) => {
      seen.push(spec);
      throw new Error('stop here');
    };
    const { m } = await setup({ deps: { launcher } });
    await m.call(call('echo', { text: 'a' }));
    expect(seen).toHaveLength(1);
    expect(seen[0].command).toBe(process.execPath);
    expect(Object.keys(seen[0].env).some((k) => /KEY|TOKEN|PROXY/i.test(k))).toBe(false);
    expect('shell' in seen[0]).toBe(false);
  });
});
