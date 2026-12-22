import { MockLanguageModelV3, simulateReadableStream } from 'ai/test';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAgentHost } from '../src/app/agent/bootstrap.js';
import type { AgentEvent, FromAgent } from '../src/app/shared/agent-protocol.js';
import { approvedHash, makeTmpProject, type TmpProject } from './helpers.js';

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
const call = (name: string, id: string, args: unknown) => [
  { type: 'stream-start', warnings: [] },
  { type: 'tool-call', toolCallId: id, toolName: name, input: JSON.stringify(args) },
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

const ARGS = { path: 'note.txt', content: 'hello' };

function build(script: unknown[][], writeFiles = true) {
  const posted: FromAgent[] = [];
  const model = scripted(script);
  const host = createAgentHost({
    init: { type: 'init', projectRoot: p.root, env: {}, secrets: {}, permissions: { readFiles: true, writeFiles } },
    storageUrl: ':memory:',
    post: (m) => void posted.push(m),
    factories: { gemini: () => model, groq: () => model, ollama: () => model },
  });
  const events = (): AgentEvent[] => posted.filter((m): m is Extract<FromAgent, { type: 'event' }> => m.type === 'event').map((m) => m.event);
  const tools = () => events().filter((e): e is Extract<AgentEvent, { type: 'tool' }> => e.type === 'tool');
  const waitFor = async (pred: () => boolean) => {
    const t0 = Date.now();
    while (!pred()) {
      if (Date.now() - t0 > 8000) throw new Error(`timeout; ${JSON.stringify(events().map((e) => e.type))}`);
      await new Promise((r) => setTimeout(r, 10));
    }
  };
  const start = () => host.handle({ type: 'run', runId: 'run1', messages: [{ role: 'user', content: 'сделай' }], private: true });
  const decide = (decision: 'allow' | 'decline') =>
    host.handle({ type: 'approval_decision', runId: 'run1', toolCallId: 'w1', approvalId: 'ap1', decision, argsHash: approvedHash(p.sandbox, ARGS), reason: 'no' });
  return { host, events, tools, waitFor, start, decide };
}

describe('tool events carry the id of the call', () => {
  it('a normal tool call: call then result, both with the same call id and the tool name', async () => {
    const t = build([call('read_file', 'r1', { path: 'nope.txt' }), answer('ok')]);
    await t.start();
    const seq = t.tools().map((e) => [e.tool, e.state, e.toolCallId]);
    expect(seq[0]).toEqual(['read_file', 'call', 'r1']);
    expect(seq.at(-1)![2]).toBe('r1');
    expect(['result', 'error']).toContain(seq.at(-1)![1]);
  });

  it('a failing tool is reported as "error" (reading a file that does not exist)', async () => {
    const t = build([call('read_file', 'r1', { path: 'nope.txt' }), answer('ok')]);
    await t.start();
    expect(t.tools().find((e) => e.toolCallId === 'r1' && e.state !== 'call')?.state).toBe('error');
  });

  it('a model that only talks produces no tool event at all', async () => {
    const t = build([answer('Файл создан, всё готово.')]);
    await t.start();
    expect(t.tools()).toEqual([]);
  });
});

describe('what the stream says when an approval is declined, approved, or revoked', () => {
  it('declined: the call is marked "not_run" by our runner, and no "result" is reported for it', async () => {
    const t = build([call('write_file', 'w1', ARGS), answer('понял')]);
    const run = t.start();
    await t.waitFor(() => t.events().some((e) => e.type === 'approval_request'));
    await t.decide('decline');
    await run;
    const states = t.tools().filter((e) => e.toolCallId === 'w1').map((e) => e.state);
    expect(states).toContain('not_run');
    expect(states).not.toContain('result');
  });

  it('approved: the result is reported', async () => {
    const t = build([call('write_file', 'w1', ARGS), answer('готово')]);
    const run = t.start();
    await t.waitFor(() => t.events().some((e) => e.type === 'approval_request'));
    await t.decide('allow');
    await run;
    const states = t.tools().filter((e) => e.toolCallId === 'w1').map((e) => e.state);
    expect(states).toContain('result');
    expect(states).not.toContain('not_run');
  });

  it('approved but the permission was turned off meanwhile: reported as "error", never as "result"', async () => {
    const t = build([call('write_file', 'w1', ARGS), answer('ок')]);
    const run = t.start();
    await t.waitFor(() => t.events().some((e) => e.type === 'approval_request'));
    await t.host.handle({ type: 'permissions', readFiles: true, writeFiles: false, cloud: true });
    await t.decide('allow');
    await run;
    const states = t.tools().filter((e) => e.toolCallId === 'w1').map((e) => e.state);
    expect(states).not.toContain('result');
    expect(states).toContain('error');
  });

  it('arguments changed after the approval: "not_run"', async () => {
    const t = build([call('write_file', 'w1', ARGS), answer('ок')]);
    const run = t.start();
    await t.waitFor(() => t.events().some((e) => e.type === 'approval_request'));
    await t.host.handle({ type: 'approval_decision', runId: 'run1', toolCallId: 'w1', approvalId: 'ap1', decision: 'allow', argsHash: approvedHash(p.sandbox, { path: 'note.txt', content: 'OTHER' }) });
    await run;
    const states = t.tools().filter((e) => e.toolCallId === 'w1').map((e) => e.state);
    expect(states).toContain('not_run');
    expect(states).not.toContain('result');
  });
});
