import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentClient } from '../src/app/main/agent-client.js';
import { createChatService } from '../src/app/main/chat-service.js';
import { openHistoryStore, type HistoryStore } from '../src/app/main/history-store.js';
import type { AgentEvent, AgentRunRequest, ModelCallEvent } from '../src/app/shared/agent-protocol.js';
import type { ChatEvent } from '../src/app/shared/chat.js';
import { reasonText } from '../src/app/shared/reasons.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

// P6: a switch of the provider is never silent. When a model did not answer and another one did, the chat says who, why, and who answered.

let p: TmpProject;
let store: HistoryStore;
beforeEach(async () => {
  p = makeTmpProject();
  store = await openHistoryStore({ url: `file:${join(p.root, 'state.db').split(String.fromCharCode(92)).join('/')}`, secrets: () => [] });
});
afterEach(async () => {
  await store.close();
  try {
    p.cleanup();
  } catch {
    // libsql keeps the file handle until garbage collection on Windows
  }
});

const call = (provider: string, over: Partial<ModelCallEvent> = {}): ModelCallEvent => ({ provider, model: `${provider}-model`, status: 200, ms: 10, ...over });

function run(calls: ModelCallEvent[], opts: { private?: boolean; end?: AgentEvent } = {}) {
  const events: ChatEvent[] = [];
  const client: AgentClient = {
    run: vi.fn(async (_req: AgentRunRequest, onEvent: (e: AgentEvent) => void) => {
      for (const c of calls) onEvent({ type: 'model_call', call: c });
      if (opts.end === undefined || opts.end.type === 'finish') onEvent({ type: 'text', text: 'ответ' });
      onEvent(opts.end ?? { type: 'finish' });
    }),
    abort: vi.fn(),
    decideApproval: vi.fn(),
  };
  const service = createChatService({ store, agent: client, emit: (e) => void events.push(e), setState: () => undefined, newRunId: () => 'r1', log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } });
  return { service, events, go: async () => { await service.send({ text: 'вопрос', private: opts.private ?? false }); await service.whenIdle(); } };
}
const notices = (events: ChatEvent[]) => events.filter((e): e is Extract<ChatEvent, { type: 'notice' }> => e.type === 'notice').map((e) => e.message);

describe('the notice', () => {
  it('says who did not answer and why, and who did; it is a message of the app (role "system") stored after the answer', async () => {
    const f = run([call('groq', { status: 429, fallbackReason: 'rate_limit' }), call('deepseek', { model: 'deepseek-flash' })]);
    await f.go();
    const [n] = notices(f.events);
    expect(n).toBeDefined();
    expect(n!.role).toBe('system');
    expect(n!.text).toContain('groq');
    expect(n!.text).toContain(reasonText('rate_limit'));
    expect(n!.text).toContain('deepseek · deepseek-flash');
    const all = await store.list({ limit: 10 });
    expect(all.map((m) => m.role)).toEqual(['user', 'assistant', 'system']);
    expect(all[2]!.text).toBe(n!.text);
  });

  it('two failures in a row are both named, each with its own reason, in the order they were tried', async () => {
    const f = run([call('gemini', { fallbackReason: 'timeout' }), call('openrouter', { status: 402 }), call('groq')]);
    await f.go();
    const text = notices(f.events)[0]!.text;
    expect(text.indexOf('gemini')).toBeLessThan(text.indexOf('openrouter'));
    expect(text).toContain(reasonText('timeout'));
    expect(text).toContain('402');
    expect(text).toContain('groq · groq-model');
  });

  it('when the local model answers after cloud failures, it says so plainly (a quieter, weaker answer is not a silent swap)', async () => {
    const f = run([call('deepseek', { status: 500, fallbackReason: 'server_error' }), call('ollama', { model: 'qwen' })]);
    await f.go();
    const text = notices(f.events)[0]!.text;
    expect(text).toMatch(/локальная модель/i);
    expect(text).toContain('ollama · qwen');
  });

  it('no failure, no notice (and no empty record in the database)', async () => {
    const f = run([call('groq')]);
    await f.go();
    expect(notices(f.events)).toHaveLength(0);
    expect((await store.list({ limit: 10 })).map((m) => m.role)).toEqual(['user', 'assistant']);
  });

  it('a run where nobody answered names the ones that failed and says nobody answered', async () => {
    const f = run([call('groq', { status: 429, fallbackReason: 'rate_limit' }), call('ollama', { status: 500, fallbackReason: 'network' })], { end: { type: 'error', message: 'все недоступны' } });
    await f.go();
    const text = notices(f.events)[0]!.text;
    expect(text).toContain('groq');
    expect(text).toContain('ollama');
    expect(text).toMatch(/никто не ответил|ни один/i);
  });

  it('carries the private mark of the run, so a private run never leaves a "public" notice behind', async () => {
    const f = run([call('ollama', { status: 500, fallbackReason: 'timeout' }), call('ollama', { model: 'second' })], { private: true });
    await f.go();
    expect(notices(f.events)[0]!.private).toBe(true);
  });

  it('is never sent to a model: the next request does not carry it', async () => {
    const sent: AgentRunRequest[] = [];
    const client: AgentClient = {
      run: vi.fn(async (req: AgentRunRequest, onEvent: (e: AgentEvent) => void) => {
        sent.push(req);
        onEvent({ type: 'model_call', call: call('groq', { fallbackReason: 'timeout' }) });
        onEvent({ type: 'model_call', call: call('ollama') });
        onEvent({ type: 'text', text: 'ответ' });
        onEvent({ type: 'finish' });
      }),
      abort: vi.fn(),
      decideApproval: vi.fn(),
    };
    let n = 0;
    const service = createChatService({ store, agent: client, emit: () => undefined, setState: () => undefined, newRunId: () => `r${++n}`, log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } });
    await service.send({ text: 'первый', private: false });
    await service.whenIdle();
    await service.send({ text: 'второй', private: false });
    await service.whenIdle();
    expect(JSON.stringify(sent[1]!.messages)).not.toContain('не ответил');
    expect(sent[1]!.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
  });

  it('the notice is written without the address, a key or any raw error text: only provider names, reasons from a fixed list and a model name', async () => {
    const f = run([call('openrouter', { status: 401, fallbackReason: 'auth' }), call('groq')]);
    await f.go();
    const text = notices(f.events)[0]!.text;
    expect(text).not.toMatch(/https?:|sk-|Bearer/);
  });
});

describe('the reasons in words', () => {
  it('payment (402) and the http fallback have texts', () => {
    expect(reasonText('payment')).toMatch(/402/);
    expect(reasonText('http_503')).toBe('ответ 503');
    expect(reasonText('rate_limit')).toBe('лимит запросов');
    expect(reasonText('something_new')).toBe('something_new');
  });
});
