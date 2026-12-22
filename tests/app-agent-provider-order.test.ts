import { MockLanguageModelV3, simulateReadableStream } from 'ai/test';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAgentHost } from '../src/app/agent/bootstrap.js';
import type { ToAgent } from '../src/app/shared/agent-protocol.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
const answer = [
  { type: 'stream-start', warnings: [] },
  { type: 'text-start', id: '1' },
  { type: 'text-delta', id: '1', delta: 'ok' },
  { type: 'text-end', id: '1' },
  { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage },
];
const fake = () => new MockLanguageModelV3({ doStream: async () => ({ stream: simulateReadableStream({ chunks: answer as never }) }) });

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
const BOTH_KEYS = { GEMINI_API_KEY: 'AIzaFAKE-KEY-FOR-TESTS-123456', GROQ_API_KEY: 'gsk_FAKE-KEY-FOR-TESTS-123456' };

/** `run` returns the models the agent actually created for that run, in order. */
function build(init: Partial<Init> = {}) {
  let built: string[] = [];
  const host = createAgentHost({
    init: { type: 'init', projectRoot: p.root, env: {}, secrets: BOTH_KEYS, permissions: { readFiles: true, writeFiles: false }, ...init },
    storageUrl: ':memory:',
    post: () => undefined,
    factories: {
      gemini: () => (built.push('gemini'), fake()),
      groq: () => (built.push('groq'), fake()),
      ollama: () => (built.push('ollama'), fake()),
    },
  });
  const run = async (isPrivate: boolean, providerOrder?: unknown) => {
    built = [];
    await host.handle({ type: 'run', runId: `r${Math.random().toString(16).slice(2, 8)}`, messages: [{ role: 'user', content: 'привет' }], private: isPrivate, ...(providerOrder === undefined ? {} : { providerOrder }) } as never);
    return [...new Set(built)]; // Mastra resolves the model function more than once per run: the first occurrence order is what counts
  };
  const perms = (cloud: boolean) => host.handle({ type: 'permissions', readFiles: true, writeFiles: false, cloud });
  return { run, perms };
}

describe('the order chosen by the owner is applied to the next request', () => {
  it('without an order: the environment order, as before', async () => {
    expect(await build().run(false)).toEqual(['gemini', 'groq', 'ollama']);
  });

  it('a chosen order replaces it; Ollama is always last', async () => {
    expect(await build().run(false, ['groq', 'gemini'])).toEqual(['groq', 'gemini', 'ollama']);
  });

  it('a provider that is not in the list is off', async () => {
    const t = build();
    expect(await t.run(false, ['groq'])).toEqual(['groq', 'ollama']);
    expect(await t.run(false, [])).toEqual(['ollama']);
  });

  it('every run sets the order again: a run without one goes back to the environment order', async () => {
    const t = build();
    expect(await t.run(false, ['groq'])).toEqual(['groq', 'ollama']);
    expect(await t.run(false)).toEqual(['gemini', 'groq', 'ollama']);
  });
});

describe('the agent cuts the order to its own ceiling, whatever main sends', () => {
  it('garbage inside the list is ignored', async () => {
    expect(await build().run(false, [1, null, {}, 'openai', 'ollama', 'groq', 'groq'])).toEqual(['groq', 'ollama']);
  });

  it('something that is not a list is ignored: the environment order stays, and never more than the environment allows', async () => {
    const t = build();
    for (const bad of ['groq', 7, { 0: 'groq' }, true]) expect(await t.run(false, bad), JSON.stringify(bad)).toEqual(['gemini', 'groq', 'ollama']);
  });

  it('a provider the environment does not allow is never built, even if main asks for it', async () => {
    const t = build({ env: { MAGNUS_PROVIDER_ORDER: 'groq,ollama' } });
    expect(await t.run(false, ['gemini', 'groq'])).toEqual(['groq', 'ollama']);
  });

  it('a provider without a key is never built, even if main asks for it', async () => {
    const t = build({ secrets: { GEMINI_API_KEY: BOTH_KEYS.GEMINI_API_KEY } });
    expect(await t.run(false, ['groq', 'gemini'])).toEqual(['gemini', 'ollama']);
  });

  it('MAGNUS_CLOUD=off: only Ollama, whatever order main sends and whatever the Cloud switch says', async () => {
    const t = build({ env: { MAGNUS_CLOUD: 'off' }, cloud: true });
    await t.perms(true);
    expect(await t.run(false, ['groq', 'gemini'])).toEqual(['ollama']);
  });
});

describe('private means Ollama only, for every order', () => {
  it('no cloud model is even created', async () => {
    const t = build();
    for (const order of [undefined, [], ['groq'], ['gemini', 'groq'], ['groq', 'gemini'], 'groq', ['ollama', 'gemini']]) {
      expect(await t.run(true, order), JSON.stringify(order)).toEqual(['ollama']);
    }
  });
});

describe('the Cloud switch and MAGNUS_CLOUD=off give the same result', () => {
  it('Cloud switch off (environment on) and environment off (switch on): only Ollama, for several orders', async () => {
    const switchedOff = build({ cloud: false });
    const envOff = build({ env: { MAGNUS_CLOUD: 'off' }, cloud: true });
    for (const order of [undefined, [], ['groq'], ['groq', 'gemini']]) {
      const a = await switchedOff.run(false, order);
      const b = await envOff.run(false, order);
      expect(a, JSON.stringify(order)).toEqual(['ollama']);
      expect(b, JSON.stringify(order)).toEqual(a);
    }
  });

  it('turning the switch off later by message gives the same result as the environment', async () => {
    const t = build();
    expect(await t.run(false, ['groq', 'gemini'])).toEqual(['groq', 'gemini', 'ollama']);
    await t.perms(false);
    expect(await t.run(false, ['groq', 'gemini'])).toEqual(['ollama']);
  });
});
