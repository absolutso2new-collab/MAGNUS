import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MemoryError, openMemoryStore, type MemoryStore } from '../src/app/main/memory-store.js';
import { MEMORY_MAX_ENTRIES, MEMORY_MAX_TEXT } from '../src/app/shared/memory.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

// M1: the storage of the memory in data\state.db. Every write goes through the filter and the limits, here and nowhere else.

let p: TmpProject;
let store: MemoryStore;
let secrets: string[] = [];
const url = () => `file:${join(p.root, 'state.db').split(String.fromCharCode(92)).join('/')}`;
let clock = 1_000;

beforeEach(async () => {
  p = makeTmpProject();
  secrets = [];
  clock = 1_000;
  store = await openMemoryStore({ url: url(), secrets: () => secrets, now: () => ++clock });
});
afterEach(async () => {
  await store.close();
  try {
    p.cleanup();
  } catch {
    // libsql keeps the file handle until garbage collection on Windows
  }
});

describe('add, list, change, delete', () => {
  it('a new note is not visible to the cloud, remembers where it came from and when', async () => {
    const e = await store.add({ text: 'Отвечай коротко.', source: 'manual' });
    expect(e).toMatchObject({ id: 1, text: 'Отвечай коротко.', source: 'manual', cloudOk: false });
    expect(e.created).toBe(e.updated);
    expect(await store.list()).toEqual([e]);
  });

  it('the list is newest-changed first', async () => {
    const a = await store.add({ text: 'первая', source: 'manual' });
    const b = await store.add({ text: 'вторая', source: 'message' });
    expect((await store.list()).map((x) => x.id)).toEqual([b.id, a.id]);
    await store.update(a.id, { text: 'первая, правка' });
    expect((await store.list()).map((x) => x.id)).toEqual([a.id, b.id]);
  });

  it('changing the text or the cloud flag keeps the rest and moves "updated"', async () => {
    const a = await store.add({ text: 'заметка', source: 'manual' });
    const b = await store.update(a.id, { cloudOk: true });
    expect(b).toMatchObject({ id: a.id, text: 'заметка', cloudOk: true, source: 'manual', created: a.created });
    expect(b.updated).toBeGreaterThan(a.updated);
    const c = await store.update(a.id, { text: 'новый текст' });
    expect(c).toMatchObject({ text: 'новый текст', cloudOk: true });
  });

  it('an unknown id is refused for a change and for a delete', async () => {
    await expect(store.update(99, { text: 'x' })).rejects.toMatchObject({ code: 'not_found' });
    await expect(store.remove(99)).rejects.toMatchObject({ code: 'not_found' });
  });

  it('delete removes one note, clear removes all, the count follows', async () => {
    const a = await store.add({ text: 'раз', source: 'manual' });
    await store.add({ text: 'два', source: 'manual' });
    await store.remove(a.id);
    expect((await store.list()).map((x) => x.text)).toEqual(['два']);
    expect(await store.count()).toBe(1);
    await store.clear();
    expect(await store.list()).toEqual([]);
    expect(await store.count()).toBe(0);
  });

  it('survives a reopen', async () => {
    await store.add({ text: 'останется', source: 'manual', cloudOk: true });
    await store.close();
    store = await openMemoryStore({ url: url(), secrets: () => secrets });
    expect((await store.list()).map((x) => [x.text, x.cloudOk])).toEqual([['останется', true]]);
  });
});

describe('what is refused', () => {
  it('a key-like text and a known secret, on add and on change; the stored note stays as it was', async () => {
    secrets = ['super-secret-value-1'];
    await expect(store.add({ text: 'password: hunter2hunter2', source: 'manual' })).rejects.toMatchObject({ code: 'refused' });
    await expect(store.add({ text: 'вот super-secret-value-1 тут', source: 'manual' })).rejects.toMatchObject({ code: 'refused' });
    const a = await store.add({ text: 'нормальная', source: 'manual' });
    await expect(store.update(a.id, { text: 'Bearer abcdef1234567890abcdef' })).rejects.toMatchObject({ code: 'refused' });
    expect((await store.list())[0]!.text).toBe('нормальная');
    expect(await store.count()).toBe(1);
  });

  it('the refusal says why in words and never repeats the text', async () => {
    const err = await store.add({ text: 'api_key=ab12cd34ef56gh', source: 'manual' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MemoryError);
    expect((err as MemoryError).message).toMatch(/ключ, токен или пароль/);
    expect((err as Error).message + String((err as Error).stack)).not.toContain('ab12cd34ef56gh');
  });

  it('too long, empty', async () => {
    await expect(store.add({ text: 'я'.repeat(MEMORY_MAX_TEXT + 1), source: 'manual' })).rejects.toMatchObject({ code: 'refused' });
    await expect(store.add({ text: '  ', source: 'manual' })).rejects.toMatchObject({ code: 'refused' });
  });

  it(`the ${MEMORY_MAX_ENTRIES + 1}st note is refused, and a place frees up after a delete`, async () => {
    // the hundred notes go in with one batch straight into the table (a hundred separate writes through the store were slow on a loaded machine)
    const { createClient } = await import('@libsql/client');
    const db = createClient({ url: url() });
    await db.batch(Array.from({ length: MEMORY_MAX_ENTRIES }, (_, i) => ({ sql: 'INSERT INTO memory (created, updated, text, source, cloud_ok) VALUES (?, ?, ?, ?, 0)', args: [1, 1, `запись ${i}`, 'manual'] })));
    db.close();
    await expect(store.add({ text: 'лишняя', source: 'manual' })).rejects.toMatchObject({ code: 'full' });
    expect(await store.count()).toBe(MEMORY_MAX_ENTRIES);
    await store.remove(1);
    await expect(store.add({ text: 'теперь можно', source: 'manual' })).resolves.toMatchObject({ text: 'теперь можно' });
  });

  it('a source that is not "manual" or "message" is refused', async () => {
    await expect(store.add({ text: 'x', source: 'agent' as never })).rejects.toMatchObject({ code: 'refused' });
  });

  it('a hostile text is only text: quotes, SQL and markup are stored as they are and read back as they are', async () => {
    const text = `x'); DROP TABLE memory; -- <script>alert(1)</script>`;
    const e = await store.add({ text, source: 'manual' });
    expect((await store.list())[0]!.text).toBe(text);
    expect(e.text).toBe(text);
    expect(await store.count()).toBe(1);
  });
});

describe('deleting really removes the text from the files', () => {
  it('after delete and after clear the text is not in state.db or its journal files', async () => {
    const marker = 'УНИКАЛЬНАЯМЕТКАЗАМЕТКИ';
    const a = await store.add({ text: `личное ${marker} конец`, source: 'manual' });
    const b = await store.add({ text: `второе ${marker}2`, source: 'manual' });
    const files = () => readdirSync(p.root).filter((f) => f.startsWith('state.db'));
    const holds = (m: string) => files().some((f) => readFileSync(join(p.root, f)).includes(Buffer.from(m, 'utf8')));
    expect(holds(marker)).toBe(true); // the check itself works
    await store.remove(a.id);
    expect(holds(`${marker} конец`)).toBe(false);
    await store.clear();
    expect(holds(`${marker}2`)).toBe(false);
    expect(b.id).toBeGreaterThan(0);
  });
});
