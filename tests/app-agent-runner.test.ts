import { describe, expect, it, vi } from 'vitest';
import { createRunner } from '../src/app/agent/runner.js';
import type { AgentEvent } from '../src/app/shared/agent-protocol.js';

/** A stream the test controls chunk by chunk. */
function controlledStream() {
  let controller!: ReadableStreamDefaultController<unknown>;
  let cancelled = false;
  const fullStream = new ReadableStream<unknown>({
    start: (c) => void (controller = c),
    cancel: () => void (cancelled = true),
  });
  return { fullStream, push: (c: unknown) => controller.enqueue(c), close: () => controller.close(), fail: (e: unknown) => controller.error(e), wasCancelled: () => cancelled };
}

function setup(opts: { secrets?: string[] } = {}) {
  const s = controlledStream();
  const calls: { messages: unknown; options: any }[] = [];
  const agent = {
    stream: vi.fn(async (messages: unknown, options: any) => {
      calls.push({ messages, options });
      return { fullStream: s.fullStream };
    }),
  };
  const events: AgentEvent[] = [];
  const runner = createRunner({ agent: agent as never, redactText: (t) => (opts.secrets ?? []).reduce((acc, x) => acc.split(x).join('[REDACTED]'), t) });
  const emit = (_runId: string, e: AgentEvent) => void events.push(e);
  return { s, agent, calls, events, runner, emit };
}
const req = (over: Record<string, unknown> = {}) => ({ runId: 'r1', messages: [{ role: 'user' as const, content: 'привет' }], private: false, ...over });
const tick = () => new Promise((r) => setTimeout(r, 5));

describe('agent runner: stream mapping', () => {
  it('turns Mastra chunks into events and ends with finish', async () => {
    const { s, events, runner, emit, calls } = setup();
    const done = runner.run(req(), emit);
    await tick();
    s.push({ type: 'start', payload: {} });
    s.push({ type: 'text-delta', payload: { id: '1', text: 'При' } });
    s.push({ type: 'text-delta', payload: { id: '1', text: 'вет' } });
    s.push({ type: 'tool-call', payload: { toolName: 'read_file', args: { path: 'a.txt' } } });
    s.push({ type: 'tool-result', payload: { toolName: 'read_file', result: {} } });
    s.push({ type: 'finish', payload: {} });
    s.close();
    await done;
    expect(events).toEqual([
      { type: 'text', text: 'При' },
      { type: 'text', text: 'вет' },
      { type: 'tool', tool: 'read_file', state: 'call', argsSummary: 'a.txt' },
      { type: 'tool', tool: 'read_file', state: 'result' },
      { type: 'finish' },
    ]);
    expect(calls[0]!.messages).toEqual([{ role: 'user', content: 'привет' }]);
  });

  it('the UI gets only a short masked summary of the arguments and of the result, never what is written or a key', async () => {
    const { s, events, runner, emit } = setup();
    const done = runner.run(req(), emit);
    await tick();
    s.push({ type: 'tool-call', payload: { toolName: 'write_file', toolCallId: 'w', args: { path: 'notes.txt', content: 'MY-PRIVATE-TEXT' } } });
    s.push({ type: 'tool-result', payload: { toolName: 'write_file', toolCallId: 'w', result: 'saved with key AIzaSyA1234567890abcdefghijklmnopqrstuv' } });
    s.close();
    await done;
    const text = JSON.stringify(events);
    expect(text).not.toContain('PRIVATE-TEXT');
    expect(text).not.toContain('AIzaSy');
    const call = events.find((e) => e.type === 'tool' && e.state === 'call') as { argsSummary?: string } | undefined;
    expect(call?.argsSummary).toContain('notes.txt');
    const res = events.find((e) => e.type === 'tool' && e.state === 'result') as { preview?: string } | undefined;
    expect(res?.preview).toContain('[REDACTED]');
  });

  it('puts the run id and the private flag into the request context', async () => {
    const { s, runner, emit, calls } = setup();
    const done = runner.run(req({ runId: 'abc', private: true }), emit);
    await tick();
    s.close();
    await done;
    const rc = calls[0]!.options.requestContext;
    expect(rc.get('taskId')).toBe('abc');
    expect(rc.get('private')).toBe(true);
  });

  it('a normal request is not private', async () => {
    const { s, runner, emit, calls } = setup();
    const done = runner.run(req(), emit);
    await tick();
    s.close();
    await done;
    expect(calls[0]!.options.requestContext.get('private')).toBe(false);
  });
});

describe('agent runner: abort (AbortController)', () => {
  it('abort cancels the stream, signals the agent, emits "aborted" and nothing after it', async () => {
    const { s, events, runner, emit, calls } = setup();
    const done = runner.run(req(), emit);
    await tick();
    s.push({ type: 'text-delta', payload: { id: '1', text: 'часть' } });
    await tick();
    runner.abort('r1');
    await done;
    expect(calls[0]!.options.abortSignal.aborted).toBe(true);
    expect(s.wasCancelled()).toBe(true);
    expect(events.map((e) => e.type)).toEqual(['text', 'aborted']);
    expect(runner.activeRunId()).toBeUndefined();
  });

  it('abort works even if the stream hangs and never produces another chunk', async () => {
    const { runner, emit, events } = setup();
    const done = runner.run(req(), emit);
    await tick();
    runner.abort('r1');
    await done;
    expect(events).toEqual([{ type: 'aborted' }]);
  });

  it('abort of another run id is ignored', async () => {
    const { s, runner, emit, events } = setup();
    const done = runner.run(req(), emit);
    await tick();
    runner.abort('other');
    s.push({ type: 'text-delta', payload: { id: '1', text: 'ok' } });
    s.close();
    await done;
    expect(events.map((e) => e.type)).toEqual(['text', 'finish']);
  });
});

describe('agent runner: safety and errors', () => {
  // (the step B test "an approval request aborts the run" was replaced in step C by tests/app-agent-runner-approval.test.ts)

  it('a stream error becomes an error event with the secrets removed', async () => {
    const { s, events, runner, emit } = setup({ secrets: ['AIzaSECRETKEY'] });
    const done = runner.run(req(), emit);
    await tick();
    s.fail(new Error('403 for key AIzaSECRETKEY'));
    await done;
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'error' });
    expect(JSON.stringify(events)).not.toContain('AIzaSECRETKEY');
  });

  it('an error chunk becomes an error event', async () => {
    const { s, events, runner, emit } = setup();
    const done = runner.run(req(), emit);
    await tick();
    s.push({ type: 'error', payload: { error: new Error('boom') } });
    s.close();
    await done;
    expect(events[0]).toMatchObject({ type: 'error', message: expect.stringContaining('boom') });
  });

  it('agent.stream() failing to start is an error event, not a crash', async () => {
    const events: AgentEvent[] = [];
    const runner = createRunner({ agent: { stream: async () => Promise.reject(new Error('No provider available')) } as never, redactText: (t) => t });
    await runner.run(req(), (_id, e) => void events.push(e));
    expect(events[0]).toMatchObject({ type: 'error', message: expect.stringContaining('No provider') });
  });

  it('error messages are cut to a short length', async () => {
    const events: AgentEvent[] = [];
    const runner = createRunner({ agent: { stream: async () => Promise.reject(new Error('x'.repeat(5000))) } as never, redactText: (t) => t });
    await runner.run(req(), (_id, e) => void events.push(e));
    expect((events[0] as { message: string }).message.length).toBeLessThanOrEqual(500);
  });

  it('refuses a second run while one is active', async () => {
    const { runner, emit, events } = setup();
    void runner.run(req(), emit);
    await tick();
    const second: AgentEvent[] = [];
    await runner.run(req({ runId: 'r2' }), (_id, e) => void second.push(e));
    expect(second[0]).toMatchObject({ type: 'error' });
    expect(events).toEqual([]);
    runner.abort('r1');
  });
});

describe('agent runner: model calls', () => {
  it('model calls of the active run are forwarded, others are ignored', async () => {
    const { s, events, runner, emit } = setup();
    const done = runner.run(req(), emit);
    await tick();
    runner.noteModelCall('r1', { provider: 'gemini', model: 'm', status: 400, ms: 120, fallbackReason: 'location' });
    runner.noteModelCall('other', { provider: 'groq', model: 'm', ms: 1 });
    s.close();
    await done;
    expect(events).toContainEqual({ type: 'model_call', call: { provider: 'gemini', model: 'm', status: 400, ms: 120, fallbackReason: 'location' } });
    expect(events.filter((e) => e.type === 'model_call')).toHaveLength(1);
  });
});
