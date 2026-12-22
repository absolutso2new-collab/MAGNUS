import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentClient } from '../src/app/main/agent-client.js';
import { createChatService } from '../src/app/main/chat-service.js';
import { openHistoryStore, type HistoryStore } from '../src/app/main/history-store.js';
import type { AgentEvent, AgentRunRequest } from '../src/app/shared/agent-protocol.js';
import type { ChatEvent, ChatMessage } from '../src/app/shared/chat.js';
import type { ModelSet } from '../src/app/shared/model-set.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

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
    // libsql keeps the file handle until garbage collection on Windows
  }
});

function setup(opts: { set?: () => ModelSet; order?: () => string[] | undefined; usable?: () => string[]; access?: () => never }) {
  const runs: { req: AgentRunRequest; onEvent: (e: AgentEvent) => void; finish: () => void }[] = [];
  const events: ChatEvent[] = [];
  const agent: AgentClient = {
    run: vi.fn((req, onEvent) => new Promise<void>((resolve) => runs.push({ req, onEvent, finish: resolve }))),
    abort: vi.fn(),
    decideApproval: vi.fn(),
  };
  let n = 0;
  const reset = vi.fn(async () => undefined);
  const service = createChatService({
    store,
    agent,
    emit: (e: ChatEvent) => void events.push(e),
    setState: () => undefined,
    newRunId: () => `run${++n}`,
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    ...(opts.set ? { modelSet: async () => opts.set!() } : {}),
    ...(opts.order ? { providerOrder: opts.order } : {}),
    ...(opts.usable ? { cloudIds: opts.usable } : {}),
    ...(opts.access ? { access: opts.access } : {}),
    onNewDialog: reset,
    dialog: { read: async () => 0, write: async () => undefined },
  } as never);
  return { service, runs, events, reset };
}

describe('the choice of models reaches the request', () => {
  it('the chosen ones, in the order of the Settings; no local model when the choice leaves it out', async () => {
    const { service, runs } = setup({ set: () => ({ kind: 'groq+gemini' }), order: () => ['gemini', 'deepseek', 'groq'], usable: () => ['gemini', 'groq', 'deepseek'] });
    await service.send({ text: 'привет', private: false });
    expect(runs[0]!.req.providerOrder).toEqual(['gemini', 'groq']);
    expect(runs[0]!.req.allowLocal).toBe(false);
  });

  it('"Авто" changes nothing', async () => {
    const { service, runs } = setup({ set: () => ({ kind: 'auto' }), order: () => ['groq'], usable: () => ['groq'] });
    await service.send({ text: 'привет', private: false });
    expect(runs[0]!.req.providerOrder).toEqual(['groq']);
    expect(runs[0]!.req.allowLocal).toBeUndefined();
  });

  it('"Только локальная": no cloud model and the local one answers', async () => {
    const { service, runs } = setup({ set: () => ({ kind: 'local' }), order: () => ['groq'], usable: () => ['groq'] });
    await service.send({ text: 'привет', private: false });
    expect(runs[0]!.req.providerOrder).toEqual([]);
    expect(runs[0]!.req.allowLocal).toBeUndefined();
  });

  it('"Приватно" wins: no cloud model and the local one, whatever the choice says', async () => {
    const { service, runs } = setup({ set: () => ({ kind: 'groq' }), order: () => ['groq'], usable: () => ['groq'] });
    await service.send({ text: 'тайна', private: true });
    expect(runs[0]!.req.providerOrder).toEqual([]);
    expect(runs[0]!.req.allowLocal).toBeUndefined();
  });

  it('a choice with no usable model ends with a plain message and nothing is sent to the agent', async () => {
    const { service, runs, events } = setup({ set: () => ({ kind: 'groq' }), order: () => ['gemini'], usable: () => ['gemini'] });
    await service.send({ text: 'привет', private: false });
    await service.whenIdle();
    expect(runs).toHaveLength(0);
    const done = events.find((e) => e.type === 'done') as { message: ChatMessage } | undefined;
    expect(done?.message.status).toBe('error');
    expect(done?.message.text).toMatch(/Выбранные модели сейчас недоступны/);
  });

  it('the choice is read at every sending', async () => {
    let set: ModelSet = { kind: 'groq' };
    const { service, runs } = setup({ set: () => set, order: () => ['groq', 'gemini'], usable: () => ['groq', 'gemini'] });
    await service.send({ text: 'раз', private: false });
    runs[0]!.onEvent({ type: 'finish' });
    runs[0]!.finish();
    await service.whenIdle();
    set = { kind: 'gemini' };
    await service.send({ text: 'два', private: false });
    expect(runs[0]!.req.providerOrder).toEqual(['groq']);
    expect(runs[1]!.req.providerOrder).toEqual(['gemini']);
  });

  it('"Новый диалог" resets the choice of the dialog', async () => {
    const { service, reset } = setup({});
    await service.newDialog();
    expect(reset).toHaveBeenCalledTimes(1);
  });
});

describe('the access sent with a request carries level 3 options', () => {
  it('no limit and the tick for system folders reach the agent', async () => {
    const access = () => ({ level: 3, folders: [], unlimited: true, systemWrite: true }) as never;
    const { service, runs } = setup({ access });
    await service.send({ text: 'покажи диск D', private: true });
    expect(runs[0]!.req.access).toEqual({ level: 3, folders: [], unlimited: true, systemWrite: true });
  });

  it('a timed level 3 carries its deadline and no extra flags', async () => {
    const access = () => ({ level: 3, folders: [], until: 123456 }) as never;
    const { service, runs } = setup({ access });
    await service.send({ text: 'x', private: true });
    expect(runs[0]!.req.access).toEqual({ level: 3, folders: [], until: 123456 });
  });
});
