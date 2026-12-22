import { RequestContext } from '@mastra/core/request-context';
import { MockLanguageModelV3, simulateReadableStream } from 'ai/test';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRunner } from '../src/app/agent/runner.js';
import type { AgentEvent } from '../src/app/shared/agent-protocol.js';
import { loadConfig } from '../src/config/providers.js';
import { createAppLogger } from '../src/core/app-log.js';
import { createMagnus } from '../src/mastra/agent.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

const usage = { inputTokens: { total: 3, noCache: 3, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 2, text: 2, reasoning: 0 } };
const okModel = (text: string) =>
  new MockLanguageModelV3({
    doStream: async () => ({
      stream: simulateReadableStream({
        chunks: [
          { type: 'stream-start', warnings: [] },
          { type: 'text-start', id: '1' },
          { type: 'text-delta', id: '1', delta: text },
          { type: 'text-end', id: '1' },
          { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage },
        ] as never,
      }),
    }),
  });
const brokenModel = () =>
  new MockLanguageModelV3({
    doStream: async () => {
      throw Object.assign(new Error('User location is not supported'), { statusCode: 400 });
    },
  });

let p: TmpProject;
beforeEach(() => void (p = makeTmpProject()));
afterEach(() => p.cleanup());

function build(factoryOverrides: Partial<Record<'gemini' | 'groq' | 'ollama', () => unknown>> = {}) {
  const config = loadConfig({ GEMINI_API_KEY: 'k-gemini-123456', GROQ_API_KEY: 'k-groq-123456' }, p.root);
  const built: string[] = [];
  const mk = (id: 'gemini' | 'groq' | 'ollama', model: () => unknown) => () => {
    built.push(id);
    return (factoryOverrides[id] ?? model)();
  };
  const { agent } = createMagnus({
    config,
    appLog: createAppLogger({ dir: `${p.root}/logs` }),
    actionLog: { append: () => undefined },
    permissions: { readFiles: true, writeFiles: false },
    factories: { gemini: mk('gemini', () => okModel('answer from gemini')), groq: mk('groq', () => okModel('answer from groq')), ollama: mk('ollama', () => okModel('answer from ollama')) },
  });
  const runner = createRunner({ agent: agent as never, redactText: (t) => t });
  const events: AgentEvent[] = [];
  const run = async (isPrivate: boolean) => {
    await runner.run({ runId: 'run1', messages: [{ role: 'user', content: 'hi' }], private: isPrivate }, (_id, e) => void events.push(e));
    return events.filter((e) => e.type === 'text').map((e) => (e as { text: string }).text).join('');
  };
  return { built, events, run };
}

describe('the real agent with mock models', () => {
  it('private mode: the cloud factories are never called, only the local model answers', async () => {
    const { built, run, events } = build();
    expect(await run(true)).toBe('answer from ollama');
    expect(built).not.toContain('gemini');
    expect(built).not.toContain('groq');
    expect(events.at(-1)).toEqual({ type: 'finish' });
  });

  it('normal mode: the first cloud model answers', async () => {
    const { run } = build();
    expect(await run(false)).toBe('answer from gemini');
  });

  it('falls back to the next model when the first one fails', async () => {
    const { run, events } = build({ gemini: brokenModel });
    const text = await run(false);
    expect(text).toBe('answer from groq');
    expect(events.at(-1)).toEqual({ type: 'finish' });
  });

  it('RequestContext is the real Mastra class (guard against a fake in the runner)', () => {
    expect(new RequestContext().get('x')).toBeUndefined();
  });
});
