import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MockLanguageModelV3, simulateReadableStream } from 'ai/test';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAgentHost } from '../src/app/agent/bootstrap.js';
import type { AgentEvent, FromAgent } from '../src/app/shared/agent-protocol.js';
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
/** A model that plays a script: each call to the model gets the next list of chunks. */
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
    // libsql keeps file handles on Windows until garbage collection
  }
});

const ARGS = { path: 'note.txt', content: 'hello from the model' };

function build(script: unknown[][]) {
  const built: string[] = [];
  const posted: FromAgent[] = [];
  const model = scripted(script); // ONE model for the whole test: its position in the script survives the resume
  const host = createAgentHost({
    init: {
      type: 'init',
      projectRoot: p.root,
      env: {},
      // a cloud key is present on purpose: a private run must still never build a cloud model
      secrets: { GEMINI_API_KEY: 'AIzaFAKE-KEY-FOR-TESTS-123456' },
      permissions: { readFiles: true, writeFiles: true },
    },
    storageUrl: ':memory:',
    post: (m) => void posted.push(m),
    factories: {
      gemini: () => (built.push('gemini'), scripted([answer('from gemini')])),
      groq: () => (built.push('groq'), scripted([answer('from groq')])),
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
  const start = (isPrivate: boolean) => host.handle({ type: 'run', runId: 'run1', messages: [{ role: 'user', content: 'запиши' }], private: isPrivate });
  const decide = (toolCallId: string, decision: 'allow' | 'decline', over: Record<string, unknown> = {}) =>
    host.handle({ type: 'approval_decision', runId: 'run1', toolCallId, approvalId: `ap-${toolCallId}`, decision, argsHash: approvedHash(p.sandbox, ARGS), ...over } as never);
  const journal = () => {
    const f = join(p.root, 'logs', 'actions.jsonl');
    return existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  };
  return { host, built, events, waitFor, start, decide, journal };
}
const file = () => join(p.sandbox, 'note.txt');
const requests = (events: AgentEvent[]) => events.filter((e) => e.type === 'approval_request');

describe('the real agent with the approval flow (Mastra + mock model)', () => {
  it('nothing is written while the request waits', async () => {
    const t = build([toolCall('call1', ARGS), answer('готово')]);
    const run = t.start(true);
    await t.waitFor((e) => requests(e).length === 1);
    expect(existsSync(file())).toBe(false);
    expect(t.events().some((e) => e.type === 'finish')).toBe(false);
    expect(requests(t.events())[0]).toMatchObject({ toolCallId: 'call1', tool: 'write_file', args: ARGS });
    await t.host.handle({ type: 'abort', runId: 'run1' });
    await run;
  });

  it('Allow: the file is written exactly as approved, and the run finishes with the model answer', async () => {
    const t = build([toolCall('call1', ARGS), answer('готово')]);
    const run = t.start(true);
    await t.waitFor((e) => requests(e).length === 1);
    await t.decide('call1', 'allow');
    await run;
    expect(readFileSync(file(), 'utf8')).toBe('hello from the model');
    expect(t.events().at(-1)).toEqual({ type: 'finish' });
    expect(t.events().filter((e) => e.type === 'text').map((e) => (e as { text: string }).text).join('')).toBe('готово');
    expect(t.journal().filter((e) => e.tool === 'write_file' && e.decision === 'approved')).toHaveLength(1);
  });

  it('a PRIVATE run stays private after the approval: no cloud model is ever built', async () => {
    const t = build([toolCall('call1', ARGS), answer('готово')]);
    const run = t.start(true);
    await t.waitFor((e) => requests(e).length === 1);
    await t.decide('call1', 'allow');
    await run;
    expect(t.built).not.toContain('gemini');
    expect(t.built).not.toContain('groq');
    expect(t.built).toContain('ollama');
  });

  it('Decline: the file is not written, the model is told, the run ends', async () => {
    const t = build([toolCall('call1', ARGS), answer('понял, не пишу')]);
    const run = t.start(true);
    await t.waitFor((e) => requests(e).length === 1);
    await t.decide('call1', 'decline', { reason: 'The owner declined this action. It was not performed.' });
    await run;
    expect(existsSync(file())).toBe(false);
    expect(t.events().at(-1)).toEqual({ type: 'finish' });
    expect(t.journal().filter((e) => e.tool === 'write_file' && e.decision === 'approved')).toHaveLength(0);
  });

  it('Allow with a hash of other arguments: nothing is written, the mismatch is reported', async () => {
    const t = build([toolCall('call1', ARGS), answer('ок')]);
    const run = t.start(true);
    await t.waitFor((e) => requests(e).length === 1);
    await t.decide('call1', 'allow', { argsHash: approvedHash(p.sandbox, { path: 'note.txt', content: 'NOT what was shown' }) });
    await run;
    expect(existsSync(file())).toBe(false);
    expect(t.events()).toContainEqual({ type: 'approval_args_changed', approvalId: 'ap-call1' });
  });

  it('SECOND BARRIER: even if Mastra itself is told to approve (bypassing our decision), the tool refuses without our one-time approval', async () => {
    const t = build([toolCall('call1', ARGS), answer('ок')]);
    const run = t.start(true);
    await t.waitFor((e) => requests(e).length === 1);
    const { runs } = await t.host.agent.listSuspendedRuns();
    expect(runs).toHaveLength(1);
    const { RequestContext } = await import('@mastra/core/request-context');
    const rc = new RequestContext();
    rc.set('taskId', 'run1');
    rc.set('private', true);
    // approve directly in Mastra, with no grant in our gate
    const resumed = await (t.host.agent as any).approveToolCall({ runId: runs[0]!.runId, toolCallId: 'call1', requestContext: rc });
    const reader = resumed.fullStream.getReader();
    while (!(await reader.read()).done) {
      // drain
    }
    expect(existsSync(file())).toBe(false);
    expect(t.journal().some((e) => e.tool === 'write_file' && e.decision === 'denied' && /not approved/i.test(String(e.result)))).toBe(true);
    await t.host.handle({ type: 'abort', runId: 'run1' });
    await run;
  });

  it('two identical calls in a row need two approvals', async () => {
    const t = build([toolCall('call1', ARGS), toolCall('call2', ARGS), answer('готово')]);
    const run = t.start(true);
    await t.waitFor((e) => requests(e).length === 1);
    await t.decide('call1', 'allow');
    await t.waitFor((e) => requests(e).length === 2); // the second identical call asks again
    expect(requests(t.events()).map((e) => (e as { toolCallId: string }).toolCallId)).toEqual(['call1', 'call2']);
    // the first approval did not cover the second call
    expect(t.journal().filter((e) => e.tool === 'write_file' && e.decision === 'approved')).toHaveLength(1);
    await t.decide('call2', 'decline', { reason: 'The owner declined this action. It was not performed.' });
    await run;
    expect(t.journal().filter((e) => e.tool === 'write_file' && e.decision === 'approved')).toHaveLength(1);
  });

  it('an approval for call1 cannot be replayed for the same call after it was used', async () => {
    const t = build([toolCall('call1', ARGS), answer('готово')]);
    const run = t.start(true);
    await t.waitFor((e) => requests(e).length === 1);
    await t.decide('call1', 'allow');
    await run;
    await t.decide('call1', 'allow'); // late duplicate: nobody is waiting any more
    expect(t.journal().filter((e) => e.tool === 'write_file' && e.decision === 'approved')).toHaveLength(1);
  });
});
