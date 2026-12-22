import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { createAgentClient, type AgentProcessLike } from '../src/app/main/agent-client.js';
import type { AgentEvent, ToAgent } from '../src/app/shared/agent-protocol.js';

class FakeProc extends EventEmitter implements AgentProcessLike {
  sent: ToAgent[] = [];
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  postMessage = vi.fn((m: ToAgent) => void this.sent.push(m));
  kill = vi.fn(() => true);
  say(data: unknown) {
    this.emit('message', data);
  }
}
const flush = () => new Promise((r) => setImmediate(r));
const DECISION = { runId: 'r1', toolCallId: 'c1', approvalId: 'ap1', decision: 'allow' as const, argsHash: 'a'.repeat(64) };

function setup() {
  const procs: FakeProc[] = [];
  const client = createAgentClient({
    spawn: () => {
      const p = new FakeProc();
      procs.push(p);
      return p;
    },
    buildInit: () => ({ type: 'init', projectRoot: 'C:\\MAGNUS', env: {}, secrets: {}, permissions: { readFiles: true, writeFiles: true } }),
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    secrets: () => [],
  });
  return { client, procs };
}

describe('agent client: approvals', () => {
  it('an approval_request event is passed to the run, and the run keeps waiting', async () => {
    const { client, procs } = setup();
    const events: AgentEvent[] = [];
    let ended = false;
    void client.run({ runId: 'r1', messages: [{ role: 'user', content: 'x' }], private: false }, (e) => void events.push(e)).then(() => (ended = true));
    await flush();
    procs[0]!.say({ type: 'ready' });
    await flush();
    procs[0]!.say({ type: 'event', runId: 'r1', event: { type: 'approval_request', toolCallId: 'c1', tool: 'write_file', args: { path: 'a.txt', content: 'x' } } });
    await flush();
    expect(events).toEqual([{ type: 'approval_request', toolCallId: 'c1', tool: 'write_file', args: { path: 'a.txt', content: 'x' } }]);
    expect(ended).toBe(false);
    procs[0]!.say({ type: 'event', runId: 'r1', event: { type: 'finish' } });
    await flush();
    expect(ended).toBe(true);
  });

  it('decideApproval sends the decision to the running agent process, for the active run only', async () => {
    const { client, procs } = setup();
    void client.run({ runId: 'r1', messages: [{ role: 'user', content: 'x' }], private: false }, () => undefined);
    await flush();
    procs[0]!.say({ type: 'ready' });
    await flush();
    client.decideApproval({ ...DECISION, runId: 'other' });
    expect(procs[0]!.sent.some((m) => m.type === 'approval_decision')).toBe(false);
    client.decideApproval(DECISION);
    expect(procs[0]!.sent.at(-1)).toEqual({ type: 'approval_decision', ...DECISION });
  });

  it('decideApproval with no running agent does nothing and does not start one', () => {
    const { client, procs } = setup();
    client.decideApproval(DECISION);
    expect(procs).toHaveLength(0);
  });

  it('the decision message carries no file content and no secrets, only ids and the hash', async () => {
    const { client, procs } = setup();
    void client.run({ runId: 'r1', messages: [{ role: 'user', content: 'x' }], private: false }, () => undefined);
    await flush();
    procs[0]!.say({ type: 'ready' });
    await flush();
    client.decideApproval({ ...DECISION, decision: 'decline', reason: 'The owner declined this action. It was not performed.' });
    const sent = procs[0]!.sent.at(-1) as Record<string, unknown>;
    expect(Object.keys(sent).sort()).toEqual(['approvalId', 'argsHash', 'decision', 'reason', 'runId', 'toolCallId', 'type']);
  });
});
