import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openMemoryStore, type MemoryStore } from '../src/app/main/memory-store.js';
import { createMemoryService } from '../src/app/main/memory-service.js';
import { MEMORY_CONTEXT_CHARS, MEMORY_CONTEXT_ENTRIES, MEMORY_MAX_TEXT } from '../src/app/shared/memory.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

// M1: the rules around the store: the kill switch, the audit without text, and which notes a request may see.

let p: TmpProject;
let store: MemoryStore;
let stopped = false;
const audit = vi.fn();
const changes: unknown[] = [];

beforeEach(async () => {
  p = makeTmpProject();
  stopped = false;
  audit.mockClear();
  changes.length = 0;
  store = await openMemoryStore({ url: `file:${join(p.root, 'state.db').split(String.fromCharCode(92)).join('/')}`, secrets: () => [] });
});
afterEach(async () => {
  await store.close();
  try {
    p.cleanup();
  } catch {
    // libsql keeps the file handle until garbage collection on Windows
  }
});

const service = () => createMemoryService({ store, isStopped: () => stopped, actionLog: { append: audit }, log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }, onChange: (panel) => void changes.push(panel) });

describe('the notes a request may see', () => {
  it('a private (local) request sees all notes; a cloud-capable one only the notes the owner marked for the cloud', async () => {
    const s = service();
    await s.add({ text: 'только локально' });
    await s.add({ text: 'можно облаку', cloudOk: true });
    expect(await s.forRun({ private: true })).toEqual(['можно облаку', 'только локально']);
    expect(await s.forRun({ private: false })).toEqual(['можно облаку']);
  });

  it('with no notes, or none marked, a cloud request gets an empty list (nothing, not a header)', async () => {
    const s = service();
    expect(await s.forRun({ private: false })).toEqual([]);
    await s.add({ text: 'локальная' });
    expect(await s.forRun({ private: false })).toEqual([]);
  });

  it('an unmarked note never reaches a cloud request, whatever else is in the memory (a long list, an edit, a re-mark)', async () => {
    const s = service();
    for (let i = 0; i < 30; i++) await s.add({ text: `секретная заметка ${i}` });
    const shared = await s.add({ text: 'общая' });
    await s.update({ id: shared.id, cloudOk: true });
    await s.update({ id: shared.id, text: 'общая, правка' });
    const seen = await s.forRun({ private: false });
    expect(seen).toEqual(['общая, правка']);
    expect(JSON.stringify(seen)).not.toContain('секретная');
    // taking the mark away takes the note out again
    await s.update({ id: shared.id, cloudOk: false });
    expect(await s.forRun({ private: false })).toEqual([]);
  });

  it(`at most ${MEMORY_CONTEXT_ENTRIES} notes and ${MEMORY_CONTEXT_CHARS} characters go into a request, the newest first`, async () => {
    const s = service();
    for (let i = 0; i < 40; i++) await s.add({ text: `запись номер ${i}` });
    const few = await s.forRun({ private: true });
    expect(few).toHaveLength(MEMORY_CONTEXT_ENTRIES);
    expect(few[0]).toBe('запись номер 39');
    await store.clear();
    const long = 'я'.repeat(MEMORY_MAX_TEXT);
    for (let i = 0; i < 10; i++) await s.add({ text: `${i}${long.slice(1)}` });
    const some = await s.forRun({ private: true });
    expect(some.join('').length).toBeLessThanOrEqual(MEMORY_CONTEXT_CHARS);
    expect(some).toHaveLength(Math.floor(MEMORY_CONTEXT_CHARS / MEMORY_MAX_TEXT));
  });

  it('a store that cannot be read gives an empty list, not an error that stops the request', async () => {
    const s = service();
    await store.close();
    expect(await s.forRun({ private: true })).toEqual([]);
    store = await openMemoryStore({ url: `file:${join(p.root, 'state.db').split(String.fromCharCode(92)).join('/')}`, secrets: () => [] });
  });
});

describe('the kill switch', () => {
  it('while the app is stopped nothing is added, changed or deleted; reading is still possible', async () => {
    const s = service();
    const a = await s.add({ text: 'до остановки' });
    stopped = true;
    await expect(s.add({ text: 'во время остановки' })).rejects.toThrow(/остановлено/);
    await expect(s.update({ id: a.id, text: 'правка' })).rejects.toThrow(/остановлено/);
    await expect(s.remove(a.id)).rejects.toThrow(/остановлено/);
    await expect(s.clear()).rejects.toThrow(/остановлено/);
    expect((await s.panel()).entries.map((e) => e.text)).toEqual(['до остановки']);
    stopped = false;
    await expect(s.remove(a.id)).resolves.toBeDefined();
  });
});

describe('the audit log never holds the text', () => {
  it('add, change, delete and clear are logged with ids, lengths and flags only; a refusal is logged as denied', async () => {
    const s = service();
    const a = await s.add({ text: 'моё личное дело', cloudOk: true });
    await s.update({ id: a.id, text: 'другое личное дело' });
    await s.remove(a.id);
    await s.add({ text: 'ещё одна' });
    await s.clear();
    await expect(s.add({ text: 'password: hunter2hunter2' })).rejects.toThrow(/ключ, токен или пароль/);
    const entries = audit.mock.calls.map((c) => c[0] as { tool: string; decision: string; args: Record<string, unknown>; result: string });
    expect(entries.map((e) => e.tool)).toEqual(['setting:memory_add', 'setting:memory_update', 'setting:memory_delete', 'setting:memory_add', 'setting:memory_clear', 'setting:memory_add']);
    expect(entries.map((e) => e.decision)).toEqual(['auto', 'auto', 'auto', 'auto', 'auto', 'denied']);
    const all = JSON.stringify(entries);
    for (const secret of ['личное', 'дело', 'hunter2', 'ещё одна']) expect(all).not.toContain(secret);
    expect(entries[0]!.args).toMatchObject({ id: a.id, length: 'моё личное дело'.length, cloudOk: true, source: 'manual' });
  });
});

describe('the panel', () => {
  it('shows the notes, the count, the limits and the weight, and tells the window after every change', async () => {
    const s = service();
    await s.add({ text: 'раз' });
    const a = await s.add({ text: 'два' });
    await s.remove(a.id);
    const panel = await s.panel();
    expect(panel).toMatchObject({ count: 1, maxEntries: 100, maxText: 500, chars: 3 });
    expect(panel.entries.map((e) => e.text)).toEqual(['раз']);
    expect(changes).toHaveLength(3);
  });

  it('"delete all" is one call and the memory is empty after it', async () => {
    const s = service();
    await s.add({ text: 'раз' });
    await s.add({ text: 'два' });
    const panel = await s.clear();
    expect(panel.count).toBe(0);
    expect(await store.list()).toEqual([]);
  });

  it('a refusal reaches the window as a readable text, not as an internal error', async () => {
    const s = service();
    await expect(s.add({ text: '' })).rejects.toThrow('Текст пустой');
    await expect(s.update({ id: 99, text: 'x' })).rejects.toThrow('Такой записи нет');
  });
});
