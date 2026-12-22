import { describe, expect, it, vi } from 'vitest';
import { createRunner } from '../src/app/agent/runner.js';
import type { AgentEvent } from '../src/app/shared/agent-protocol.js';
import { createApprovalGate } from '../src/security/approval-gate.js';
import { bindRealPath, hashToolArgs } from '../src/security/approval-hash.js';

const tick = () => new Promise((r) => setTimeout(r, 5));
const ARGS = { path: 'a.txt', content: 'hello' };
const HASH = hashToolArgs('write_file', bindRealPath('write_file', ARGS, undefined)); // no real path known to this fake agent
const MASTRA_RUN = 'mastra-run-1';

function approvalSetup(opts: { suspendedArgs?: unknown; secondApproval?: boolean } = {}) {
  const gate = createApprovalGate();
  const closed = (chunks: unknown[]) =>
    new ReadableStream<unknown>({
      start(c) {
        for (const ch of chunks) c.enqueue(ch);
        c.close();
      },
    });
  const approvalChunk = (id: string) => ({ type: 'tool-call-approval', runId: MASTRA_RUN, payload: { toolCallId: id, toolName: 'write_file', args: ARGS } });
  const first = [{ type: 'start', runId: MASTRA_RUN, payload: {} }, approvalChunk('c1'), ...(opts.secondApproval ? [approvalChunk('c2')] : [])];
  const continuation = [{ type: 'text-delta', payload: { id: '1', text: 'готово' } }, { type: 'finish', payload: {} }];
  const calls: { name: string; opts: any; gateHadGrant?: boolean }[] = [];
  const agent = {
    stream: vi.fn(async (_m: unknown, _o: any) => ({ fullStream: closed(first) })),
    approveToolCall: vi.fn(async (o: any) => {
      calls.push({ name: 'approve', opts: o, gateHadGrant: gate.size() > 0 });
      return { fullStream: closed(continuation) };
    }),
    declineToolCall: vi.fn(async (o: any) => {
      calls.push({ name: 'decline', opts: o });
      return { fullStream: closed(continuation) };
    }),
    listSuspendedRuns: vi.fn(async () => ({
      runs: [{ runId: MASTRA_RUN, toolCalls: [{ toolCallId: 'c1', toolName: 'write_file', args: opts.suspendedArgs ?? ARGS, requiresApproval: true }] }],
    })),
  };
  const events: AgentEvent[] = [];
  const runner = createRunner({ agent: agent as never, redactText: (t) => t, gate });
  const done = runner.run({ runId: 'r1', messages: [{ role: 'user', content: 'пиши' }], private: true }, (_id, e) => void events.push(e));
  const decide = (over: Record<string, unknown> = {}) =>
    runner.decide({ runId: 'r1', toolCallId: 'c1', approvalId: 'ap1', decision: 'allow', argsHash: HASH, ...over } as never);
  return { agent, runner, gate, events, done, decide, calls };
}

describe('agent runner: approvals', () => {
  it('H1: after an outside read the run is marked private for the continuation, even if it started non-private', async () => {
    const gate = createApprovalGate();
    const stream = (chunks: unknown[]) => new ReadableStream<unknown>({ start: (c) => (chunks.forEach((x) => c.enqueue(x)), c.close()) });
    const agent = {
      stream: vi.fn(async () => ({ fullStream: stream([{ type: 'tool-call-approval', runId: MASTRA_RUN, payload: { toolCallId: 'c1', toolName: 'write_file', args: ARGS } }]) })),
      approveToolCall: vi.fn(async (_o: any) => ({ fullStream: stream([{ type: 'finish', payload: {} }]) })),
      declineToolCall: vi.fn(),
      listSuspendedRuns: vi.fn(async () => ({ runs: [{ runId: MASTRA_RUN, toolCalls: [{ toolCallId: 'c1', toolName: 'write_file', args: ARGS, requiresApproval: true }] }] })),
    };
    const runner = createRunner({ agent: agent as never, redactText: (t) => t, gate });
    const done = runner.run({ runId: 'r1', messages: [{ role: 'user', content: 'x' }], private: false }, () => undefined);
    await tick();
    runner.noteOutsideRead();
    runner.decide({ runId: 'r1', toolCallId: 'c1', approvalId: 'ap1', decision: 'allow', argsHash: HASH } as never);
    await done;
    expect(agent.approveToolCall.mock.calls[0]![0].requestContext.get('private')).toBe(true);
  });

  it('an approval chunk becomes an approval_request event, the run waits and does NOT finish', async () => {
    const { events, done } = approvalSetup();
    await tick();
    await tick();
    expect(events).toEqual([{ type: 'approval_request', toolCallId: 'c1', tool: 'write_file', args: { path: 'a.txt', content: 'hello' } }]);
    let finished = false;
    void done.then(() => (finished = true));
    await tick();
    expect(finished).toBe(false);
  });

  it('allow with the right hash: the grant exists before Mastra continues, the same requestContext is reused, the run finishes', async () => {
    const { agent, events, done, decide, calls, gate } = approvalSetup();
    await tick();
    await decide();
    await done;
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ name: 'approve', gateHadGrant: true });
    expect(calls[0]!.opts).toMatchObject({ runId: MASTRA_RUN, toolCallId: 'c1' });
    // a private run stays private after the approval: the same request context goes along
    const firstCtx = agent.stream.mock.calls[0]![1].requestContext;
    expect(calls[0]!.opts.requestContext).toBe(firstCtx);
    expect(calls[0]!.opts.requestContext.get('private')).toBe(true);
    expect(calls[0]!.opts.abortSignal).toBeInstanceOf(AbortSignal);
    expect(events.map((e) => e.type)).toEqual(['approval_request', 'text', 'finish']);
    expect(gate.size()).toBe(0); // one time: nothing is left after the run
  });

  it('allow, but Mastra holds other arguments: the call is declined, never approved, and the mismatch is reported', async () => {
    const { events, done, decide, calls, gate } = approvalSetup({ suspendedArgs: { path: 'a.txt', content: 'CHANGED' } });
    await tick();
    await decide();
    await done;
    expect(calls.map((c) => c.name)).toEqual(['decline']);
    expect(events).toContainEqual({ type: 'approval_args_changed', approvalId: 'ap1' });
    expect(gate.size()).toBe(0);
  });

  it('allow with a hash that differs from the request that was shown: declined and reported', async () => {
    const { events, done, decide, calls } = approvalSetup();
    await tick();
    await decide({ argsHash: hashToolArgs('write_file', { path: 'a.txt', content: 'something else' }) });
    await done;
    expect(calls.map((c) => c.name)).toEqual(['decline']);
    expect(events).toContainEqual({ type: 'approval_args_changed', approvalId: 'ap1' });
  });

  it('the arguments Mastra holds differ from what was shown, even if the hash was made for the Mastra version: declined', async () => {
    const other = { path: 'a.txt', content: 'what Mastra holds, never shown to the owner' };
    const { events, done, decide, calls } = approvalSetup({ suspendedArgs: other });
    await tick();
    await decide({ argsHash: hashToolArgs('write_file', other) });
    await done;
    expect(calls.map((c) => c.name)).toEqual(['decline']);
    expect(events).toContainEqual({ type: 'approval_args_changed', approvalId: 'ap1' });
  });

  it('the suspended call is missing in Mastra: declined (fail closed)', async () => {
    const { agent, done, decide, calls } = approvalSetup();
    agent.listSuspendedRuns.mockResolvedValue({ runs: [] });
    await tick();
    await decide();
    await done;
    expect(calls.map((c) => c.name)).toEqual(['decline']);
  });

  it('listSuspendedRuns failing: declined (fail closed)', async () => {
    const { agent, done, decide, calls } = approvalSetup();
    agent.listSuspendedRuns.mockRejectedValue(new Error('storage down'));
    await tick();
    await decide();
    await done;
    expect(calls.map((c) => c.name)).toEqual(['decline']);
  });

  it('decline: Mastra gets a decline with the reason (no arguments in it), no grant is made, the run ends normally', async () => {
    const { events, done, decide, calls, gate } = approvalSetup();
    await tick();
    await decide({ decision: 'decline', reason: 'The owner declined this action. It was not performed.' });
    await done;
    expect(calls.map((c) => c.name)).toEqual(['decline']);
    expect(calls[0]!.opts.reason).toBe('The owner declined this action. It was not performed.');
    expect(JSON.stringify(calls[0]!.opts.reason)).not.toContain('hello');
    expect(gate.size()).toBe(0);
    expect(events.at(-1)).toEqual({ type: 'finish' });
  });

  it('abort while waiting: aborted, neither approved nor declined', async () => {
    const { runner, events, done, calls } = approvalSetup();
    await tick();
    runner.abort('r1');
    await done;
    expect(events.at(-1)).toEqual({ type: 'aborted' });
    expect(calls).toEqual([]);
  });

  it('a decision for another call id is ignored', async () => {
    const { done, decide, calls, runner } = approvalSetup();
    await tick();
    await decide({ toolCallId: 'other' });
    await tick();
    expect(calls).toEqual([]);
    runner.abort('r1');
    await done;
  });

  it('a decision for another run is ignored', async () => {
    const { done, decide, calls, runner } = approvalSetup();
    await tick();
    await decide({ runId: 'other-run' });
    await tick();
    expect(calls).toEqual([]);
    runner.abort('r1');
    await done;
  });

  it('two approvals in one step are not supported yet: the run is stopped with an error (fail closed)', async () => {
    const { events, done, calls } = approvalSetup({ secondApproval: true });
    await done;
    expect(events.at(-1)).toMatchObject({ type: 'error' });
    expect(calls).toEqual([]);
  });

  it('a runner without an approval gate can never approve: an allow becomes a decline (fail closed)', async () => {
    const { agent } = approvalSetup();
    const events: AgentEvent[] = [];
    const noGate = createRunner({ agent: agent as never, redactText: (t) => t });
    const done = noGate.run({ runId: 'r2', messages: [{ role: 'user', content: 'x' }], private: false }, (_id, e) => void events.push(e));
    await tick();
    noGate.decide({ runId: 'r2', toolCallId: 'c1', approvalId: 'ap9', decision: 'allow', argsHash: HASH });
    await done;
    expect(agent.approveToolCall).not.toHaveBeenCalled();
    expect(agent.declineToolCall).toHaveBeenCalled();
  });

  it('a decision message cannot be used twice', async () => {
    const { done, decide, calls } = approvalSetup();
    await tick();
    await decide();
    await decide();
    await done;
    expect(calls.filter((c) => c.name === 'approve')).toHaveLength(1);
  });
});
