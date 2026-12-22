import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openHistoryStore, type HistoryStore } from '../src/app/main/history-store.js';
import { createMemoryService, type MemoryService } from '../src/app/main/memory-service.js';
import { openMemoryStore, type MemoryStore } from '../src/app/main/memory-store.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

// M4: "Запомнить" on a message. Only the owner's own, non-private messages can become a note; the owner sees and may edit the text.

let p: TmpProject;
let history: HistoryStore;
let memStore: MemoryStore;
let memory: MemoryService;
let stopped = false;
const audit = vi.fn();
const url = () => `file:${join(p.root, 'state.db').split(String.fromCharCode(92)).join('/')}`;

beforeEach(async () => {
  p = makeTmpProject();
  stopped = false;
  audit.mockClear();
  history = await openHistoryStore({ url: url(), secrets: () => [] });
  memStore = await openMemoryStore({ url: url(), secrets: () => [] });
  memory = createMemoryService({ store: memStore, isStopped: () => stopped, actionLog: { append: audit }, log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }, messages: history });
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

const user = (text: string, over: Partial<{ private: boolean; status: 'ok' | 'stopped' | 'error' }> = {}) => history.add({ role: 'user', text, private: false, status: 'ok', ...over });

describe('a message the owner wrote', () => {
  it('becomes a note after the owner confirms the text; the source says "из сообщения", the cloud flag is off', async () => {
    const m = await user('Я работаю по вечерам, отвечай коротко.');
    const e = await memory.addFromMessage({ messageId: m.id, text: m.text });
    expect(e).toMatchObject({ text: 'Я работаю по вечерам, отвечай коротко.', source: 'message', cloudOk: false });
    expect(audit.mock.calls[0]![0]).toMatchObject({ tool: 'setting:memory_add', args: { source: 'message', cloudOk: false } });
  });

  it('the owner may edit the text before it is saved: what is stored is what the owner confirmed, not the original', async () => {
    const m = await user('Длинное сообщение с лишним. Но важное: отвечай коротко. И ещё лишнее.');
    const e = await memory.addFromMessage({ messageId: m.id, text: 'отвечай коротко' });
    expect(e.text).toBe('отвечай коротко');
    expect((await memStore.list()).map((x) => x.text)).toEqual(['отвечай коротко']);
  });

  it('can be marked for the cloud right away; the flag is the owner\'s choice', async () => {
    const m = await user('общее правило');
    expect((await memory.addFromMessage({ messageId: m.id, text: m.text, cloudOk: true })).cloudOk).toBe(true);
  });
});

describe('what cannot be remembered', () => {
  it('a private message, even with a text typed by hand (the id decides)', async () => {
    const m = await user('ТАЙНЫЙ вопрос', { private: true });
    await expect(memory.addFromMessage({ messageId: m.id, text: 'безобидный текст' })).rejects.toThrow(/Приватные сообщения/);
    await expect(memory.addFromMessage({ messageId: m.id, text: m.text })).rejects.toThrow(/Приватные сообщения/);
    expect(await memStore.count()).toBe(0);
  });

  it('a message that became private later (the run read outside the sandbox)', async () => {
    const m = await user('вопрос, который потом оказался приватным');
    await history.markPrivate(m.id);
    await expect(memory.addFromMessage({ messageId: m.id, text: 'x' })).rejects.toThrow(/Приватные сообщения/);
    expect(await memStore.count()).toBe(0);
  });

  it('an answer of a model, a notice of the app (results of tools and files are never messages of the owner)', async () => {
    const a = await history.add({ role: 'assistant', text: 'ответ модели с содержимым файла', private: false, status: 'ok' });
    const n = await history.add({ role: 'system', text: 'уведомление', private: false, status: 'ok' });
    for (const m of [a, n]) await expect(memory.addFromMessage({ messageId: m.id, text: 'x' })).rejects.toThrow(/только ваши сообщения/);
    expect(await memStore.count()).toBe(0);
  });

  it('a message that does not exist', async () => {
    await expect(memory.addFromMessage({ messageId: 999, text: 'x' })).rejects.toThrow(/не найдено/);
  });

  it('a key-like text, with the same refusal as everywhere (the filter is in the store)', async () => {
    const m = await user('мой пароль: hunter2hunter2');
    await expect(memory.addFromMessage({ messageId: m.id, text: m.text })).rejects.toThrow(/ключ, токен или пароль/);
    expect(await memStore.count()).toBe(0);
  });

  it('while the app is stopped', async () => {
    const m = await user('вопрос');
    stopped = true;
    await expect(memory.addFromMessage({ messageId: m.id, text: m.text })).rejects.toThrow(/остановлено/);
  });

  it('every refusal is written to the audit log as denied, without the text', async () => {
    const m = await user('СЕКРЕТНЫЙ вопрос', { private: true });
    await expect(memory.addFromMessage({ messageId: m.id, text: 'СЕКРЕТНЫЙ вопрос' })).rejects.toBeTruthy();
    const entry = audit.mock.calls.at(-1)![0] as { decision: string; args: unknown };
    expect(entry.decision).toBe('denied');
    expect(JSON.stringify(entry)).not.toContain('СЕКРЕТНЫЙ');
  });
});

describe('the history store', () => {
  it('finds one message by id, with its flags', async () => {
    const m = await user('найди меня', { private: true });
    expect(await history.get(m.id)).toMatchObject({ id: m.id, role: 'user', private: true, text: 'найди меня' });
    expect(await history.get(12345)).toBeUndefined();
  });
});
