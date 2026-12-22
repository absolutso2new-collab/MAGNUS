import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAccessHolder, resolveRunAccess } from '../src/app/agent/run-access.js';
import { createAccessService } from '../src/app/main/access-service.js';
import { createAgentClient, type AgentProcessLike } from '../src/app/main/agent-client.js';
import type { AgentClient } from '../src/app/main/agent-client.js';
import { createApprovalService } from '../src/app/main/approval-service.js';
import { openApprovalStore, type ApprovalStore } from '../src/app/main/approval-store.js';
import { createChatService } from '../src/app/main/chat-service.js';
import { buildContext } from '../src/app/main/context.js';
import { openHistoryStore, type HistoryStore } from '../src/app/main/history-store.js';
import { toAgentSchema, type AgentEvent, type AgentRunRequest } from '../src/app/shared/agent-protocol.js';
import type { ApprovalPreview } from '../src/app/shared/approval.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

let p: TmpProject;
beforeEach(() => void (p = makeTmpProject()));
afterEach(() => {
  try {
    p.cleanup();
  } catch {
    // libsql keeps the file handle on Windows
  }
});

describe('protocol: the run message carries the access of that run', () => {
  const base = { type: 'run', runId: 'r1', messages: [{ role: 'user', content: 'hi' }], private: false };
  it('accepts level 1-3 with folders, and a run without access', () => {
    expect(toAgentSchema.safeParse({ ...base, access: { level: 2, folders: ['C:\\x'] } }).success).toBe(true);
    expect(toAgentSchema.safeParse(base).success).toBe(true);
  });
  it('refuses a level outside 1-3, extra fields and too many folders', () => {
    expect(toAgentSchema.safeParse({ ...base, access: { level: 4, folders: [] } }).success).toBe(false);
    expect(toAgentSchema.safeParse({ ...base, access: { level: 2, folders: [], localOnly: true } }).success).toBe(false); // the agent decides localOnly, not the message
    expect(toAgentSchema.safeParse({ ...base, access: { level: 2, folders: Array.from({ length: 50 }, () => 'C:\\x') } }).success).toBe(false);
  });
});

describe('resolveRunAccess (agent side, once per run)', () => {
  const local = { available: () => [{ kind: 'local' }] };
  const cloud = { available: () => [{ kind: 'cloud' }, { kind: 'local' }] };
  it('no access in the message means level 1; the folders count only at level 2', () => {
    expect(resolveRunAccess(undefined, { private: false }, cloud)).toEqual({ level: 1, folders: [], localOnly: false });
    expect(resolveRunAccess({ level: 2, folders: ['C:\\a'] }, { private: false }, local)).toEqual({ level: 2, folders: ['C:\\a'], localOnly: true });
    expect(resolveRunAccess({ level: 3, folders: ['C:\\a'] }, { private: false }, local).folders).toEqual([]);
  });
  it('local-only is decided from the providers this run will really get, not from the message', () => {
    expect(resolveRunAccess({ level: 2, folders: ['C:\\a'] }, { private: true }, { available: (r?: { private?: boolean }) => (r?.private ? [{ kind: 'local' }] : [{ kind: 'cloud' }]) }).localOnly).toBe(true);
    expect(resolveRunAccess({ level: 2, folders: ['C:\\a'] }, { private: false }, { available: (r?: { private?: boolean }) => (r?.private ? [{ kind: 'local' }] : [{ kind: 'cloud' }]) }).localOnly).toBe(false);
    expect(resolveRunAccess({ level: 2, folders: ['C:\\a'] }, { private: false }, cloud).localOnly).toBe(false); // cloud first, Ollama only as a fallback
  });
});

describe('access holder (agent side)', () => {
  const local = { available: () => [{ kind: 'local' }] };
  it('is level 1 until a run begins, follows a mid-run change, and is level 1 again when the run ends', () => {
    const h = createAccessHolder();
    expect(h.get().level).toBe(1);
    h.begin({ level: 2, folders: ['C:\a'] }, { private: true }, local);
    expect(h.get()).toEqual({ level: 2, folders: ['C:\a'], localOnly: true });
    h.update({ level: 1, folders: [] });
    expect(h.get()).toEqual({ level: 1, folders: [], localOnly: true });
    h.begin({ level: 3, folders: [] }, { private: true }, local);
    h.end();
    expect(h.get()).toEqual({ level: 1, folders: [], localOnly: false });
  });
});

describe('chat service: the access is read at every send', () => {
  let store: HistoryStore;
  beforeEach(async () => {
    store = await openHistoryStore({ url: `file:${join(p.root, 'state.db').replace(/\\/g, '/')}`, secrets: () => [] });
  });
  afterEach(async () => store.close());

  function setup(access: () => { level: 1 | 2 | 3; folders: string[] }) {
    const runs: { req: AgentRunRequest; onEvent: (e: AgentEvent) => void; finish: () => void }[] = [];
    const agent: AgentClient = { run: vi.fn((req, onEvent) => new Promise<void>((resolve) => runs.push({ req, onEvent, finish: resolve }))), abort: vi.fn(), decideApproval: vi.fn() };
    let n = 0;
    const service = createChatService({ store, agent, emit: () => undefined, setState: () => undefined, newRunId: () => `run${++n}`, log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }, access });
    return { service, runs };
  }
  const finish = async (service: ReturnType<typeof setup>['service'], r: { onEvent: (e: AgentEvent) => void; finish: () => void }) => {
    r.onEvent({ type: 'text', text: 'ответ' });
    r.onEvent({ type: 'finish' });
    r.finish();
    await service.whenIdle();
  };

  it('a level change or a reset shows up in the very next request', async () => {
    let cur: { level: 1 | 2 | 3; folders: string[] } = { level: 2, folders: ['C:\\a'] };
    const { service, runs } = setup(() => cur);
    await service.send({ text: 'раз', private: true });
    expect(runs[0]!.req.access).toEqual({ level: 2, folders: ['C:\\a'] });
    await finish(service, runs[0]!);
    cur = { level: 1, folders: [] }; // kill switch / Stop
    await service.send({ text: 'два', private: true });
    expect(runs[1]!.req.access).toEqual({ level: 1, folders: [] });
  });

  it('after a read outside the sandbox the question, the answer and the tool notes are stored as private, so a later cloud request does not contain them', async () => {
    const { service, runs } = setup(() => ({ level: 2, folders: ['C:\\a'] }));
    await service.send({ text: 'прочитай C:\\a\\отчёт-секрет.txt', private: false });
    runs[0]!.onEvent({ type: 'tool', tool: 'read_file', state: 'call', toolCallId: 't1' });
    runs[0]!.onEvent({ type: 'outside_read' });
    runs[0]!.onEvent({ type: 'tool', tool: 'read_file', state: 'result', toolCallId: 't1' });
    runs[0]!.onEvent({ type: 'text', text: 'В файле написано: СЕКРЕТНЫЙ-ТЕКСТ' });
    runs[0]!.onEvent({ type: 'finish' });
    runs[0]!.finish();
    await service.whenIdle();

    const history = await store.list({ limit: 50 });
    expect(history.filter((m) => m.role !== 'system').every((m) => m.private)).toBe(true);
    const cloudContext = buildContext(history, 'новый вопрос', { private: false });
    const text = JSON.stringify(cloudContext);
    expect(text).not.toContain('отчёт-секрет');
    expect(text).not.toContain('СЕКРЕТНЫЙ-ТЕКСТ');
    expect(cloudContext).toEqual([{ role: 'user', content: 'новый вопрос' }]);
    // a private request may still see its own history
    expect(JSON.stringify(buildContext(history, 'ещё', { private: true }))).toContain('СЕКРЕТНЫЙ-ТЕКСТ');
  });

  describe('a read outside the sandbox stays private however the run ends', () => {
    /** A run that has read outside the sandbox and then ends the given way; returns the stored history. */
    async function readThenEnd(end: (ctx: { service: ReturnType<typeof setup>['service']; run: ReturnType<typeof setup>['runs'][number] }) => Promise<void> | void) {
      const { service, runs } = setup(() => ({ level: 2, folders: ['C:\a'] }));
      await service.send({ text: 'открой C:\a\тайна.txt', private: false });
      const run = runs[0]!;
      run.onEvent({ type: 'tool', tool: 'read_file', state: 'call', toolCallId: 't1' });
      run.onEvent({ type: 'outside_read' });
      run.onEvent({ type: 'text', text: 'частичный ответ: СЕКРЕТ-ИЗ-ФАЙЛА' });
      await end({ service, run });
      await new Promise((r) => setTimeout(r, 30));
      return store.list({ limit: 50 });
    }
    const noLeak = (history: Awaited<ReturnType<typeof readThenEnd>>) => {
      const real = history.filter((m) => m.role !== 'system');
      expect(real.length).toBeGreaterThan(0);
      expect(real.every((m) => m.private)).toBe(true);
      const cloud = JSON.stringify(buildContext(history, 'следующий вопрос', { private: false }));
      expect(cloud).not.toContain('тайна');
      expect(cloud).not.toContain('СЕКРЕТ-ИЗ-ФАЙЛА');
    };

    it('the owner presses Stop', async () => {
      noLeak(
        await readThenEnd(async ({ service, run }) => {
          const stopping = service.stop();
          run.onEvent({ type: 'aborted' });
          run.finish();
          await stopping;
        }),
      );
    });

    it('the agent process crashes (the run ends with an error)', async () => {
      noLeak(
        await readThenEnd(({ run }) => {
          run.onEvent({ type: 'error', message: 'The agent process stopped unexpectedly (code 1)' });
          run.finish();
        }),
      );
    });

    it('the kill switch', async () => {
      noLeak(
        await readThenEnd(async ({ service }) => {
          service.beginKill();
          await service.finishKill();
        }),
      );
    });

    it('the app dies before the answer is saved: the question that is already stored is private', async () => {
      const history = await readThenEnd(() => undefined); // nothing else happens: no finish, no answer saved
      const stored = history.filter((m) => m.role === 'user');
      expect(stored).toHaveLength(1);
      expect(stored[0]!.private).toBe(true);
      expect(JSON.stringify(buildContext(history, 'новый', { private: false }))).not.toContain('тайна');
    });
  });

  it('a run without such a read keeps its messages as they were', async () => {
    const { service, runs } = setup(() => ({ level: 1, folders: [] }));
    await service.send({ text: 'привет', private: false });
    await finish(service, runs[0]!);
    expect((await store.list({ limit: 10 })).every((m) => !m.private)).toBe(true);
  });
});

describe('agent client: the access goes to the process with every run', () => {
  it('the run message has the access of the request; a changed level is sent to a running process at once', async () => {
    const sent: any[] = [];
    let onMsg: (d: unknown) => void = () => undefined;
    const proc: AgentProcessLike = {
      postMessage: (m) => void sent.push(m),
      on: (event, l) => void (event === 'message' && (onMsg = l)),
      kill: () => true,
    };
    const client = createAgentClient({ spawn: () => proc, buildInit: () => ({ type: 'init', projectRoot: 'C:\\x', env: {}, secrets: {}, permissions: { readFiles: true, writeFiles: true } }), log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }, secrets: () => [] });
    const done = client.run({ runId: 'r1', messages: [{ role: 'user', content: 'x' }], private: true, access: { level: 2, folders: ['C:\\a'] } }, () => undefined);
    await new Promise((r) => setTimeout(r, 0));
    onMsg({ type: 'ready' });
    await new Promise((r) => setTimeout(r, 0));
    expect(sent.find((m) => m.type === 'run').access).toEqual({ level: 2, folders: ['C:\\a'] });
    client.setAccess({ level: 1, folders: [] });
    expect(sent.at(-1)).toEqual({ type: 'access', level: 1, folders: [] });
    onMsg({ type: 'event', runId: 'r1', event: { type: 'finish' } });
    await done;
  });
});

describe('access service: the level change is announced and the run access is exposed', () => {
  function make(isStopped = false) {
    const changes: [number, number, string][] = [];
    const svc = createAccessService({
      store: { getRaw: async () => undefined, setRaw: async () => undefined },
      actionLog: { append: vi.fn() },
      zones: () => ({ sandbox: p.sandbox, protectedPaths: [], systemDirs: [] }),
      profileDir: p.root,
      isStopped: () => isStopped,
      now: () => t,
      onChange: () => undefined,
      onLevelChange: (from, to, source) => void changes.push([from, to, source]),
      log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });
    return { svc, changes };
  }
  let t = 1_000_000;

  it('runAccess() is level 1 with no folders until level 2 is on; reset() brings it back', async () => {
    const { svc, changes } = make();
    await svc.load();
    await svc.addFolder(p.outside, 'user');
    expect(svc.runAccess()).toEqual({ level: 1, folders: [] });
    await svc.requestEnable(2);
    t += 2000;
    expect(await svc.confirmEnable(2)).toEqual({ ok: true });
    expect(svc.runAccess()).toEqual({ level: 2, folders: [p.outside] });
    expect(changes).toEqual([[1, 2, 'user']]);
    await svc.reset('kill');
    expect(svc.runAccess()).toEqual({ level: 1, folders: [] });
    expect(changes.at(-1)).toEqual([2, 1, 'kill']);
  });
});

describe('approvals: a level change closes the waiting writes outside the sandbox', () => {
  let store: ApprovalStore;
  beforeEach(async () => void (store = await openApprovalStore({ url: ':memory:' })));
  afterEach(async () => store.close());

  it('declines only the requests outside the sandbox, as declined, and tells the agent', async () => {
    const decisions: any[] = [];
    const journal: any[] = [];
    let n = 0;
    const svc = createApprovalService({
      store,
      actionLog: { append: (e) => void journal.push(e) },
      agent: { decideApproval: (m) => void decisions.push(m) },
      buildPreview: (tool, args): ApprovalPreview => {
        const outside = String((args as any).path).startsWith('C:\\chosen');
        return { title: 'Записать файл', tool, path: String((args as any).path), ...(outside ? { outsideSandbox: true } : {}), mode: 'create', bytes: 1, contentPreview: 'x', truncated: false, allowable: true };
      },
      ui: { update: vi.fn(), show: vi.fn(), notifyUser: vi.fn() },
      notice: vi.fn(),
      now: () => 1_000_000,
      newId: () => `id${++n}`,
      log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });
    await svc.request({ runId: 'r1', private: true, toolCallId: 'c1', tool: 'write_file', args: { path: 'C:\\chosen\\a.txt', content: 'x' } });
    await svc.request({ runId: 'r1', private: true, toolCallId: 'c2', tool: 'write_file', args: { path: 'C:\\sandbox\\b.txt', content: 'x' } });
    expect(await svc.closeOutsideSandbox('level_changed')).toBe(1);
    expect(svc.snapshot().views.map((v) => v.preview.path)).toEqual(['C:\\sandbox\\b.txt']);
    expect(decisions).toHaveLength(1);
    expect(decisions[0]).toMatchObject({ toolCallId: 'c1', decision: 'decline' });
    expect((await store.get('id1'))?.status).toBe('declined');
    expect(journal.find((j) => j.decision === 'declined')).toBeTruthy();
  });

  it('the hash of the request is bound to the real path shown in the window', async () => {
    const { hashToolArgs, bindRealPath } = await import('../src/security/approval-hash.js');
    const rows: string[] = [];
    const svc = createApprovalService({
      store,
      actionLog: { append: vi.fn() },
      agent: { decideApproval: vi.fn() },
      buildPreview: (tool): ApprovalPreview => ({ title: 'Записать файл', tool, path: 'C:\\real\\a.txt', allowable: true }),
      ui: { update: vi.fn(), show: vi.fn(), notifyUser: vi.fn() },
      notice: vi.fn(),
      now: () => 1_000_000,
      newId: () => 'idh',
      log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });
    const args = { path: 'link\\a.txt', content: 'x' };
    await svc.request({ runId: 'r1', private: false, toolCallId: 'c1', tool: 'write_file', args });
    rows.push((await store.get('idh'))!.argsHash);
    expect(rows[0]).toBe(hashToolArgs('write_file', bindRealPath('write_file', args, 'C:\\real\\a.txt')));
  });
});
