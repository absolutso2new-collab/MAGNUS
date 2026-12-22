import { readFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAgentClient, type AgentClient, type AgentProcessLike } from '../src/app/main/agent-client.js';
import { createChatService } from '../src/app/main/chat-service.js';
import { openHistoryStore, type HistoryStore } from '../src/app/main/history-store.js';
import { createRunner } from '../src/app/agent/runner.js';
import type { AgentEvent, AgentRunRequest, ToAgent } from '../src/app/shared/agent-protocol.js';

// Audit 2, N4: a mark must not be lost when the event comes after the run ended (Stop, kill, an error).

describe('runner: marks are reported even after the run ended', () => {
  const emptyStream = () => ({ fullStream: new ReadableStream({ start: (c) => c.close() }) });
  const build = () => {
    const agent = { stream: async () => emptyStream(), approveToolCall: async () => emptyStream(), declineToolCall: async () => emptyStream(), listSuspendedRuns: async () => ({ runs: [] }) };
    return createRunner({ agent: agent as never, redactText: (t) => t });
  };
  it('tainted_file and outside_read after "finish" still go to main', async () => {
    const runner = build();
    const got: AgentEvent[] = [];
    await runner.run({ runId: 'r1', messages: [{ role: 'user', content: 'x' }], private: false }, (_id, e) => void got.push(e));
    expect(got.map((e) => e.type)).toEqual(['finish']);
    runner.noteTaintedFile('C:\\x\\a.txt');
    runner.noteOutsideRead();
    expect(got.slice(1)).toEqual([{ type: 'tainted_file', path: 'C:\\x\\a.txt' }, { type: 'outside_read' }]);
  });
});

describe('agent client: marks of a run that is no longer active', () => {
  class Fake extends EventEmitter implements AgentProcessLike {
    sent: ToAgent[] = [];
    stdout = new EventEmitter();
    stderr = new EventEmitter();
    postMessage = vi.fn((m: ToAgent) => void this.sent.push(m));
    kill = vi.fn(() => true);
  }
  it('reaches onLateEvent; other late events are ignored', async () => {
    const p = new Fake();
    const late: Array<[string, AgentEvent]> = [];
    const client = createAgentClient({
      spawn: () => p,
      buildInit: () => ({ type: 'init', projectRoot: 'C:\\M', env: {}, secrets: {}, permissions: { readFiles: true, writeFiles: true } }),
      log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      secrets: () => [],
      onLateEvent: (id: string, e: AgentEvent) => void late.push([id, e]),
    } as never);
    const done = client.run({ runId: 'r1', messages: [{ role: 'user', content: 'x' }], private: false }, () => undefined);
    await new Promise((r) => setImmediate(r));
    p.emit('message', { type: 'ready' });
    await new Promise((r) => setImmediate(r));
    p.emit('message', { type: 'event', runId: 'r1', event: { type: 'aborted' } });
    await done;
    p.emit('message', { type: 'event', runId: 'r1', event: { type: 'tainted_file', path: 'C:\\x\\a.txt' } });
    p.emit('message', { type: 'event', runId: 'r1', event: { type: 'outside_read' } });
    p.emit('message', { type: 'event', runId: 'r1', event: { type: 'text', text: 'late' } });
    expect(late).toEqual([
      ['r1', { type: 'tainted_file', path: 'C:\\x\\a.txt' }],
      ['r1', { type: 'outside_read' }],
    ]);
  });
});

describe('chat service', () => {
  let store: HistoryStore;
  beforeEach(async () => void (store = await openHistoryStore({ url: ':memory:', secrets: () => [] })));
  afterEach(async () => store.close());

  function setup(approvalPath?: string) {
    const runs: { req: AgentRunRequest; onEvent: (e: AgentEvent) => void; finish: () => void }[] = [];
    const agent: AgentClient = { run: vi.fn((req, onEvent) => new Promise<void>((resolve) => runs.push({ req, onEvent, finish: resolve }))), abort: vi.fn(), decideApproval: vi.fn() };
    const added: string[] = [];
    const taint = { list: () => [], add: async (p: string) => void added.push(p) };
    const approvals = {
      request: vi.fn(async () => ({ preview: { path: approvalPath } })),
      closeForRun: vi.fn(async () => undefined),
      argsChanged: vi.fn(async () => undefined),
      onResolved: vi.fn(),
    };
    let n = 0;
    const service = createChatService({ store, agent, emit: () => undefined, setState: () => undefined, newRunId: () => `run${++n}`, log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }, taint, approvals: approvals as never, stopGraceMs: 10 });
    return { service, runs, added };
  }
  const tick = () => new Promise((r) => setTimeout(r, 20));

  it('a private run: the file named in the write request is marked at once, before any decision and even if Stop follows', async () => {
    const { service, runs, added } = setup('C:\\Docs\\notes.txt');
    await service.send({ text: 'запиши', private: true });
    runs[0]!.onEvent({ type: 'approval_request', toolCallId: 'c1', tool: 'write_file', args: { path: 'C:\\Docs\\notes.txt', content: 'x' } });
    await tick();
    expect(added).toEqual(['C:\\Docs\\notes.txt']);
    const stopping = service.stop();
    runs[0]!.onEvent({ type: 'aborted' });
    runs[0]!.finish();
    await stopping;
    expect(added).toEqual(['C:\\Docs\\notes.txt']);
  });

  it('a run that is not private marks nothing at the request', async () => {
    const { service, runs, added } = setup('C:\\Docs\\notes.txt');
    await service.send({ text: 'запиши', private: false });
    runs[0]!.onEvent({ type: 'approval_request', toolCallId: 'c1', tool: 'write_file', args: { path: 'x', content: 'x' } });
    await tick();
    expect(added).toEqual([]);
  });

  it('only a write is marked: a request for another tool leaves the list alone', async () => {
    const { service, runs, added } = setup('C:\Docs\notes.txt');
    await service.send({ text: 'q', private: true });
    runs[0]!.onEvent({ type: 'approval_request', toolCallId: 'c1', tool: 'read_file', args: { path: 'x' } });
    await tick();
    expect(added).toEqual([]);
  });

  it('a run that read outside the sandbox marks the file of a later write request', async () => {
    const { service, runs, added } = setup('C:\\Docs\\notes.txt');
    await service.send({ text: 'прочитай и запиши', private: false });
    runs[0]!.onEvent({ type: 'outside_read' });
    runs[0]!.onEvent({ type: 'approval_request', toolCallId: 'c1', tool: 'write_file', args: { path: 'x', content: 'x' } });
    await tick();
    expect(added).toEqual(['C:\\Docs\\notes.txt']);
  });

  it('tainted_file arriving after Stop still reaches the taint list', async () => {
    const { service, runs, added } = setup();
    await service.send({ text: 'x', private: true });
    const stopping = service.stop();
    runs[0]!.onEvent({ type: 'aborted' });
    await stopping;
    runs[0]!.onEvent({ type: 'tainted_file', path: 'C:\\Docs\\late.txt' });
    await tick();
    expect(added).toEqual(['C:\\Docs\\late.txt']);
  });

  it('outside_read arriving after Stop makes the question and the stored answer private', async () => {
    const { service, runs } = setup();
    await service.send({ text: 'открой C:\\a\\тайна.txt', private: false });
    runs[0]!.onEvent({ type: 'text', text: 'частичный ответ' });
    await service.stop();
    runs[0]!.onEvent({ type: 'outside_read' });
    await tick();
    const real = (await store.list({ limit: 50 })).filter((m) => m.role !== 'system');
    expect(real.map((m) => [m.role, m.status, m.private])).toEqual([['user', 'ok', true], ['assistant', 'stopped', true]]);
    expect(real.every((m) => m.private)).toBe(true);
  });

  it('lateEvent (the run is no longer the active one) is handled the same way', async () => {
    const { service, runs, added } = setup();
    await service.send({ text: 'q', private: false });
    runs[0]!.onEvent({ type: 'finish' });
    runs[0]!.finish();
    await service.whenIdle();
    (service as any).lateEvent('run1', { type: 'tainted_file', path: 'C:\\Docs\\z.txt' });
    (service as any).lateEvent('run1', { type: 'outside_read' });
    await tick();
    expect(added).toEqual(['C:\\Docs\\z.txt']);
    const real = (await store.list({ limit: 50 })).filter((m) => m.role !== 'system');
    expect(real.every((m) => m.private)).toBe(true);
  });
});

describe('wiring', () => {
  it('main hands the late marks of the agent client to the chat service', () => {
    expect(readFileSync('src/app/main/index.ts', 'utf8')).toMatch(/onLateEvent:\s*\(runId, event\)\s*=>\s*chat\?\.lateEvent\(runId, event\)/);
  });
});
