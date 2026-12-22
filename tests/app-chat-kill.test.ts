import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentClient } from '../src/app/main/agent-client.js';
import { createChatService } from '../src/app/main/chat-service.js';
import { openHistoryStore, type HistoryStore } from '../src/app/main/history-store.js';
import { UserFacingError } from '../src/app/main/ipc-guard.js';
import type { AgentEvent, AgentRunRequest } from '../src/app/shared/agent-protocol.js';
import type { AppState, ChatEvent } from '../src/app/shared/chat.js';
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

function setup() {
  const runs: { req: AgentRunRequest; onEvent: (e: AgentEvent) => void; finish: () => void }[] = [];
  const events: ChatEvent[] = [];
  const states: AppState[] = [];
  const calls: string[] = [];
  const closeForRun = vi.fn(async () => void calls.push('closeForRun'));
  const agent: AgentClient = {
    run: vi.fn((req, onEvent) => new Promise<void>((resolve) => runs.push({ req, onEvent, finish: resolve }))),
    abort: vi.fn((runId: string) => void calls.push(`abort:${runId}`)),
    decideApproval: vi.fn(),
  };
  let n = 0;
  const service = createChatService({
    store,
    agent,
    emit: (e) => void events.push(e),
    setState: (s) => void states.push(s),
    newRunId: () => `run${++n}`,
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    approvals: { request: vi.fn(async () => undefined), closeForRun, argsChanged: vi.fn(), onResolved: vi.fn() },
  });
  return { service, runs, events, states, agent, calls, closeForRun };
}

describe('chat service: kill', () => {
  it('beginKill cancels the running task at once', async () => {
    const { service, agent } = setup();
    await service.send({ text: 'раз', private: false });
    service.beginKill();
    expect(agent.abort).toHaveBeenCalledWith('run1');
  });

  it('finishKill ends the task as "stopped", keeps the partial answer and releases the window', async () => {
    const { service, runs, events } = setup();
    await service.send({ text: 'раз', private: false });
    runs[0]!.onEvent({ type: 'text', text: 'часть ответа' });
    service.beginKill();
    await service.finishKill();
    const done = events.find((e) => e.type === 'done') as Extract<ChatEvent, { type: 'done' }>;
    expect(done.message).toMatchObject({ status: 'stopped', text: 'часть ответа' });
  });

  it('the requests of the run are NOT closed a second time as "agent ended" (the kill closes them as killed)', async () => {
    const { service, closeForRun } = setup();
    await service.send({ text: 'раз', private: false });
    service.beginKill();
    await service.finishKill();
    expect(closeForRun).not.toHaveBeenCalled();
  });

  it('after the kill the state is "stopped" and stays so (a late event of the dead run does not change it)', async () => {
    const { service, runs, states } = setup();
    await service.send({ text: 'раз', private: false });
    service.beginKill();
    await service.finishKill();
    service.markStopped();
    runs[0]!.onEvent({ type: 'text', text: 'поздно' });
    runs[0]!.onEvent({ type: 'finish' });
    expect(service.state().phase).toBe('stopped');
    expect(states.at(-1)!.phase).toBe('stopped');
  });

  it('while stopped, sending is refused with a clear message and nothing is stored', async () => {
    const { service, runs } = setup();
    service.markStopped();
    await expect(service.send({ text: 'раз', private: false })).rejects.toBeInstanceOf(UserFacingError);
    await expect(service.send({ text: 'раз', private: false })).rejects.toThrow(/Продолжить|остановлен/i);
    expect(runs).toHaveLength(0);
    expect((await store.list({ limit: 10 })).length).toBe(0);
  });

  it('"Stop" while stopped does nothing harmful', async () => {
    const { service } = setup();
    service.markStopped();
    await expect(service.stop()).resolves.toBeUndefined();
    expect(service.state().phase).toBe('stopped');
  });

  it('resume releases the chat: idle state, a new request is accepted and runs', async () => {
    const { service, runs } = setup();
    await service.send({ text: 'раз', private: false });
    service.beginKill();
    await service.finishKill();
    service.markStopped();
    service.resume();
    expect(service.state().phase).toBe('idle');
    await expect(service.send({ text: 'два', private: false })).resolves.toMatchObject({ runId: 'run2' });
    expect(runs).toHaveLength(2);
  });

  it('beginKill / finishKill with no task running do nothing', async () => {
    const { service, agent } = setup();
    service.beginKill();
    await service.finishKill();
    expect(agent.abort).not.toHaveBeenCalled();
  });

  it('beginKill twice aborts once', async () => {
    const { service, agent } = setup();
    await service.send({ text: 'раз', private: false });
    service.beginKill();
    service.beginKill();
    expect(agent.abort).toHaveBeenCalledTimes(1);
  });

  it('markStopped and resume are safe to repeat', () => {
    const { service } = setup();
    service.markStopped();
    service.markStopped();
    expect(service.state().phase).toBe('stopped');
    service.resume();
    service.resume();
    expect(service.state().phase).toBe('idle');
  });

  it('a task that was waiting for an approval when the kill came ends as stopped too', async () => {
    const { service, runs, events } = setup();
    await service.send({ text: 'раз', private: false });
    runs[0]!.onEvent({ type: 'approval_request', toolCallId: 'w1', tool: 'write_file', args: { path: 'a', content: 'b' } });
    expect(service.state().phase).toBe('awaiting_approval');
    service.beginKill();
    await service.finishKill();
    expect((events.find((e) => e.type === 'done') as Extract<ChatEvent, { type: 'done' }>).message.status).toBe('stopped');
  });
});
