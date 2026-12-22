import { MockLanguageModelV3, simulateReadableStream } from 'ai/test';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAgentHost } from '../src/app/agent/bootstrap.js';
import type { AgentEvent, FromAgent, ToAgent } from '../src/app/shared/agent-protocol.js';
import { DEFAULT_LIMITS, type Limits } from '../src/security/limits.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

const usageOf = (input: number, output: number) => ({ inputTokens: { total: input, noCache: input, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: output, text: output, reasoning: 0 } });
const readCall = (n: number, usage = usageOf(1, 1)) => [
  { type: 'stream-start', warnings: [] },
  { type: 'tool-call', toolCallId: `c${n}`, toolName: 'read_file', input: JSON.stringify({ path: `missing-${n}.txt` }) },
  { type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage },
];
const answer = (text: string) => [
  { type: 'stream-start', warnings: [] },
  { type: 'text-start', id: '1' },
  { type: 'text-delta', id: '1', delta: text },
  { type: 'text-end', id: '1' },
  { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage: usageOf(1, 1) },
];
/** A model that plays a script and counts how many times it was called. */
const scripted = (script: unknown[][], counter: { calls: number }) => {
  let n = 0;
  return new MockLanguageModelV3({
    doStream: async () => {
      counter.calls++;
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

type Init = Extract<ToAgent, { type: 'init' }>;
function build(script: unknown[][], init: Partial<Init> = {}) {
  const counter = { calls: 0 };
  const posted: FromAgent[] = [];
  const model = scripted(script, counter);
  const host = createAgentHost({
    init: { type: 'init', projectRoot: p.root, env: {}, secrets: {}, permissions: { readFiles: true, writeFiles: false }, ...init },
    storageUrl: ':memory:',
    post: (m) => void posted.push(m),
    factories: { gemini: () => model, groq: () => model, ollama: () => model },
  });
  const events = (): AgentEvent[] => posted.filter((m): m is Extract<FromAgent, { type: 'event' }> => m.type === 'event').map((m) => m.event);
  const run = (limits?: Partial<Limits>, runId = 'r1') => host.handle({ type: 'run', runId, messages: [{ role: 'user', content: 'читай' }], private: true, ...(limits ? { limits } : {}) } as never);
  return { host, counter, posted, events, run };
}
const FIVE_CALLS = [readCall(1), readCall(2), readCall(3), readCall(4), answer('конец')];

describe('limits are applied from the next run', () => {
  it('without a limit message the model works until it answers (5 calls here)', async () => {
    const t = build(FIVE_CALLS);
    await t.run();
    expect(t.counter.calls).toBe(5);
  });

  it('steps: 2 stops the run after two model calls', async () => {
    const t = build(FIVE_CALLS);
    await t.run({ steps: 2 });
    expect(t.counter.calls).toBe(2);
    expect(t.events().at(-1)).toEqual({ type: 'finish' });
  });

  it('the next run can have a different limit (nothing is frozen)', async () => {
    const t = build(FIVE_CALLS);
    await t.run({ steps: 2 }, 'r1');
    const first = t.counter.calls;
    await t.run({ steps: 3 }, 'r2');
    expect(t.counter.calls - first).toBe(3);
  });

  it('tokens: a run that already spent the limit stops after that step', async () => {
    const big = usageOf(600, 500); // 1100 tokens per step
    const t = build([readCall(1, big), readCall(2, big), readCall(3, big), answer('конец')]);
    await t.run({ tokens: 1000 });
    expect(t.counter.calls).toBe(1);
  });

  it('values above the ceiling are cut by the agent itself (main is not trusted)', async () => {
    const t = build([readCall(1), readCall(2), readCall(3), readCall(4), readCall(5), readCall(6), readCall(7), readCall(8), readCall(9), readCall(10), readCall(11), readCall(12), readCall(13), readCall(14), readCall(15), readCall(16), readCall(17), readCall(18), answer('x')], { env: { MAGNUS_MAX_STEPS: '15' } });
    await t.run({ steps: 25 });
    expect(t.counter.calls).toBe(15);
  });

  it('the environment ceiling wins when no limit is sent: 20 by default', async () => {
    const many = Array.from({ length: 30 }, (_, i) => readCall(i + 1));
    const t = build(many);
    await t.run();
    expect(t.counter.calls).toBe(DEFAULT_LIMITS.steps);
  });
});

describe('usage of the running task (from step-finish chunks)', () => {
  it('one usage event per finished step, with the running totals', async () => {
    const t = build([readCall(1), readCall(2), answer('ok')]);
    await t.run();
    const usage = t.events().filter((e): e is Extract<AgentEvent, { type: 'usage' }> => e.type === 'usage');
    expect(usage.map((u) => u.steps)).toEqual([1, 2, 3]);
    expect(usage.map((u) => u.tokens)).toEqual([2, 4, 6]);
    expect(usage.at(-1)!.elapsedMs).toBeGreaterThanOrEqual(0);
  });

  it('the count starts again for the next run', async () => {
    const t = build([answer('a'), answer('b')]);
    await t.run(undefined, 'r1');
    await t.run(undefined, 'r2');
    const usage = t.events().filter((e) => e.type === 'usage') as Array<{ steps: number }>;
    expect(usage.map((u) => u.steps)).toEqual([1, 1]);
  });
});

describe('providers status for the panel', () => {
  it('the agent reports the order and cooldowns after a run', async () => {
    const t = build([answer('a')]);
    await t.run();
    const msg = t.posted.filter((m) => m.type === 'providers').at(-1) as { providers: Array<{ id: string; available: boolean }> } | undefined;
    expect(msg).toBeDefined();
    expect(msg!.providers.map((x) => x.id)).toContain('ollama');
    expect(msg!.providers.every((x) => x.available)).toBe(true);
  });
});
