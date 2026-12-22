import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAgentClient, createSpawner, type AgentProcessLike } from '../src/app/main/agent-client.js';
import type { AgentEvent, ToAgent } from '../src/app/shared/agent-protocol.js';

class FakeProc extends EventEmitter implements AgentProcessLike {
  sent: ToAgent[] = [];
  killed = false;
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  postMessage = vi.fn((m: ToAgent) => void this.sent.push(m));
  kill = vi.fn(() => {
    this.killed = true;
    return true;
  });
  /** what the agent process sends to main */
  say(data: unknown) {
    this.emit('message', data);
  }
}

const INIT: ToAgent = { type: 'init', projectRoot: 'C:\\MAGNUS', env: {}, secrets: { GEMINI_API_KEY: 'AIzaSECRETKEY' }, permissions: { readFiles: true, writeFiles: false } };

function setup() {
  const procs: FakeProc[] = [];
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const client = createAgentClient({
    spawn: () => {
      const p = new FakeProc();
      procs.push(p);
      return p;
    },
    buildInit: () => INIT,
    log,
    secrets: () => ['AIzaSECRETKEY'],
    readyTimeoutMs: 15_000,
  });
  return { client, procs, log };
}
const req = (runId = 'r1') => ({ runId, messages: [{ role: 'user' as const, content: 'привет' }], private: false });
const flush = () => new Promise((r) => setImmediate(r));

beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
afterEach(() => vi.useRealTimers());

describe('agent client', () => {
  it('starts the process on the first run, sends init, waits for ready, then sends the run', async () => {
    const { client, procs } = setup();
    const events: AgentEvent[] = [];
    const done = client.run(req(), (e) => void events.push(e));
    await flush();
    expect(procs).toHaveLength(1);
    expect(procs[0]!.sent.map((m) => m.type)).toEqual(['init']); // not yet "run"
    procs[0]!.say({ type: 'ready' });
    await flush();
    expect(procs[0]!.sent.map((m) => m.type)).toEqual(['init', 'run']);
    procs[0]!.say({ type: 'event', runId: 'r1', event: { type: 'text', text: 'привет' } });
    procs[0]!.say({ type: 'event', runId: 'r1', event: { type: 'finish' } });
    await done;
    expect(events).toEqual([{ type: 'text', text: 'привет' }, { type: 'finish' }]);
  });

  it('the init message carries the secrets once; later messages do not', async () => {
    const { client, procs } = setup();
    const done = client.run(req(), () => undefined);
    await flush();
    procs[0]!.say({ type: 'ready' });
    await flush();
    procs[0]!.say({ type: 'event', runId: 'r1', event: { type: 'finish' } });
    await done;
    const withSecret = procs[0]!.sent.filter((m) => JSON.stringify(m).includes('AIzaSECRETKEY'));
    expect(withSecret.map((m) => m.type)).toEqual(['init']);
  });

  it('reuses the running process for the next run', async () => {
    const { client, procs } = setup();
    for (const id of ['r1', 'r2']) {
      const done = client.run(req(id), () => undefined);
      await flush();
      procs[0]!.say({ type: 'ready' });
      await flush();
      procs[0]!.say({ type: 'event', runId: id, event: { type: 'finish' } });
      await done;
    }
    expect(procs).toHaveLength(1);
    expect(procs[0]!.sent.filter((m) => m.type === 'run')).toHaveLength(2);
  });

  it('abort sends an abort message for the active run only', async () => {
    const { client, procs } = setup();
    const done = client.run(req(), () => undefined);
    await flush();
    procs[0]!.say({ type: 'ready' });
    await flush();
    client.abort('other');
    expect(procs[0]!.sent.some((m) => m.type === 'abort')).toBe(false);
    client.abort('r1');
    expect(procs[0]!.sent.at(-1)).toEqual({ type: 'abort', runId: 'r1' });
    procs[0]!.say({ type: 'event', runId: 'r1', event: { type: 'aborted' } });
    await done;
  });

  it('events of another run are ignored', async () => {
    const { client, procs } = setup();
    const events: AgentEvent[] = [];
    const done = client.run(req(), (e) => void events.push(e));
    await flush();
    procs[0]!.say({ type: 'ready' });
    await flush();
    procs[0]!.say({ type: 'event', runId: 'stale', event: { type: 'text', text: 'чужое' } });
    procs[0]!.say({ type: 'event', runId: 'r1', event: { type: 'finish' } });
    await done;
    expect(events).toEqual([{ type: 'finish' }]);
  });

  it('a malformed message from the process is ignored and logged, it cannot crash main', async () => {
    const { client, procs, log } = setup();
    const events: AgentEvent[] = [];
    const done = client.run(req(), (e) => void events.push(e));
    await flush();
    procs[0]!.say({ type: 'ready' });
    await flush();
    for (const bad of [null, 'text', { type: 'event' }, { type: 'event', runId: 'r1', event: { type: 'text', text: 5 } }, { type: 'nope' }]) procs[0]!.say(bad);
    expect(log.warn).toHaveBeenCalled();
    procs[0]!.say({ type: 'event', runId: 'r1', event: { type: 'finish' } });
    await done;
    expect(events).toEqual([{ type: 'finish' }]);
  });

  it('if the process exits during a run, the run ends with an error event, and the next run starts a new process', async () => {
    const { client, procs } = setup();
    const events: AgentEvent[] = [];
    const done = client.run(req(), (e) => void events.push(e));
    await flush();
    procs[0]!.say({ type: 'ready' });
    await flush();
    procs[0]!.emit('exit', 1);
    await done;
    expect(events.at(-1)).toMatchObject({ type: 'error' });

    const second = client.run(req('r2'), () => undefined);
    await flush();
    expect(procs).toHaveLength(2);
    procs[1]!.say({ type: 'ready' });
    await flush();
    procs[1]!.say({ type: 'event', runId: 'r2', event: { type: 'finish' } });
    await second;
  });

  it('a fatal message from the process ends the run with an error', async () => {
    const { client, procs } = setup();
    const events: AgentEvent[] = [];
    const done = client.run(req(), (e) => void events.push(e));
    await flush();
    procs[0]!.say({ type: 'fatal', message: 'cannot load config' });
    await done;
    expect(events.at(-1)).toMatchObject({ type: 'error', message: expect.stringContaining('cannot load config') });
  });

  it('a process that never becomes ready is killed after the timeout', async () => {
    const { client, procs } = setup();
    const events: AgentEvent[] = [];
    const done = client.run(req(), (e) => void events.push(e));
    await flush();
    await vi.advanceTimersByTimeAsync(15_001);
    await done;
    expect(procs[0]!.kill).toHaveBeenCalled();
    expect(events.at(-1)).toMatchObject({ type: 'error' });
  });

  it('kill() terminates the process at once (used by the kill switch) and ends the active run', async () => {
    const { client, procs } = setup();
    const events: AgentEvent[] = [];
    const done = client.run(req(), (e) => void events.push(e));
    await flush();
    procs[0]!.say({ type: 'ready' });
    await flush();
    client.kill();
    await done;
    expect(procs[0]!.kill).toHaveBeenCalled();
    expect(events.at(-1)).toMatchObject({ type: 'error' });
  });

  it('stdout and stderr of the process go to the log with the secrets removed', async () => {
    const { client, procs, log } = setup();
    const done = client.run(req(), () => undefined);
    await flush();
    procs[0]!.stderr.emit('data', Buffer.from('Error: bad key AIzaSECRETKEY'));
    procs[0]!.stdout.emit('data', Buffer.from('hello AIzaSECRETKEY'));
    const logged = JSON.stringify([log.info.mock.calls, log.warn.mock.calls, log.error.mock.calls]);
    expect(logged).toContain('bad key');
    expect(logged).not.toContain('AIzaSECRETKEY');
    procs[0]!.say({ type: 'fatal', message: 'x' });
    await done;
  });
});

describe('createSpawner (how the process is forked)', () => {
  it('forks with a minimal environment: no key, token or proxy variable of the parent', () => {
    const fork = vi.fn(() => new FakeProc());
    const spawn = createSpawner({
      fork: fork as never,
      entryPath: 'C:\\MAGNUS\\out\\main\\agent.js',
      parentEnv: { PATH: 'C:\\Windows', GEMINI_API_KEY: 'AIzaSECRET', MAGNUS_GEMINI_PROXY: 'http://u:p@10.0.0.5:8080', HTTPS_PROXY: 'http://u:p@10.0.0.6:8080' },
    });
    spawn();
    const [entry, , options] = fork.mock.calls[0] as unknown as [string, string[], { env: Record<string, string>; stdio: string; serviceName: string }];
    expect(entry).toBe('C:\\MAGNUS\\out\\main\\agent.js');
    expect(options.stdio).toBe('pipe');
    expect(JSON.stringify(options.env)).not.toMatch(/AIzaSECRET|u:p@|10\.0\.0/);
    expect(options.env.PATH).toBe('C:\\Windows');
  });
});
