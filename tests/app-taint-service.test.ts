import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createChatService } from '../src/app/main/chat-service.js';
import type { AgentClient } from '../src/app/main/agent-client.js';
import { openHistoryStore, type HistoryStore } from '../src/app/main/history-store.js';
import { createTaintService } from '../src/app/main/taint-service.js';
import type { AgentEvent, AgentRunRequest } from '../src/app/shared/agent-protocol.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

// Audit M5: main keeps the list of marked files; only the owner (the access window) can clear a mark.

let stored: Map<string, string>;
let journal: any[];
let failSave: boolean;
const mk = () =>
  createTaintService({
    store: {
      getRaw: async (k) => stored.get(k),
      setRaw: async (k, v) => {
        if (failSave) throw new Error('SQLITE_BUSY');
        stored.set(k, v);
      },
    },
    actionLog: { append: (e) => void journal.push(e) },
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  });
beforeEach(() => {
  stored = new Map();
  journal = [];
  failSave = false;
});

describe('taint service', () => {
  it('add keeps a lower-case absolute path once, and the list survives a restart', async () => {
    const a = mk();
    await a.load();
    await a.add('C:\\MAGNUS\\Sandbox\\Summary.txt');
    await a.add('c:\\magnus\\sandbox\\summary.txt');
    expect(a.list()).toEqual(['c:\\magnus\\sandbox\\summary.txt']);
    const b = mk();
    await b.load();
    expect(b.list()).toEqual(['c:\\magnus\\sandbox\\summary.txt']);
  });

  it('clear removes the mark, saves it and writes the journal with the source', async () => {
    const a = mk();
    await a.load();
    await a.add('C:\\x\\a.txt');
    await a.clear('C:\\X\\A.TXT', 'user');
    expect(a.list()).toEqual([]);
    expect(journal.at(-1)).toMatchObject({ tool: 'setting:tainted_files', args: { action: 'clear', source: 'user' } });
    const b = mk();
    await b.load();
    expect(b.list()).toEqual([]);
  });

  it('a mark is kept in memory even when it cannot be saved (fail closed), and the error is reported', async () => {
    const a = mk();
    await a.load();
    failSave = true;
    await expect(a.add('C:\\x\\a.txt')).rejects.toThrow('SQLITE_BUSY');
    expect(a.list()).toEqual(['c:\\x\\a.txt']);
  });

  it('a damaged saved value gives an empty list and does not throw', async () => {
    stored.set('tainted_files', '{{{');
    const a = mk();
    await a.load();
    expect(a.list()).toEqual([]);
  });

  it('only strings are taken from the saved value', async () => {
    stored.set('tainted_files', JSON.stringify(['C:\\x\\a.txt', 5, null, { a: 1 }]));
    const a = mk();
    await a.load();
    expect(a.list()).toEqual(['c:\\x\\a.txt']);
  });
});

describe('chat service: marks go to the agent with every run and come back from it', () => {
  let p: TmpProject;
  let store: HistoryStore;
  beforeEach(async () => {
    p = makeTmpProject();
    store = await openHistoryStore({ url: `file:${join(p.root, 'state.db').replace(/\\/g, '/')}`, secrets: () => [] });
  });
  afterEach(async () => {
    await store.close();
    try {
      p.cleanup();
    } catch {
      // libsql keeps file handles on Windows
    }
  });

  it('a tainted_file event is stored, and the next request carries the list', async () => {
    const taint = mk();
    await taint.load();
    const runs: { req: AgentRunRequest; onEvent: (e: AgentEvent) => void; finish: () => void }[] = [];
    const agent: AgentClient = { run: vi.fn((req, onEvent) => new Promise<void>((resolve) => runs.push({ req, onEvent, finish: resolve }))), abort: vi.fn(), decideApproval: vi.fn() };
    let n = 0;
    const service = createChatService({ store, agent, emit: () => undefined, setState: () => undefined, newRunId: () => `run${++n}`, log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }, taint });
    await service.send({ text: 'раз', private: true });
    expect(runs[0]!.req.tainted).toEqual([]);
    runs[0]!.onEvent({ type: 'tainted_file', path: 'C:\\MAGNUS\\sandbox\\summary.txt' });
    runs[0]!.onEvent({ type: 'text', text: 'ok' });
    runs[0]!.onEvent({ type: 'finish' });
    runs[0]!.finish();
    await service.whenIdle();
    expect(taint.list()).toEqual(['c:\\magnus\\sandbox\\summary.txt']);
    await service.send({ text: 'два', private: false });
    expect(runs[1]!.req.tainted).toEqual(['c:\\magnus\\sandbox\\summary.txt']);
    runs[1]!.onEvent({ type: 'finish' });
    runs[1]!.finish();
    await service.whenIdle();
  });

  it('once the owner clears the mark, the next request no longer carries it', async () => {
    const taint = mk();
    await taint.load();
    await taint.add('C:\\x\\a.txt');
    await taint.clear('C:\\x\\a.txt', 'user');
    const runs: { req: AgentRunRequest; onEvent: (e: AgentEvent) => void; finish: () => void }[] = [];
    const agent: AgentClient = { run: vi.fn((req, onEvent) => new Promise<void>((resolve) => runs.push({ req, onEvent, finish: resolve }))), abort: vi.fn(), decideApproval: vi.fn() };
    const service = createChatService({ store, agent, emit: () => undefined, setState: () => undefined, newRunId: () => 'r1', log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }, taint });
    await service.send({ text: 'x', private: false });
    expect(runs[0]!.req.tainted).toEqual([]);
    runs[0]!.onEvent({ type: 'finish' });
    runs[0]!.finish();
    await service.whenIdle();
  });
});
