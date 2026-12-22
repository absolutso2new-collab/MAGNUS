import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentClient } from '../src/app/main/agent-client.js';
import { createApprovalService } from '../src/app/main/approval-service.js';
import { openApprovalStore, type ApprovalStore } from '../src/app/main/approval-store.js';
import { createChatService } from '../src/app/main/chat-service.js';
import { openHistoryStore, type HistoryStore } from '../src/app/main/history-store.js';
import { createKillService, KILL_ACCELERATOR } from '../src/app/main/kill-service.js';
import { createPermissionService } from '../src/app/main/permission-service.js';
import type { AgentEvent, AgentRunRequest } from '../src/app/shared/agent-protocol.js';
import type { ApprovalPreview, ApprovalSnapshot } from '../src/app/shared/approval.js';
import type { ChatEvent } from '../src/app/shared/chat.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

/** The real chat, approval, permission and kill services together; only the agent process, the windows and the shortcut API are fakes. */

let p: TmpProject;
let history: HistoryStore;
let approvalStore: ApprovalStore;
let t: number;
let ids: number;

const ARGS = { path: 'note.txt', content: 'hello' };

async function build(opts: { writeOn?: boolean; hotkeyOk?: boolean } = {}) {
  const timeline: string[] = [];
  const journal: any[] = [];
  const stored = new Map<string, string>([['perm_write', opts.writeOn === false ? 'false' : 'true']]);
  const runs: { req: AgentRunRequest; onEvent: (e: AgentEvent) => void; finish: () => void }[] = [];
  const chatEvents: ChatEvent[] = [];
  const agentSent: any[] = [];
  const window = { open: false, snapshot: { views: [], now: 0 } as ApprovalSnapshot };

  const agent: AgentClient & { setPermissions(p: unknown): void; kill(): void } = {
    run: vi.fn((req, onEvent) => new Promise<void>((resolve) => runs.push({ req, onEvent, finish: resolve }))),
    abort: vi.fn((runId: string) => void timeline.push(`abort:${runId}`)),
    decideApproval: vi.fn((m) => void (timeline.push(`agent_told:${m.decision}`), agentSent.push(m))),
    setPermissions: (flags) => void timeline.push(`flags:${JSON.stringify(flags)}`),
    kill: () => void timeline.push('process_killed'),
  };
  const actionLog = {
    append: (e: any) => void (journal.push(e), timeline.push(`journal:${e.tool}:${e.decision}`)),
  };

  let chat: ReturnType<typeof createChatService>;
  const approvals = createApprovalService({
    store: approvalStore,
    actionLog,
    agent,
    buildPreview: (tool, args): ApprovalPreview => ({ title: 'Записать файл', tool, path: `C:\\sandbox\\${String((args as any)?.path)}`, mode: 'create', bytes: 5, contentPreview: 'hello', truncated: false, allowable: true }),
    ui: {
      update: (s) => void ((window.snapshot = s), (window.open = s.views.length > 0 ? window.open : false)),
      show: () => void (window.open = true),
      notifyUser: () => undefined,
    },
    notice: (runId, text, isPrivate) => chat.addNotice(runId, text, isPrivate),
    now: () => t,
    newId: () => `id${++ids}`,
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    toolAllowed: (tool) => permissions.toolAllowed(tool),
  });
  chat = createChatService({
    store: history,
    agent,
    emit: (e) => void chatEvents.push(e),
    setState: () => undefined,
    newRunId: (() => {
      let n = 0;
      return () => `run${++n}`;
    })(),
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    approvals,
  });
  const permissions = createPermissionService({
    store: { getRaw: async (k) => stored.get(k), setRaw: async (k, v) => void stored.set(k, v) },
    env: {},
    actionLog,
    agent,
    revokeWrite: () => approvals.revokeTool('write_file'),
    onChange: () => undefined,
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  });
  await permissions.load();
  if (opts.writeOn !== false) await permissions.set('write', true, 'user'); // after a start Write is off: the owner turns it on

  const callbacks = new Map<string, () => void>();
  const kill = createKillService({
    chat,
    approvals,
    permissions,
    agent,
    closeApprovalWindow: () => void ((window.open = false), timeline.push('window_closed')),
    shortcuts: {
      register: (accel, cb) => (opts.hotkeyOk === false ? false : (callbacks.set(accel, cb), true)),
      unregister: (accel) => void callbacks.delete(accel),
    },
    actionLog,
    onChange: () => undefined,
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    now: () => t,
    wait: async () => void timeline.push('pause'),
  });
  kill.start();
  await Promise.resolve();

  const ask = async (text = 'запиши файл') => (await chat.send({ text, private: false })).runId;
  const askWrite = async () => {
    const runId = await ask();
    runs.at(-1)!.onEvent({ type: 'tool', tool: 'write_file', state: 'call', toolCallId: 'w1' });
    runs.at(-1)!.onEvent({ type: 'approval_request', toolCallId: 'w1', tool: 'write_file', args: ARGS });
    await vi.waitFor(() => expect(approvals.pendingCount()).toBe(1));
    return runId;
  };
  return { chat, approvals, permissions, kill, runs, chatEvents, timeline, journal, window, agent, agentSent, callbacks, stored, ask, askWrite };
}

beforeEach(async () => {
  p = makeTmpProject();
  history = await openHistoryStore({ url: `file:${join(p.root, 'state.db').replace(/\\/g, '/')}`, secrets: () => [] });
  approvalStore = await openApprovalStore({ url: ':memory:' });
  t = 1_000_000;
  ids = 0;
});
afterEach(async () => {
  await history.close();
  await approvalStore.close();
  try {
    p.cleanup();
  } catch {
    // libsql keeps the file handle until garbage collection on Windows
  }
});

describe('kill in the middle of a stream', () => {
  it('the answer so far is kept as "stopped", the app is stopped, the process is killed after the pause', async () => {
    const f = await build();
    await f.ask();
    f.runs[0]!.onEvent({ type: 'text', text: 'Начинаю писа' });
    await f.kill.kill('hotkey');
    const done = f.chatEvents.find((e) => e.type === 'done') as Extract<ChatEvent, { type: 'done' }>;
    expect(done.message).toMatchObject({ status: 'stopped', text: 'Начинаю писа' });
    expect(f.chat.state().phase).toBe('stopped');
    expect(f.kill.state().stopped).toBe(true);
    expect(f.timeline.indexOf('process_killed')).toBeGreaterThan(f.timeline.indexOf('pause'));
  });

  it('late events of the dead run change nothing', async () => {
    const f = await build();
    await f.ask();
    await f.kill.kill('hotkey');
    f.runs[0]!.onEvent({ type: 'text', text: 'поздно' });
    f.runs[0]!.onEvent({ type: 'finish' });
    expect(f.chatEvents.filter((e) => e.type === 'done')).toHaveLength(1);
    expect(f.chat.state().phase).toBe('stopped');
  });

  it('the hotkey callback does the whole thing', async () => {
    const f = await build();
    await f.ask();
    f.callbacks.get(KILL_ACCELERATOR)!();
    await vi.waitFor(() => expect(f.timeline).toContain('process_killed'));
    expect(f.chat.state().phase).toBe('stopped');
  });
});

describe('kill while a write request waits (the approval window is open)', () => {
  it('the request is rejected as "killed", the window is closed, the agent is NOT told "allow", and a late click on Allow does nothing', async () => {
    const f = await build();
    await f.askWrite();
    expect(f.window.open).toBe(true);
    await f.kill.kill('hotkey');
    expect(f.window.open).toBe(false);
    expect(f.approvals.pendingCount()).toBe(0);
    expect((await approvalStore.get('id1'))?.status).toBe('killed');
    expect(f.agentSent.filter((m) => m.decision === 'allow')).toEqual([]);
    t += 5000;
    expect(await f.approvals.decide('id1', 'allow')).toEqual({ ok: false, reason: 'closed' });
  });

  it('ORDER across the services: the run is cancelled before the request is recorded as killed', async () => {
    const f = await build();
    await f.askWrite();
    f.timeline.length = 0;
    await f.kill.kill('tray');
    const abort = f.timeline.findIndex((x) => x.startsWith('abort:'));
    const killed = f.timeline.indexOf('journal:write_file:killed');
    expect(abort).toBeGreaterThanOrEqual(0);
    expect(killed).toBeGreaterThan(abort);
    expect(f.timeline.indexOf('journal:kill_switch:killed')).toBeGreaterThan(killed);
  });

  it('the pending request is "killed", not "permission revoked" (the kill closes requests before it turns Write off)', async () => {
    const f = await build();
    await f.askWrite();
    await f.kill.kill('hotkey');
    expect(f.journal.filter((j) => j.decision === 'permission_revoked')).toHaveLength(0);
    expect(f.journal.filter((j) => j.tool === 'write_file' && j.decision === 'killed')).toHaveLength(1);
  });

  it('the user is told in the chat in plain words', async () => {
    const f = await build();
    await f.askWrite();
    await f.kill.kill('hotkey');
    const notice = f.chatEvents.find((e) => e.type === 'notice') as Extract<ChatEvent, { type: 'notice' }> | undefined;
    expect(notice?.message.text).toMatch(/остановк/i);
  });

  it('two requests waiting: both are killed', async () => {
    const f = await build();
    await f.askWrite();
    await f.approvals.request({ runId: 'run1', private: false, toolCallId: 'w2', tool: 'write_file', args: ARGS });
    expect(f.approvals.pendingCount()).toBe(2);
    await f.kill.kill('hotkey');
    expect(f.approvals.pendingCount()).toBe(0);
    expect(f.journal.filter((j) => j.tool === 'write_file' && j.decision === 'killed')).toHaveLength(2);
  });
});

describe('Write after the kill', () => {
  it('is OFF right after the kill, in the saved setting too, and the agent was told', async () => {
    const f = await build({ writeOn: true });
    expect(f.permissions.state().write.value).toBe(true);
    await f.ask();
    await f.kill.kill('button');
    expect(f.permissions.state().write.value).toBe(false);
    expect(f.stored.get('perm_write')).toBe('false');
    expect(f.timeline.some((x) => x.startsWith('flags:') && x.includes('"writeFiles":false'))).toBe(true);
    expect(f.journal.some((j) => j.tool === 'setting:permission:write' && j.args.source === 'kill' && j.args.value === false)).toBe(true);
  });

  it('stays OFF after Continue, and turns on only when the owner switches it on', async () => {
    const f = await build({ writeOn: true });
    await f.kill.kill('button');
    await f.kill.resume('button');
    expect(f.permissions.state().write.value).toBe(false);
    await f.permissions.set('write', true, 'user');
    expect(f.permissions.state().write.value).toBe(true);
  });

  it('a write request that the model makes after Continue (Write still off) is closed at once, nobody is asked', async () => {
    const f = await build({ writeOn: true });
    await f.kill.kill('button');
    await f.kill.resume('button');
    await f.ask('ещё раз');
    f.runs.at(-1)!.onEvent({ type: 'approval_request', toolCallId: 'w9', tool: 'write_file', args: ARGS });
    await vi.waitFor(() => expect(f.journal.some((j) => j.decision === 'permission_revoked')).toBe(true));
    expect(f.window.open).toBe(false);
  });
});

describe('Stopped, then Continue', () => {
  it('while stopped no new task can start; after Continue one can, and the chat is idle again', async () => {
    const f = await build();
    await f.kill.kill('hotkey');
    await expect(f.chat.send({ text: 'раз', private: false })).rejects.toThrow(/Продолжить|остановлен/i);
    await f.kill.resume('button');
    expect(f.chat.state().phase).toBe('idle');
    await expect(f.chat.send({ text: 'два', private: false })).resolves.toBeDefined();
  });

  it('a repeated kill while stopped is harmless and writes a second journal line marked already stopped', async () => {
    const f = await build();
    await f.ask();
    await f.kill.kill('hotkey');
    const abortsBefore = f.timeline.filter((x) => x.startsWith('abort:')).length;
    await f.kill.kill('tray');
    expect(f.timeline.filter((x) => x.startsWith('abort:')).length).toBe(abortsBefore);
    expect(f.journal.filter((j) => j.tool === 'kill_switch').map((j) => j.result.alreadyStopped)).toEqual([false, true]);
    expect(f.chat.state().phase).toBe('stopped');
  });

  it('the interrupted task is not resumed by Continue', async () => {
    const f = await build();
    await f.ask();
    await f.kill.kill('hotkey');
    await f.kill.resume('button');
    expect(f.runs).toHaveLength(1);
    expect(f.agent.run).toHaveBeenCalledTimes(1);
  });

  it('a kill with nothing running and nothing waiting still stops the app', async () => {
    const f = await build();
    await f.kill.kill('button');
    expect(f.kill.state().stopped).toBe(true);
    expect(f.chat.state().phase).toBe('stopped');
  });
});

describe('the hotkey is not registered', () => {
  it('Write cannot be turned on even if it was saved as on; the owner sees why', async () => {
    const f = await build({ writeOn: true, hotkeyOk: false });
    await vi.waitFor(() => expect(f.permissions.state().write.locked).toBe(true));
    expect(f.permissions.state().write.value).toBe(false);
    expect(f.permissions.state().write.reason).toMatch(/Ctrl\+Alt\+Shift\+K/);
    await expect(f.permissions.set('write', true, 'user')).rejects.toThrow(/Ctrl\+Alt\+Shift\+K/);
    expect(f.permissions.agentFlags().writeFiles).toBe(false);
  });

  it('the kill still works from the tray and the button', async () => {
    const f = await build({ hotkeyOk: false });
    await f.ask();
    await f.kill.kill('tray');
    expect(f.kill.state().stopped).toBe(true);
  });

  it('after the owner confirms to go on without the key, Write may be turned on (until restart)', async () => {
    const f = await build({ writeOn: false, hotkeyOk: false });
    await vi.waitFor(() => expect(f.permissions.state().write.locked).toBe(true));
    await f.kill.continueWithoutHotkey();
    expect(f.permissions.state().write.locked).toBe(false);
    await f.permissions.set('write', true, 'user');
    expect(f.permissions.state().write.value).toBe(true);
  });
});
