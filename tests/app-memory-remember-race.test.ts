import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentClient } from '../src/app/main/agent-client.js';
import { createChatService } from '../src/app/main/chat-service.js';
import { openHistoryStore, type HistoryStore } from '../src/app/main/history-store.js';
import { createMemoryService, type MemoryService } from '../src/app/main/memory-service.js';
import { openMemoryStore, type MemoryStore } from '../src/app/main/memory-store.js';
import type { AgentEvent, AgentRunRequest } from '../src/app/shared/agent-protocol.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

// Audit finding 3: "Запомнить" and the privacy mark of a run that reads outside the sandbox.

let p: TmpProject;
let history: HistoryStore;
let memStore: MemoryStore;
let memory: MemoryService;
let running = false;
const audit = vi.fn();
const url = () => `file:${join(p.root, 'state.db').split(String.fromCharCode(92)).join('/')}`;

beforeEach(async () => {
  p = makeTmpProject();
  running = false;
  audit.mockClear();
  history = await openHistoryStore({ url: url(), secrets: () => [] });
  memStore = await openMemoryStore({ url: url(), secrets: () => [] });
  memory = createMemoryService({ store: memStore, isStopped: () => false, isRunning: () => running, actionLog: { append: audit }, log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }, messages: history });
});
afterEach(async () => {
  await history.close();
  await memStore.close();
  try {
    p.cleanup();
  } catch {
    // libsql keeps the file handle until garbage collection on Windows
  }
});

const user = (text: string) => history.add({ role: 'user', text, private: false, status: 'ok' });

describe('while a request is running', () => {
  it('"Запомнить" is refused: the question may still be marked private by that run', async () => {
    const m = await user('вопрос идущего запуска');
    running = true;
    await expect(memory.addFromMessage({ messageId: m.id, text: m.text })).rejects.toThrow(/Дождитесь окончания запроса/);
    expect(await memStore.count()).toBe(0);
    expect(audit.mock.calls.at(-1)![0]).toMatchObject({ decision: 'denied' });
    running = false;
    await expect(memory.addFromMessage({ messageId: m.id, text: m.text })).resolves.toMatchObject({ source: 'message' });
  });
});

describe('the text must come from the message', () => {
  it('a part of the message (also an edited start or a cut-down version) is accepted', async () => {
    const m = await user('Длинное сообщение. Важное: отвечай коротко. И ещё хвост.');
    await expect(memory.addFromMessage({ messageId: m.id, text: 'отвечай коротко' })).resolves.toBeDefined();
    await expect(memory.addFromMessage({ messageId: m.id, text: `  ${m.text}  ` })).resolves.toBeDefined();
  });

  it('a text that is not in the message is refused, with the way to a note of your own words; nothing is stored', async () => {
    const m = await user('обычное сообщение');
    await expect(memory.addFromMessage({ messageId: m.id, text: 'совсем другой текст, которого не было' })).rejects.toThrow(/частью этого сообщения/);
    expect(await memStore.count()).toBe(0);
    expect(JSON.stringify(audit.mock.calls)).not.toContain('совсем другой');
  });

  it('an empty text is refused before anything else', async () => {
    const m = await user('сообщение');
    await expect(memory.addFromMessage({ messageId: m.id, text: '   ' })).rejects.toThrow();
  });
});

describe('a mark that arrives late', () => {
  function build() {
    const sent: AgentRunRequest[] = [];
    const client: AgentClient = {
      run: vi.fn(async (req: AgentRunRequest, onEvent: (e: AgentEvent) => void) => {
        sent.push(req);
        onEvent({ type: 'text', text: 'ответ' });
        onEvent({ type: 'finish' });
      }),
      abort: vi.fn(),
      decideApproval: vi.fn(),
    };
    const service = createChatService({
      store: history,
      agent: client,
      emit: () => undefined,
      setState: () => undefined,
      newRunId: () => 'run1',
      log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      memory: { forRun: (o) => memory.forRun(o), onMessagePrivate: (id) => memory.onMessagePrivate(id) },
    });
    return { service };
  }

  it('takes the cloud mark off the notes made from that question: the cloud no longer sees them', async () => {
    const { service } = build();
    await service.send({ text: 'Прочитай C:\\Users\\me\\secret.txt и запомни мои правила', private: false });
    await service.whenIdle();
    const q = (await history.list({ limit: 5 })).find((m) => m.role === 'user')!;
    const note = await memory.addFromMessage({ messageId: q.id, text: 'запомни мои правила', cloudOk: true });
    expect(await memory.forRun({ private: false })).toEqual(['запомни мои правила']);
    // the run reported its read outside the sandbox after it was over
    (service as unknown as { lateEvent(runId: string, e: AgentEvent): void }).lateEvent('run1', { type: 'outside_read' });
    await vi.waitFor(async () => expect((await memStore.get(note.id))!.cloudOk).toBe(false));
    expect(await memory.forRun({ private: false })).toEqual([]);
    expect(await memory.forRun({ private: true })).toEqual(['запомни мои правила']); // the note is not lost, only hidden from the cloud
    expect(audit.mock.calls.some((c) => (c[0] as { tool: string }).tool === 'setting:memory_update')).toBe(true);
  });

  it('notes of other messages and notes written by hand keep their mark', async () => {
    const { service } = build();
    await service.send({ text: 'первый вопрос', private: false });
    await service.whenIdle();
    const q = (await history.list({ limit: 5 })).find((m) => m.role === 'user')!;
    const other = await user('другое сообщение');
    const a = await memory.addFromMessage({ messageId: other.id, text: 'другое сообщение', cloudOk: true });
    const b = await memory.add({ text: 'от руки', cloudOk: true });
    await memory.addFromMessage({ messageId: q.id, text: 'первый вопрос', cloudOk: true });
    (service as unknown as { lateEvent(runId: string, e: AgentEvent): void }).lateEvent('run1', { type: 'outside_read' });
    await vi.waitFor(async () => expect((await memory.forRun({ private: false })).sort()).toEqual(['другое сообщение', 'от руки']));
    expect((await memStore.get(a.id))!.cloudOk).toBe(true);
    expect((await memStore.get(b.id))!.cloudOk).toBe(true);
  });
});
