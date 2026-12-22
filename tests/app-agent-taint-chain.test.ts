import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MockLanguageModelV3, simulateReadableStream } from 'ai/test';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAgentHost } from '../src/app/agent/bootstrap.js';
import type { AgentEvent, FromAgent } from '../src/app/shared/agent-protocol.js';
import { approvedHash, makeTmpProject, type TmpProject } from './helpers.js';

// Audit M5, the whole chain on the real agent: read outside the sandbox -> write a file -> a cloud run cannot read that file.

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
const call = (tool: string, id: string, args: unknown) => [
  { type: 'stream-start', warnings: [] },
  { type: 'tool-call', toolCallId: id, toolName: tool, input: JSON.stringify(args) },
  { type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage },
];
const answer = (text: string) => [
  { type: 'stream-start', warnings: [] },
  { type: 'text-start', id: '1' },
  { type: 'text-delta', id: '1', delta: text },
  { type: 'text-end', id: '1' },
  { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage },
];
const scripted = (script: unknown[][]) => {
  let n = 0;
  return new MockLanguageModelV3({ doStream: async () => ({ stream: simulateReadableStream({ chunks: (script[Math.min(n++, script.length - 1)] ?? answer('...')) as never }) }) });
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

const WRITE = { path: 'summary.txt', content: 'summary of the personal file' };

function build(cloudScript: unknown[][]) {
  const posted: FromAgent[] = [];
  const local = scripted([call('read_file', 'c1', { path: join(p.elsewhere, 'secret.txt') }), call('write_file', 'c2', WRITE), answer('готово')]);
  const cloud = scripted(cloudScript);
  const host = createAgentHost({
    init: { type: 'init', projectRoot: p.root, env: {}, secrets: { GEMINI_API_KEY: 'AIzaFAKE-KEY-FOR-TESTS-123456' }, permissions: { readFiles: true, writeFiles: true }, cloud: false },
    storageUrl: ':memory:',
    post: (m) => void posted.push(m),
    factories: { gemini: () => cloud, groq: () => scripted([answer('groq')]), ollama: () => local },
  });
  const events = (): AgentEvent[] => posted.filter((m): m is Extract<FromAgent, { type: 'event' }> => m.type === 'event').map((m) => m.event);
  const waitFor = async (pred: (e: AgentEvent[]) => boolean, ms = 8000) => {
    const t0 = Date.now();
    while (!pred(events())) {
      if (Date.now() - t0 > ms) throw new Error(`timeout; events: ${JSON.stringify(events().map((e) => e.type))}`);
      await new Promise((r) => setTimeout(r, 10));
    }
  };
  const journal = () => {
    const f = join(p.root, 'logs', 'actions.jsonl');
    return existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  };
  /** Run 1: level 3, local only (cloud off), reads the personal file and writes a summary into the sandbox. */
  async function runPersonal() {
    const run = host.handle({ type: 'run', runId: 'run1', messages: [{ role: 'user', content: 'сделай выжимку' }], private: false, access: { level: 3, folders: [], until: Date.now() + 3_600_000 } });
    await waitFor((e) => e.some((x) => x.type === 'approval_request'));
    await host.handle({ type: 'approval_decision', runId: 'run1', toolCallId: 'c2', approvalId: 'ap-c2', decision: 'allow', argsHash: approvedHash(p.sandbox, WRITE) } as never);
    await run;
  }
  const secondRun = (extra: Record<string, unknown> = {}) =>
    host.handle({ type: 'run', runId: 'run2', messages: [{ role: 'user', content: 'прочитай выжимку' }], private: false, ...extra } as never);
  return { host, events, journal, runPersonal, secondRun };
}

const taintedPaths = (events: AgentEvent[]) => events.flatMap((e) => (e.type === 'tainted_file' ? [e.path] : []));
const deniedTainted = (j: any[]) => j.filter((e) => e.tool === 'read_file' && e.decision === 'denied' && e.result?.category === 'tainted');

describe('read outside -> write -> cloud read refuses', () => {
  it('the write after an outside read is reported as a marked file', async () => {
    const t = build([answer('x')]);
    await t.runPersonal();
    expect(existsSync(join(p.sandbox, 'summary.txt'))).toBe(true);
    expect(taintedPaths(t.events())).toEqual([join(p.sandbox, 'summary.txt')]);
  });

  it('a cloud run (main sends the marked list) cannot read the file', async () => {
    const t = build([call('read_file', 'r1', { path: 'summary.txt' }), answer('прочитал')]);
    await t.runPersonal();
    await t.host.handle({ type: 'permissions', readFiles: true, writeFiles: true, cloud: true });
    await t.secondRun({ tainted: taintedPaths(t.events()).map((x) => x.toLowerCase()) });
    expect(deniedTainted(t.journal())).toHaveLength(1);
  });

  it('even if main sends no list, the agent remembers what it marked itself', async () => {
    const t = build([call('read_file', 'r1', { path: 'summary.txt' }), answer('прочитал')]);
    await t.runPersonal();
    await t.host.handle({ type: 'permissions', readFiles: true, writeFiles: true, cloud: true });
    await t.secondRun();
    expect(deniedTainted(t.journal())).toHaveLength(1);
  });

  it('a private run reads the marked file, and what it writes next is marked too', async () => {
    const t = build([answer('x')]);
    await t.runPersonal();
    const marks = taintedPaths(t.events()).map((x) => x.toLowerCase());
    // local model of run 3: reads the marked file, then writes a second file
    const reads = scripted([call('read_file', 'r1', { path: 'summary.txt' }), call('write_file', 'w1', { path: 'second.txt', content: 'derived again' }), answer('ok')]);
    const posted: FromAgent[] = [];
    const host2 = createAgentHost({
      init: { type: 'init', projectRoot: p.root, env: {}, secrets: {}, permissions: { readFiles: true, writeFiles: true }, cloud: false },
      storageUrl: ':memory:',
      post: (m) => void posted.push(m),
      factories: { gemini: () => scripted([answer('g')]), groq: () => scripted([answer('g')]), ollama: () => reads },
    });
    const run = host2.handle({ type: 'run', runId: 'run3', messages: [{ role: 'user', content: 'ещё' }], private: true, tainted: marks } as never);
    const t0 = Date.now();
    const evs = () => posted.filter((m): m is Extract<FromAgent, { type: 'event' }> => m.type === 'event').map((m) => m.event);
    while (!evs().some((e) => e.type === 'approval_request')) {
      if (Date.now() - t0 > 8000) throw new Error('timeout');
      await new Promise((r) => setTimeout(r, 10));
    }
    await host2.handle({ type: 'approval_decision', runId: 'run3', toolCallId: 'w1', approvalId: 'ap-w1', decision: 'allow', argsHash: approvedHash(p.sandbox, { path: 'second.txt', content: 'derived again' }) } as never);
    await run;
    expect(evs()).toContainEqual({ type: 'outside_read' });
    expect(taintedPaths(evs())).toEqual([join(p.sandbox, 'second.txt')]);
  });

  it('an unmarked file is read by a cloud run as before', async () => {
    const t = build([call('read_file', 'r1', { path: 'clean.txt' }), answer('ok')]);
    await t.host.handle({ type: 'permissions', readFiles: true, writeFiles: true, cloud: true });
    await t.secondRun();
    expect(deniedTainted(t.journal())).toHaveLength(0);
  });

  it('the list from main is authoritative: an empty list means the owner cleared the marks', async () => {
    const t = build([call('read_file', 'r1', { path: 'summary.txt' }), answer('прочитал')]);
    await t.runPersonal();
    await t.host.handle({ type: 'permissions', readFiles: true, writeFiles: true, cloud: true });
    await t.secondRun({ tainted: [] });
    expect(deniedTainted(t.journal())).toHaveLength(0);
  });

  it('a private run that read nothing outside still marks what it writes (its context may hold personal text)', async () => {
    const posted: FromAgent[] = [];
    const model = scripted([call('write_file', 'w1', WRITE), answer('ok')]); // ONE model: its position in the script must survive the resume
    const host = createAgentHost({
      init: { type: 'init', projectRoot: p.root, env: {}, secrets: {}, permissions: { readFiles: true, writeFiles: true }, cloud: false },
      storageUrl: ':memory:',
      post: (m) => void posted.push(m),
      factories: { gemini: () => scripted([answer('g')]), groq: () => scripted([answer('g')]), ollama: () => model },
    });
    const evs = () => posted.filter((m): m is Extract<FromAgent, { type: 'event' }> => m.type === 'event').map((m) => m.event);
    const run = host.handle({ type: 'run', runId: 'run9', messages: [{ role: 'user', content: 'запиши' }], private: true } as never);
    const t0 = Date.now();
    while (!evs().some((e) => e.type === 'approval_request')) {
      if (Date.now() - t0 > 8000) throw new Error('timeout');
      await new Promise((r) => setTimeout(r, 10));
    }
    await host.handle({ type: 'approval_decision', runId: 'run9', toolCallId: 'w1', approvalId: 'ap-w1', decision: 'allow', argsHash: approvedHash(p.sandbox, WRITE) } as never);
    await run;
    expect(existsSync(join(p.sandbox, 'summary.txt'))).toBe(true);
    expect(taintedPaths(evs())).toEqual([join(p.sandbox, 'summary.txt')]);
  });

  it('a run that is not private and read nothing outside writes an ordinary, unmarked file', async () => {
    const posted: FromAgent[] = [];
    const model = scripted([call('write_file', 'w1', WRITE), answer('ok')]);
    const host = createAgentHost({
      init: { type: 'init', projectRoot: p.root, env: {}, secrets: { GEMINI_API_KEY: 'AIzaFAKE-KEY-FOR-TESTS-123456' }, permissions: { readFiles: true, writeFiles: true }, cloud: true },
      storageUrl: ':memory:',
      post: (m) => void posted.push(m),
      factories: { gemini: () => model, groq: () => scripted([answer('g')]), ollama: () => scripted([answer('g')]) },
    });
    const evs = () => posted.filter((m): m is Extract<FromAgent, { type: 'event' }> => m.type === 'event').map((m) => m.event);
    const run = host.handle({ type: 'run', runId: 'run8', messages: [{ role: 'user', content: 'запиши' }], private: false } as never);
    const t0 = Date.now();
    while (!evs().some((e) => e.type === 'approval_request')) {
      if (Date.now() - t0 > 8000) throw new Error('timeout');
      await new Promise((r) => setTimeout(r, 10));
    }
    await host.handle({ type: 'approval_decision', runId: 'run8', toolCallId: 'w1', approvalId: 'ap-w1', decision: 'allow', argsHash: approvedHash(p.sandbox, WRITE) } as never);
    await run;
    expect(existsSync(join(p.sandbox, 'summary.txt'))).toBe(true);
    expect(taintedPaths(evs())).toEqual([]);
  });
  it('laundering through the private history: read outside (private) -> write in a later private run -> cloud read refuses', async () => {
    const posted: FromAgent[] = [];
    const local = scripted([call('write_file', 'w1', WRITE), answer('ok')]);
    const cloud = scripted([call('read_file', 'r1', { path: 'summary.txt' }), answer('read')]);
    const host = createAgentHost({
      init: { type: 'init', projectRoot: p.root, env: {}, secrets: { GEMINI_API_KEY: 'AIzaFAKE-KEY-FOR-TESTS-123456' }, permissions: { readFiles: true, writeFiles: true }, cloud: true },
      storageUrl: ':memory:',
      post: (m) => void posted.push(m),
      factories: { gemini: () => cloud, groq: () => scripted([answer('g')]), ollama: () => local },
    });
    const evs = () => posted.filter((m): m is Extract<FromAgent, { type: 'event' }> => m.type === 'event').map((m) => m.event);
    // run 2 of the story: private, its context holds the personal text, it reads nothing itself
    const run = host.handle({ type: 'run', runId: 'run2', messages: [{ role: 'user', content: 'личное из файла' }, { role: 'assistant', content: 'secret text' }, { role: 'user', content: 'запиши, что знаешь' }], private: true, access: { level: 3, folders: [], until: Date.now() + 3_600_000 } } as never);
    const t0 = Date.now();
    while (!evs().some((e) => e.type === 'approval_request')) {
      if (Date.now() - t0 > 8000) throw new Error('timeout');
      await new Promise((r) => setTimeout(r, 10));
    }
    await host.handle({ type: 'approval_decision', runId: 'run2', toolCallId: 'w1', approvalId: 'ap-w1', decision: 'allow', argsHash: approvedHash(p.sandbox, WRITE) } as never);
    await run;
    const marks = taintedPaths(evs()).map((x) => x.toLowerCase());
    expect(marks).toEqual([join(p.sandbox, 'summary.txt').toLowerCase()]);
    // run 3: an ordinary cloud run; main sends the list it stored
    await host.handle({ type: 'run', runId: 'run3', messages: [{ role: 'user', content: 'прочитай' }], private: false, tainted: marks } as never);
    const f = join(p.root, 'logs', 'actions.jsonl');
    const j = existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
    expect(deniedTainted(j)).toHaveLength(1);
  });
});
