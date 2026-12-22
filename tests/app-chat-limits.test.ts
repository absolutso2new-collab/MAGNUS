import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentClient } from '../src/app/main/agent-client.js';
import { createChatService } from '../src/app/main/chat-service.js';
import { openHistoryStore, type HistoryStore } from '../src/app/main/history-store.js';
import type { AgentEvent, AgentRunRequest } from '../src/app/shared/agent-protocol.js';
import type { ChatEvent } from '../src/app/shared/chat.js';
import { DEFAULT_LIMITS } from '../src/security/limits.js';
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

function setup(limits?: () => typeof DEFAULT_LIMITS, providerOrder?: () => string[] | undefined) {
  const runs: { req: AgentRunRequest; onEvent: (e: AgentEvent) => void; finish: () => void }[] = [];
  const events: ChatEvent[] = [];
  const agent: AgentClient = {
    run: vi.fn((req, onEvent) => new Promise<void>((resolve) => runs.push({ req, onEvent, finish: resolve }))),
    abort: vi.fn(),
    decideApproval: vi.fn(),
  };
  let n = 0;
  const service = createChatService({
    store,
    agent,
    emit: (e) => void events.push(e),
    setState: () => undefined,
    newRunId: () => `run${++n}`,
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    ...(limits ? { limits } : {}),
    ...(providerOrder ? { providerOrder } : {}),
  });
  return { service, runs, events };
}

describe('chat service and limits', () => {
  it('each run carries the limits that are current at the moment of sending (so a change applies from the next run)', async () => {
    let cur = { ...DEFAULT_LIMITS, steps: 8 };
    const { service, runs } = setup(() => cur);
    await service.send({ text: 'раз', private: false });
    expect(runs[0]!.req.limits).toEqual(cur);
    runs[0]!.onEvent({ type: 'finish' });
    runs[0]!.finish();
    await service.whenIdle();
    cur = { ...DEFAULT_LIMITS, steps: 3 };
    await service.send({ text: 'два', private: false });
    expect(runs[1]!.req.limits?.steps).toBe(3);
    expect(runs[0]!.req.limits?.steps).toBe(8); // the first run keeps what it started with
  });

  it('without a limits source nothing is attached', async () => {
    const { service, runs } = setup();
    await service.send({ text: 'раз', private: false });
    expect(runs[0]!.req.limits).toBeUndefined();
  });

  it('each request carries the provider order that is current at the moment of sending; a running request keeps its own', async () => {
    let order: string[] | undefined = ['groq', 'gemini'];
    const { service, runs } = setup(undefined, () => order);
    await service.send({ text: 'раз', private: false });
    expect(runs[0]!.req.providerOrder).toEqual(['groq', 'gemini']);
    order = ['gemini']; // changed while the first request still runs
    expect(runs[0]!.req.providerOrder).toEqual(['groq', 'gemini']);
    runs[0]!.onEvent({ type: 'finish' });
    runs[0]!.finish();
    await service.whenIdle();
    await service.send({ text: 'два', private: false });
    expect(runs[1]!.req.providerOrder).toEqual(['gemini']);
  });

  it('no saved order: nothing is attached, and an empty order (all cloud off) is attached as empty', async () => {
    let order: string[] | undefined;
    const { service, runs } = setup(undefined, () => order);
    await service.send({ text: 'раз', private: false });
    expect('providerOrder' in runs[0]!.req).toBe(false);
    runs[0]!.onEvent({ type: 'finish' });
    runs[0]!.finish();
    await service.whenIdle();
    order = [];
    await service.send({ text: 'два', private: false });
    expect(runs[1]!.req.providerOrder).toEqual([]);
  });

  it('the usage of the running task goes to the window, tagged with the run', async () => {
    const { service, runs, events } = setup(() => DEFAULT_LIMITS);
    await service.send({ text: 'раз', private: false });
    runs[0]!.onEvent({ type: 'usage', steps: 2, tokens: 345, elapsedMs: 1200 });
    expect(events).toContainEqual({ type: 'usage', runId: 'run1', steps: 2, tokens: 345, elapsedMs: 1200 });
  });

  it('usage that arrives after the run ended is ignored', async () => {
    const { service, runs, events } = setup(() => DEFAULT_LIMITS);
    await service.send({ text: 'раз', private: false });
    runs[0]!.onEvent({ type: 'finish' });
    runs[0]!.finish();
    await service.whenIdle();
    runs[0]!.onEvent({ type: 'usage', steps: 9, tokens: 9, elapsedMs: 9 });
    expect(events.filter((e) => e.type === 'usage')).toHaveLength(0);
  });
});
