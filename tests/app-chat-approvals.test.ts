import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { AgentClient } from '../src/app/main/agent-client.js';
import { createChatService } from '../src/app/main/chat-service.js';
import { buildContext } from '../src/app/main/context.js';
import { openHistoryStore, type HistoryStore } from '../src/app/main/history-store.js';
import type { AgentEvent, AgentRunRequest } from '../src/app/shared/agent-protocol.js';
import type { AppState, ChatEvent } from '../src/app/shared/chat.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

let p: TmpProject;
let store: HistoryStore;
let n = 0;

function fakeAgent() {
  const runs: { req: AgentRunRequest; onEvent: (e: AgentEvent) => void; finish: () => void; fail: (e: unknown) => void }[] = [];
  const client: AgentClient & { abort: Mock<(runId: string) => void> } = {
    run: vi.fn((req: AgentRunRequest, onEvent: (e: AgentEvent) => void) => new Promise<void>((resolve, reject) => runs.push({ req, onEvent, finish: resolve, fail: reject }))),
    abort: vi.fn<(runId: string) => void>(),
    decideApproval: vi.fn(),
  };
  return { client, last: () => runs.at(-1)! };
}

function fakeApprovals() {
  let resolved: (e: { runId: string; remainingForRun: number }) => void = () => undefined;
  return {
    request: vi.fn(async (r: any) => ({ id: 'ap1', runId: r.runId }) as never),
    closeForRun: vi.fn(async () => undefined),
    argsChanged: vi.fn(async () => undefined),
    onResolved: (l: typeof resolved) => void (resolved = l),
    resolve: (runId: string, remainingForRun: number) => resolved({ runId, remainingForRun }),
  };
}

async function setup(withApprovals = true) {
  const agent = fakeAgent();
  const approvals = fakeApprovals();
  const events: ChatEvent[] = [];
  const states: AppState[] = [];
  const service = createChatService({
    store,
    agent: agent.client,
    emit: (e) => void events.push(e),
    setState: (s) => void states.push(s),
    newRunId: () => `run${++n}`,
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    ...(withApprovals ? { approvals } : {}),
  });
  return { agent, approvals, events, states, service };
}
const FIN: AgentEvent = { type: 'finish' };
const REQUEST: AgentEvent = { type: 'approval_request', toolCallId: 'c1', tool: 'write_file', args: { path: 'a.txt', content: 'x' } };
const flush = () => new Promise((r) => setTimeout(r, 5));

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

describe('chat service: approvals', () => {
  it('an approval_request is handed to the approval service with the run, the private flag and the real arguments; the state is "awaiting_approval"', async () => {
    const { agent, approvals, states, service } = await setup();
    const { runId } = await service.send({ text: 'запиши', private: true });
    agent.last().onEvent(REQUEST);
    await flush();
    expect(approvals.request).toHaveBeenCalledWith({ runId, private: true, toolCallId: 'c1', tool: 'write_file', args: { path: 'a.txt', content: 'x' } });
    expect(states.at(-1)).toMatchObject({ phase: 'awaiting_approval', private: true, runId });
  });

  it('when the last waiting request of the run is answered, the state goes back to "thinking"', async () => {
    const { agent, approvals, states, service } = await setup();
    const { runId } = await service.send({ text: 'запиши', private: false });
    agent.last().onEvent(REQUEST);
    await flush();
    approvals.resolve(runId, 0);
    expect(states.at(-1)).toMatchObject({ phase: 'thinking', runId });
  });

  it('while other requests of the run still wait, the state stays "awaiting_approval"', async () => {
    const { agent, approvals, states, service } = await setup();
    const { runId } = await service.send({ text: 'x', private: false });
    agent.last().onEvent(REQUEST);
    await flush();
    approvals.resolve(runId, 1);
    expect(states.at(-1)).toMatchObject({ phase: 'awaiting_approval' });
  });

  it('sending is still refused while a request waits', async () => {
    const { agent, service } = await setup();
    await service.send({ text: 'x', private: false });
    agent.last().onEvent(REQUEST);
    await flush();
    await expect(service.send({ text: 'y', private: false })).rejects.toThrow();
  });

  it('Stop while waiting: the run is aborted FIRST, then the waiting requests are closed as stopped', async () => {
    const { agent, approvals, states, service } = await setup();
    const { runId } = await service.send({ text: 'x', private: false });
    agent.last().onEvent(REQUEST);
    await flush();
    const order: string[] = [];
    agent.client.abort.mockImplementation(() => void order.push('abort'));
    approvals.closeForRun.mockImplementation(async () => void order.push('close'));
    await service.stop();
    expect(order).toEqual(['abort', 'close']);
    expect(approvals.closeForRun).toHaveBeenCalledWith(runId, 'stopped');
    expect(states.at(-1)).toMatchObject({ phase: 'idle' });
  });

  it('when the run ends (finish, error or the agent process died) any request still open is closed', async () => {
    for (const how of ['finish', 'error', 'died'] as const) {
      const { agent, approvals, service } = await setup();
      const { runId } = await service.send({ text: 'x', private: false });
      agent.last().onEvent(REQUEST);
      await flush();
      if (how === 'finish') agent.last().onEvent(FIN);
      if (how === 'error') agent.last().onEvent({ type: 'error', message: 'boom' });
      if (how === 'died') agent.last().fail(new Error('agent process stopped'));
      agent.last().finish();
      await service.whenIdle();
      expect(approvals.closeForRun, how).toHaveBeenCalledWith(runId, 'agent_ended');
    }
  });

  it('if the request cannot be created, the run is aborted (fail closed) and the user gets an error', async () => {
    const { agent, approvals, events, service } = await setup();
    approvals.request.mockRejectedValue(new Error('database is locked'));
    const { runId } = await service.send({ text: 'x', private: false });
    agent.last().onEvent(REQUEST);
    await flush();
    expect(agent.client.abort).toHaveBeenCalledWith(runId);
    agent.last().finish();
    await service.whenIdle();
    const done = events.find((e) => e.type === 'done') as Extract<ChatEvent, { type: 'done' }>;
    expect(done.message.status).toBe('error');
  });

  it('without an approval service nothing can be approved: the run is aborted', async () => {
    const { agent, service } = await setup(false);
    const { runId } = await service.send({ text: 'x', private: false });
    agent.last().onEvent(REQUEST);
    await flush();
    expect(agent.client.abort).toHaveBeenCalledWith(runId);
  });

  it('an approval_args_changed event reaches the approval service', async () => {
    const { agent, approvals, service } = await setup();
    await service.send({ text: 'x', private: false });
    agent.last().onEvent({ type: 'approval_args_changed', approvalId: 'ap7' });
    await flush();
    expect(approvals.argsChanged).toHaveBeenCalledWith('ap7');
  });
});

describe('notices from the app (role "system")', () => {
  it('a notice is stored, shown to the user, and keeps the private flag of its task', async () => {
    const { events, service } = await setup();
    await service.addNotice('oldRun', 'Приложение было перезапущено. Действие не выполнено.', true);
    const [m] = await service.history({ limit: 5 });
    expect(m).toMatchObject({ role: 'system', text: 'Приложение было перезапущено. Действие не выполнено.', private: true, status: 'ok' });
    expect(events).toContainEqual({ type: 'notice', message: expect.objectContaining({ role: 'system' }) });
  });

  it('a notice is never part of the context sent to a model, private or not', () => {
    const history = [
      { id: 1, ts: 1, role: 'user' as const, text: 'вопрос', private: false, status: 'ok' as const },
      { id: 2, ts: 2, role: 'system' as const, text: 'NOTICE-TEXT', private: false, status: 'ok' as const },
      { id: 3, ts: 3, role: 'system' as const, text: 'PRIVATE-NOTICE', private: true, status: 'ok' as const },
    ];
    for (const priv of [false, true]) {
      const dump = JSON.stringify(buildContext(history, 'now', { private: priv }));
      expect(dump).not.toContain('NOTICE-TEXT');
      expect(dump).not.toContain('PRIVATE-NOTICE');
    }
  });

  it('a notice does not block sending or change the state', async () => {
    const { agent, states, service } = await setup();
    await service.addNotice('r', 'x', false);
    expect(states).toEqual([]);
    await service.send({ text: 'ok', private: false });
    expect(agent.last().req.messages.at(-1)).toEqual({ role: 'user', content: 'ok' });
  });
});
