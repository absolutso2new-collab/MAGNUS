import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAgentClient, type AgentProcessLike } from '../src/app/main/agent-client.js';
import type { ToAgent } from '../src/app/shared/agent-protocol.js';
import { DEFAULT_LIMITS } from '../src/security/limits.js';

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

function setup() {
  const procs: FakeProc[] = [];
  const providers: unknown[] = [];
  const client = createAgentClient({
    spawn: () => {
      const p = new FakeProc();
      procs.push(p);
      return p;
    },
    buildInit: () => ({ type: 'init', projectRoot: 'C:\\MAGNUS', env: {}, secrets: {}, permissions: { readFiles: true, writeFiles: false } }),
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    secrets: () => [],
    onProviders: (list) => void providers.push(list),
  });
  return { client, procs, providers };
}
beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
afterEach(() => vi.useRealTimers());

describe('agent client: limits and provider status', () => {
  it('the limits of the request are posted with the run', async () => {
    const { client, procs } = setup();
    void client.run({ runId: 'r1', messages: [{ role: 'user', content: 'x' }], private: false, limits: { ...DEFAULT_LIMITS, steps: 4 } }, () => undefined);
    await flush();
    procs[0]!.say({ type: 'ready' });
    await flush();
    expect(procs[0]!.sent.at(-1)).toMatchObject({ type: 'run', runId: 'r1', limits: { steps: 4 } });
  });

  it('a request without limits posts none', async () => {
    const { client, procs } = setup();
    void client.run({ runId: 'r1', messages: [{ role: 'user', content: 'x' }], private: false }, () => undefined);
    await flush();
    procs[0]!.say({ type: 'ready' });
    await flush();
    expect('limits' in procs[0]!.sent.at(-1)!).toBe(false);
  });

  it('the provider status from the agent is handed on; a malformed one is ignored', async () => {
    const { client, procs, providers } = setup();
    void client.run({ runId: 'r1', messages: [{ role: 'user', content: 'x' }], private: false }, () => undefined);
    await flush();
    procs[0]!.say({ type: 'ready' });
    procs[0]!.say({ type: 'providers', providers: [{ id: 'groq', available: false, kind: 'rate_limit', retryInMs: 5000 }] });
    procs[0]!.say({ type: 'providers', providers: 'nope' });
    expect(providers).toEqual([[{ id: 'groq', available: false, kind: 'rate_limit', retryInMs: 5000 }]]);
  });
});
