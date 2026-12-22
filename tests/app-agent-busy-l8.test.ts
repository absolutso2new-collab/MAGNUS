import { join } from 'node:path';
import { MockLanguageModelV3, simulateReadableStream } from 'ai/test';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAgentHost } from '../src/app/agent/bootstrap.js';
import type { AgentEvent, FromAgent } from '../src/app/shared/agent-protocol.js';
import { approvedHash, makeTmpProject, type TmpProject } from './helpers.js';

// Audit L8: a second "run" message while a run works must be refused BEFORE it touches the access of the running run.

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

const WRITE = { path: 'a.txt', content: 'hello' };

const LEVEL3 = () => ({ level: 3 as const, folders: [] as string[], until: Date.now() + 3_600_000 });

function build(script: unknown[][]) {
  const posted: FromAgent[] = [];
  const model = scripted(script); // ONE model: its position in the script survives the resume
  const host = createAgentHost({
    init: { type: 'init', projectRoot: p.root, env: {}, secrets: {}, permissions: { readFiles: true, writeFiles: true }, cloud: false },
    storageUrl: ':memory:',
    post: (m) => void posted.push(m),
    factories: { gemini: () => scripted([answer('g')]), groq: () => scripted([answer('g')]), ollama: () => model },
  });
  const events = (runId?: string): AgentEvent[] => posted.filter((m): m is Extract<FromAgent, { type: 'event' }> => m.type === 'event' && (runId === undefined || m.runId === runId)).map((m) => m.event);
  const waitApproval = async () => {
    const t0 = Date.now();
    while (!events('run1').some((e) => e.type === 'approval_request')) {
      if (Date.now() - t0 > 8000) throw new Error('timeout');
      await new Promise((r) => setTimeout(r, 10));
    }
  };
  const approve = () =>
    host.handle({ type: 'approval_decision', runId: 'run1', toolCallId: 'c1', approvalId: 'ap-c1', decision: 'allow', argsHash: approvedHash(p.sandbox, WRITE) } as never);
  return { host, events, waitApproval, approve };
}

describe('L8: a refused second run changes nothing in the running one', () => {
  it('the second message is refused and run 1 keeps its access level (level 3 can still read outside after it)', async () => {
    const t = build([call('write_file', 'c1', WRITE), call('read_file', 'c2', { path: join(p.elsewhere, 'secret.txt') }), answer('готово')]);
    const run1 = t.host.handle({ type: 'run', runId: 'run1', messages: [{ role: 'user', content: 'x' }], private: true, access: LEVEL3() });
    await t.waitApproval();
    await t.host.handle({ type: 'run', runId: 'run2', messages: [{ role: 'user', content: 'y' }], private: true }); // level 1 request
    expect(t.events('run2')).toEqual([{ type: 'error', message: expect.stringMatching(/already working/) }]);
    await t.approve();
    await run1;
    expect(t.events('run1')).toContainEqual({ type: 'outside_read' }); // level 3 was not reset by the refused run
  });

  it('a refused second run does not clear the "holds personal data" state: the file written after it is still marked', async () => {
    const t = build([call('read_file', 'c0', { path: join(p.elsewhere, 'secret.txt') }), call('write_file', 'c1', WRITE), answer('готово')]);
    const run1 = t.host.handle({ type: 'run', runId: 'run1', messages: [{ role: 'user', content: 'x' }], private: true, access: LEVEL3() });
    await t.waitApproval();
    await t.host.handle({ type: 'run', runId: 'run2', messages: [{ role: 'user', content: 'y' }], private: true });
    await t.approve();
    await run1;
    expect(t.events('run1')).toContainEqual({ type: 'tainted_file', path: join(p.sandbox, 'a.txt') });
  });
});
