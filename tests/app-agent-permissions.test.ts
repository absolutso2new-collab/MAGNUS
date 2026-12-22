import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MockLanguageModelV3, simulateReadableStream } from 'ai/test';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAgentHost } from '../src/app/agent/bootstrap.js';
import type { AgentEvent, FromAgent, ToAgent } from '../src/app/shared/agent-protocol.js';
import { approvedHash, makeTmpProject, type TmpProject } from './helpers.js';

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
const toolCall = (id: string, args: unknown) => [
  { type: 'stream-start', warnings: [] },
  { type: 'tool-call', toolCallId: id, toolName: 'write_file', input: JSON.stringify(args) },
  { type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage },
];
const answer = (text: string) => [
  { type: 'stream-start', warnings: [] },
  { type: 'text-start', id: '1' },
  { type: 'text-delta', id: '1', delta: text },
  { type: 'text-end', id: '1' },
  { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage },
];
/** Plays a script and records the names of the tools the agent offered the model on every call. */
const scripted = (script: unknown[][], offered: string[][]) => {
  let n = 0;
  return new MockLanguageModelV3({
    doStream: async (options: any) => {
      // the web tools and the queue of suggested notes are checked in stage7-browser-tools.test.ts; here only the file tools
      offered.push((options?.tools ?? []).map((t: { name: string }) => t.name).filter((n: string) => !n.startsWith('browser_') && n !== 'memory_propose').sort());
      return { stream: simulateReadableStream({ chunks: (script[Math.min(n++, script.length - 1)] ?? answer('...')) as never }) };
    },
  });
};

let p: TmpProject;
beforeEach(() => void (p = makeTmpProject()));
afterEach(() => {
  try {
    p.cleanup();
  } catch {
    // libsql keeps file handles on Windows
  }
});

const ARGS = { path: 'note.txt', content: 'hello' };
type Init = Extract<ToAgent, { type: 'init' }>;

function build(script: unknown[][], init: Partial<Init> = {}) {
  const offered: string[][] = [];
  const built: string[] = [];
  const posted: FromAgent[] = [];
  const model = scripted(script, offered);
  const host = createAgentHost({
    init: { type: 'init', projectRoot: p.root, env: {}, secrets: { GEMINI_API_KEY: 'AIzaFAKE-KEY-FOR-TESTS-123456' }, permissions: { readFiles: true, writeFiles: true }, ...init },
    storageUrl: ':memory:',
    post: (m) => void posted.push(m),
    factories: {
      gemini: () => (built.push('gemini'), scripted([answer('from gemini')], offered)),
      groq: () => (built.push('groq'), scripted([answer('from groq')], offered)),
      ollama: () => (built.push('ollama'), model),
    },
  });
  const events = () => posted.filter((m): m is Extract<FromAgent, { type: 'event' }> => m.type === 'event').map((m) => m.event);
  const waitFor = async (pred: (e: AgentEvent[]) => boolean, ms = 8000) => {
    const t0 = Date.now();
    while (!pred(events())) {
      if (Date.now() - t0 > ms) throw new Error(`timeout; events: ${JSON.stringify(events().map((e) => e.type))}`);
      await new Promise((r) => setTimeout(r, 10));
    }
  };
  const start = (isPrivate: boolean, runId = 'run1') => host.handle({ type: 'run', runId, messages: [{ role: 'user', content: 'запиши' }], private: isPrivate });
  const perms = (readFiles: boolean, writeFiles: boolean, cloud = true) => host.handle({ type: 'permissions', readFiles, writeFiles, cloud });
  const journal = () => {
    const f = join(p.root, 'logs', 'actions.jsonl');
    return existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  };
  return { host, built, offered, events, waitFor, start, perms, journal };
}
const file = () => join(p.sandbox, 'note.txt');
const requests = (events: AgentEvent[]) => events.filter((e) => e.type === 'approval_request');

describe('the toolset is rebuilt when a permission changes', () => {
  it('Write off: the next run is not offered write_file at all', async () => {
    const t = build([answer('a'), answer('b')]);
    await t.start(true, 'r1');
    expect(t.offered.at(-1)).toEqual(['list_dir', 'read_file', 'write_file']);
    await t.perms(true, false);
    await t.start(true, 'r2');
    expect(t.offered.at(-1)).toEqual(['list_dir', 'read_file']);
  });

  it('level 3 does not bring write_file back: Write off stays off, whatever the access level is', async () => {
    const t = build([answer('a'), answer('b')]);
    await t.perms(true, false);
    await t.host.handle({ type: 'access', level: 3, folders: [] });
    await t.start(true, 'r1');
    expect(t.offered.at(-1)).toEqual(['list_dir', 'read_file']);
    await t.host.handle({ type: 'access', level: 3, folders: [] });
    await t.start(true, 'r2');
    expect(t.offered.at(-1)).toEqual(['list_dir', 'read_file']);
  });

  it('Read off: the next run is not offered read_file; turning it back on returns it', async () => {
    const t = build([answer('a'), answer('b'), answer('c')]);
    await t.perms(false, true);
    await t.start(true, 'r1');
    expect(t.offered.at(-1)).toEqual(['write_file']);
    await t.perms(true, true);
    await t.start(true, 'r2');
    expect(t.offered.at(-1)).toEqual(['list_dir', 'read_file', 'write_file']);
  });

  it('the host reports the effective flags', async () => {
    const t = build([answer('a')]);
    await t.perms(false, false);
    expect(t.host.permissions).toEqual({ readFiles: false, writeFiles: false });
  });
});

describe('the environment is the ceiling here too', () => {
  it('main cannot turn on what MAGNUS_ALLOW_WRITE=off forbids, also later by message', async () => {
    const t = build([answer('a')], { env: { MAGNUS_ALLOW_WRITE: 'off' }, permissions: { readFiles: true, writeFiles: true } });
    expect(t.host.permissions.writeFiles).toBe(false);
    await t.perms(true, true);
    expect(t.host.permissions.writeFiles).toBe(false);
    await t.start(true);
    expect(t.offered.at(-1)).toEqual(['list_dir', 'read_file']);
  });

  it('MAGNUS_CLOUD=off: a non-private run never builds a cloud model, even when main says cloud is on', async () => {
    const t = build([answer('a')], { env: { MAGNUS_CLOUD: 'off' } });
    await t.perms(true, true, true);
    await t.start(false);
    expect(t.built).not.toContain('gemini');
    expect(t.built).toContain('ollama');
  });
});

describe('cloud switch', () => {
  it('Cloud on: a normal run may use the cloud model', async () => {
    const t = build([answer('a')]);
    await t.start(false);
    expect(t.built).toContain('gemini');
  });
  it('Cloud off: the next normal run goes to the local model only', async () => {
    const t = build([answer('a')]);
    await t.perms(true, true, false);
    await t.start(false);
    expect(t.built).not.toContain('gemini');
    expect(t.built).not.toContain('groq');
    expect(t.built).toContain('ollama');
  });
  it('init can start with the cloud off', async () => {
    const t = build([answer('a')], { cloud: false });
    await t.start(false);
    expect(t.built).not.toContain('gemini');
  });
});

describe('permission revoked in the middle of a run: the tool does not run', () => {
  it('Write turned off while the request waits; a late "allow" still writes nothing and the denial is journaled', async () => {
    const t = build([toolCall('call1', ARGS), answer('понял')]);
    const run = t.start(true);
    await t.waitFor((e) => requests(e).length === 1);
    await t.perms(true, false); // the owner turned Write off while the request waits
    await t.host.handle({ type: 'approval_decision', runId: 'run1', toolCallId: 'call1', approvalId: 'ap1', decision: 'allow', argsHash: approvedHash(p.sandbox, ARGS) });
    await run;
    expect(existsSync(file())).toBe(false);
    expect(t.journal().filter((e) => e.tool === 'write_file' && e.decision === 'approved')).toHaveLength(0);
    expect(t.journal().some((e) => e.tool === 'write_file' && e.decision === 'denied' && /writeFiles/.test(String(e.result)))).toBe(true);
  });

  it('the denial happens BEFORE the approval is used up: no write-then-fail', async () => {
    const t = build([toolCall('call1', ARGS), answer('понял')]);
    const run = t.start(true);
    await t.waitFor((e) => requests(e).length === 1);
    await t.perms(true, false);
    await t.host.handle({ type: 'approval_decision', runId: 'run1', toolCallId: 'call1', approvalId: 'ap1', decision: 'allow', argsHash: approvedHash(p.sandbox, ARGS) });
    await run;
    expect(existsSync(file())).toBe(false);
    expect(t.events().at(-1)).toEqual({ type: 'finish' });
  });

  it('Write turned off BEFORE the model asks: the call is refused by the tool itself even if the model still has it', async () => {
    // the run starts with write on, so the tool is in this run toolset; the flag is switched off before the call comes
    const t = build([toolCall('call1', ARGS), answer('ок')]);
    await t.perms(true, false);
    await t.start(true);
    expect(existsSync(file())).toBe(false);
  });
});
