import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { AgentClient } from '../src/app/main/agent-client.js';
import { createChatService } from '../src/app/main/chat-service.js';
import { openHistoryStore, type HistoryStore } from '../src/app/main/history-store.js';
import { UserFacingError } from '../src/app/main/ipc-guard.js';
import type { AgentEvent, AgentRunRequest } from '../src/app/shared/agent-protocol.js';
import type { AppState, ChatEvent } from '../src/app/shared/chat.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

/** An agent the test drives by hand. */
function fakeAgent() {
  const runs: { req: AgentRunRequest; onEvent: (e: AgentEvent) => void; finish: () => void; fail: (e: unknown) => void }[] = [];
  const client: AgentClient & { abort: Mock<(runId: string) => void> } = {
    run: vi.fn((req: AgentRunRequest, onEvent: (e: AgentEvent) => void) => new Promise<void>((resolve, reject) => runs.push({ req, onEvent, finish: resolve, fail: reject }))),
    abort: vi.fn<(runId: string) => void>(),
    decideApproval: vi.fn(),
  };
  const last = () => runs.at(-1)!;
  /** emits events of the last run and finishes it */
  const answer = (events: AgentEvent[]) => {
    for (const e of events) last().onEvent(e);
    last().finish();
  };
  return { client, runs, last, answer };
}
const text = (t: string): AgentEvent => ({ type: 'text', text: t });
const FIN: AgentEvent = { type: 'finish' };

let p: TmpProject;
let store: HistoryStore;
let n = 0;

async function setup() {
  const agent = fakeAgent();
  const events: ChatEvent[] = [];
  const states: AppState[] = [];
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const service = createChatService({
    store,
    agent: agent.client,
    emit: (e) => void events.push(e),
    setState: (s) => void states.push(s),
    newRunId: () => `run${++n}`,
    log,
  });
  return { agent, events, states, service, log };
}

beforeEach(async () => {
  p = makeTmpProject();
  store = await openHistoryStore({ url: `file:${join(p.root, 'state.db').replace(/\\/g, '/')}`, secrets: () => [] });
});
afterEach(async () => {
  await store.close();
  try {
    p.cleanup();
  } catch {
    // libsql keeps the file handle until garbage collection on Windows
  }
});

describe('chat service: an empty answer', () => {
  const EMPTY = 'Модель вернула пустой ответ (возможно, сработал её фильтр)';
  it('an answer without any text is shown as the notice, stored as an error and logged', async () => {
    const { agent, events, service, log } = await setup();
    await service.send({ text: 'привет', private: false });
    agent.answer([FIN]);
    await service.whenIdle();
    const done = events.find((e) => e.type === 'done') as Extract<ChatEvent, { type: 'done' }>;
    expect(done.message).toMatchObject({ role: 'assistant', text: EMPTY, status: 'error' });
    expect(log.warn).toHaveBeenCalledWith(expect.stringMatching(/empty/i), expect.objectContaining({ runId: done.runId }));
  });
  it('whitespace only counts as empty', async () => {
    const { agent, events, service } = await setup();
    await service.send({ text: 'привет', private: false });
    agent.answer([text('  \n '), FIN]);
    await service.whenIdle();
    expect((events.find((e) => e.type === 'done') as Extract<ChatEvent, { type: 'done' }>).message).toMatchObject({ text: EMPTY, status: 'error' });
  });
  it('the notice never reaches a model as an earlier answer', async () => {
    const { agent, service } = await setup();
    await service.send({ text: 'первый', private: false });
    agent.answer([FIN]);
    await service.whenIdle();
    await service.send({ text: 'второй', private: false });
    expect(JSON.stringify(agent.last().req.messages)).not.toContain('пустой ответ');
  });
  it('a normal answer and a stopped run are not touched', async () => {
    const { agent, events, service, log } = await setup();
    await service.send({ text: 'привет', private: false });
    agent.answer([text('Ок'), FIN]);
    await service.whenIdle();
    expect((events.find((e) => e.type === 'done') as Extract<ChatEvent, { type: 'done' }>).message).toMatchObject({ text: 'Ок', status: 'ok' });
    expect(log.warn).not.toHaveBeenCalled();
    events.length = 0;
    await service.send({ text: 'ещё', private: false });
    agent.last().onEvent({ type: 'aborted' });
    agent.last().finish();
    await service.whenIdle();
    expect((events.find((e) => e.type === 'done') as Extract<ChatEvent, { type: 'done' }>).message.text).not.toBe(EMPTY);
  });
});

describe('chat service: a normal exchange', () => {
  it('stores the user message, streams the answer, stores the answer with the model badge', async () => {
    const { agent, events, states, service } = await setup();
    const { runId } = await service.send({ text: 'привет', private: false });
    expect(states.at(-1)).toMatchObject({ phase: 'thinking', private: false, runId });
    expect(events[0]).toMatchObject({ type: 'user-message', message: { role: 'user', text: 'привет', private: false } });

    agent.last().onEvent({ type: 'model_call', call: { provider: 'gemini', model: 'g1', status: 400, ms: 100, fallbackReason: 'location' } });
    agent.last().onEvent({ type: 'model_call', call: { provider: 'groq', model: 'q1', status: 200, ms: 300 } });
    agent.answer([text('Здрав'), text('ствуй'), FIN]);
    await service.whenIdle();

    expect(events.filter((e) => e.type === 'delta').map((e) => (e as { text: string }).text)).toEqual(['Здрав', 'ствуй']);
    const done = events.find((e) => e.type === 'done') as Extract<ChatEvent, { type: 'done' }>;
    expect(done.message).toMatchObject({
      role: 'assistant',
      text: 'Здравствуй',
      status: 'ok',
      private: false,
      provider: 'groq',
      model: 'q1',
      fallbacks: [{ provider: 'gemini', reason: 'location' }],
    });
    expect(states.at(-1)).toMatchObject({ phase: 'idle' });
    expect((await service.history({ limit: 10 })).map((m) => m.role)).toEqual(['user', 'assistant', 'system']); // the last one is the notice about the switch (P6)
  });

  it('a failed call by status alone (no reason) is also shown as a skipped model', async () => {
    const { agent, service } = await setup();
    await service.send({ text: 'x', private: false });
    agent.last().onEvent({ type: 'model_call', call: { provider: 'gemini', model: 'g', status: 429, ms: 5 } });
    agent.last().onEvent({ type: 'model_call', call: { provider: 'ollama', model: 'o', status: 200, ms: 5 } });
    agent.answer([text('ok'), FIN]);
    await service.whenIdle();
    const [, answer] = await service.history({ limit: 3 });
    expect(answer).toMatchObject({ provider: 'ollama', fallbacks: [{ provider: 'gemini', reason: 'http_429' }] });
  });

  it('relays tool activity to the UI', async () => {
    const { agent, events, service } = await setup();
    await service.send({ text: 'прочитай', private: false });
    agent.answer([{ type: 'tool', tool: 'read_file', state: 'call' }, FIN]);
    await service.whenIdle();
    expect(events).toContainEqual({ type: 'tool', runId: expect.any(String), tool: 'read_file', state: 'call' });
  });
});

describe('chat service: private mode', () => {
  it('the request is marked private, and both messages are stored as private', async () => {
    const { agent, states, service } = await setup();
    await service.send({ text: 'тайна', private: true });
    expect(agent.last().req.private).toBe(true);
    expect(states.at(-1)).toMatchObject({ phase: 'thinking', private: true });
    agent.answer([text('ответ'), FIN]);
    await service.whenIdle();
    expect((await service.history({ limit: 5 })).map((m) => m.private)).toEqual([true, true]);
  });

  it('AFTER a private message, a normal request contains none of its text (question or answer)', async () => {
    const { agent, service } = await setup();
    await service.send({ text: 'мой пароль от банка 777', private: true });
    agent.answer([text('СЕКРЕТНЫЙ ОТВЕТ 4242'), FIN]);
    await service.whenIdle();

    await service.send({ text: 'какая погода?', private: false });
    const req = agent.last().req;
    expect(req.private).toBe(false);
    const dump = JSON.stringify(req.messages);
    expect(dump).not.toContain('777');
    expect(dump).not.toContain('СЕКРЕТНЫЙ');
    expect(req.messages.at(-1)).toEqual({ role: 'user', content: 'какая погода?' });
  });

  it('the cloud context stays filtered even if the answer then comes from Ollama (fallback)', async () => {
    const { agent, service } = await setup();
    await service.send({ text: 'тайна 555', private: true });
    agent.answer([text('ответ-тайна'), FIN]);
    await service.whenIdle();
    await service.send({ text: 'обычный', private: false });
    const messagesSent = JSON.stringify(agent.last().req.messages);
    agent.last().onEvent({ type: 'model_call', call: { provider: 'ollama', model: 'o', status: 200, ms: 1 } });
    agent.answer([text('ок'), FIN]);
    await service.whenIdle();
    expect(messagesSent).not.toContain('555');
    expect(messagesSent).not.toContain('ответ-тайна');
  });

  it('a private request does see the earlier history', async () => {
    const { agent, service } = await setup();
    await service.send({ text: 'открытый вопрос', private: false });
    agent.answer([text('открытый ответ'), FIN]);
    await service.whenIdle();
    await service.send({ text: 'приватно', private: true });
    expect(JSON.stringify(agent.last().req.messages)).toContain('открытый вопрос');
  });
});

describe('chat service: stop, busy, errors', () => {
  it('a second message while the agent works is refused with a clear message', async () => {
    const { agent, service } = await setup();
    await service.send({ text: 'раз', private: false });
    await expect(service.send({ text: 'два', private: false })).rejects.toThrow(UserFacingError);
    expect(agent.runs).toHaveLength(1);
  });

  it('stop aborts the run, saves the partial answer as "stopped", ignores late events and frees the service', async () => {
    const { agent, events, states, service } = await setup();
    const { runId } = await service.send({ text: 'долго', private: false });
    agent.last().onEvent(text('частичный '));
    await service.stop();
    expect(agent.client.abort).toHaveBeenCalledWith(runId);
    expect(states.at(-1)).toMatchObject({ phase: 'idle' });
    const done = events.filter((e) => e.type === 'done');
    expect(done).toHaveLength(1);
    expect((done[0] as Extract<ChatEvent, { type: 'done' }>).message).toMatchObject({ status: 'stopped', text: 'частичный ' });

    agent.last().onEvent(text('поздно')); // a late event of the stopped run
    agent.last().finish();
    await service.whenIdle();
    expect(events.filter((e) => e.type === 'done')).toHaveLength(1);
    expect(JSON.stringify(await service.history({ limit: 10 }))).not.toContain('поздно');

    await service.send({ text: 'снова', private: false }); // allowed again
    expect(agent.runs).toHaveLength(2);
  });

  it('stop while idle does nothing', async () => {
    const { agent, service } = await setup();
    await service.stop();
    expect(agent.client.abort).not.toHaveBeenCalled();
  });

  it('an agent error is stored as an error message and the service becomes idle', async () => {
    const { agent, events, states, service } = await setup();
    await service.send({ text: 'x', private: false });
    agent.answer([{ type: 'error', message: 'No provider available' }]);
    await service.whenIdle();
    const done = events.find((e) => e.type === 'done') as Extract<ChatEvent, { type: 'done' }>;
    expect(done.message).toMatchObject({ status: 'error', text: expect.stringContaining('No provider') });
    expect(states.at(-1)).toMatchObject({ phase: 'idle' });
  });

  it('if the agent process dies (run() rejects) the user gets an error, not a hang', async () => {
    const { agent, events, service } = await setup();
    await service.send({ text: 'x', private: false });
    agent.last().fail(new Error('agent process exited with code 1'));
    await service.whenIdle();
    const done = events.find((e) => e.type === 'done') as Extract<ChatEvent, { type: 'done' }>;
    expect(done.message.status).toBe('error');
  });

  it('a run that ends without finish still ends (no stuck "thinking")', async () => {
    const { agent, states, service } = await setup();
    await service.send({ text: 'x', private: false });
    agent.last().finish();
    await service.whenIdle();
    expect(states.at(-1)).toMatchObject({ phase: 'idle' });
  });
});
