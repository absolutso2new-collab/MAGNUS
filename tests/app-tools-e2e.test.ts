import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MockLanguageModelV3, simulateReadableStream } from 'ai/test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAgentHost } from '../src/app/agent/bootstrap.js';
import type { AgentClient } from '../src/app/main/agent-client.js';
import { createChatService } from '../src/app/main/chat-service.js';
import { openHistoryStore, type HistoryStore } from '../src/app/main/history-store.js';
import type { AgentEvent, FromAgent } from '../src/app/shared/agent-protocol.js';
import type { ChatEvent } from '../src/app/shared/chat.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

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
let store: HistoryStore;
beforeEach(async () => {
  p = makeTmpProject();
  store = await openHistoryStore({ url: `file:${join(p.root, 'state.db').replace(/\\/g, '/')}`, secrets: () => [] });
});
afterEach(async () => {
  await store.close();
  try {
    p.cleanup();
  } catch {
    // libsql keeps file handles on Windows
  }
});

/** The real agent process logic (Mastra + a scripted model) behind the real chat service. */
async function ask(script: unknown[][]) {
  const model = scripted(script);
  let route: ((runId: string, e: AgentEvent) => void) | undefined;
  const host = createAgentHost({
    init: { type: 'init', projectRoot: p.root, env: {}, secrets: {}, permissions: { readFiles: true, writeFiles: true } },
    storageUrl: ':memory:',
    post: (m: FromAgent) => {
      if (m.type === 'event') route?.(m.runId, m.event);
    },
    factories: { gemini: () => model, groq: () => model, ollama: () => model },
  });
  const agent: AgentClient = {
    run: async (req, onEvent) => {
      route = (runId, e) => runId === req.runId && onEvent(e);
      await host.handle({ type: 'run', runId: req.runId, messages: req.messages, private: req.private });
    },
    abort: (runId) => void host.handle({ type: 'abort', runId }),
    decideApproval: () => undefined,
  };
  const chat: ChatEvent[] = [];
  // no approvals service on purpose: a write that needs approval cannot proceed
  const service = createChatService({ store, agent, emit: (e) => void chat.push(e), setState: () => undefined, newRunId: () => 'run1', log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } });
  await service.send({ text: 'создай файл note.txt', private: true });
  await service.whenIdle();
  return (chat.find((e) => e.type === 'done') as Extract<ChatEvent, { type: 'done' }>).message;
}

describe('end to end: the note is made by our code from the real stream', () => {
  it('the model claims it created a file but called nothing: "none were called"', async () => {
    const m = await ask([answer('Готово! Файл note.txt создан в папке sandbox.')]);
    expect(m.text).toContain('Файл note.txt создан');
    expect(m.tools).toEqual([]);
  });

  it('a real read of an existing file is "ok"', async () => {
    writeFileSync(join(p.sandbox, 'real.txt'), 'content');
    const m = await ask([call('read_file', 'r1', { path: 'real.txt' }), answer('Прочитал.')]);
    expect(m.tools).toMatchObject([{ tool: 'read_file', status: 'ok' }]);
  });

  it('a read of a missing file is "error", although the model may say it succeeded', async () => {
    const m = await ask([call('read_file', 'r1', { path: 'missing.txt' }), answer('Файл прочитан успешно.')]);
    expect(m.tools).toMatchObject([{ tool: 'read_file', status: 'error' }]);
  });

  it('a write that was asked for but could not be approved is "not_run", and the file does not exist', async () => {
    const m = await ask([call('write_file', 'w1', { path: 'note.txt', content: 'x' }), answer('Файл создан.')]);
    expect(m.tools).toMatchObject([{ tool: 'write_file', status: 'not_run' }]);
    const { existsSync } = await import('node:fs');
    expect(existsSync(join(p.sandbox, 'note.txt'))).toBe(false);
  });
});
