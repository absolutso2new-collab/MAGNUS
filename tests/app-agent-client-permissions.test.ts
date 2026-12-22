import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAgentClient, type AgentProcessLike } from '../src/app/main/agent-client.js';
import type { ToAgent } from '../src/app/shared/agent-protocol.js';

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

function setup() {
  const procs: FakeProc[] = [];
  const client = createAgentClient({
    spawn: () => {
      const p = new FakeProc();
      procs.push(p);
      return p;
    },
    buildInit: () => ({ type: 'init', projectRoot: 'C:\\MAGNUS', env: {}, secrets: {}, permissions: { readFiles: true, writeFiles: false } }),
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    secrets: () => [],
  });
  return { client, procs };
}
const flush = () => new Promise((r) => setImmediate(r));
const P = { readFiles: true, writeFiles: true, cloud: false };

beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
afterEach(() => vi.useRealTimers());

describe('agent client: permissions', () => {
  it('no process is started just to tell it a permission', () => {
    const { client, procs } = setup();
    client.setPermissions(P);
    expect(procs).toHaveLength(0);
  });

  it('a running, ready process gets the new flags at once', async () => {
    const { client, procs } = setup();
    void client.run({ runId: 'r1', messages: [{ role: 'user', content: 'x' }], private: true }, () => undefined);
    await flush();
    procs[0]!.say({ type: 'ready' });
    await flush();
    client.setPermissions(P);
    expect(procs[0]!.sent.at(-1)).toEqual({ type: 'permissions', ...P });
  });

  it('a process that is still starting is not sent a second message; the flags go out right after ready (so none is lost)', async () => {
    const { client, procs } = setup();
    void client.run({ runId: 'r1', messages: [{ role: 'user', content: 'x' }], private: true }, () => undefined);
    await flush();
    client.setPermissions(P);
    expect(procs[0]!.sent.map((m) => m.type)).toEqual(['init']);
    procs[0]!.say({ type: 'ready' });
    await flush();
    expect(procs[0]!.sent.map((m) => m.type)).toEqual(['init', 'permissions', 'run']);
  });
});
