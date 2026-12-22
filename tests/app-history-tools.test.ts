import { join } from 'node:path';
import { createClient } from '@libsql/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openHistoryStore, type HistoryStore } from '../src/app/main/history-store.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

let p: TmpProject;
let store: HistoryStore;
const url = () => `file:${join(p.root, 'data', 'state.db').replace(/\\/g, '/')}`;
const SECRET = 'AIzaSyD-FAKE-gemini-key-1234567890abcdef';
const open = () => openHistoryStore({ url: url(), secrets: () => [SECRET] });

beforeEach(async () => {
  p = makeTmpProject();
  store = await open();
});
afterEach(async () => {
  await store.close();
  try {
    p.cleanup();
  } catch {
    // libsql keeps the file handle until garbage collection on Windows
  }
});

describe('the tools note of an answer', () => {
  it('is saved and returned, also after a restart', async () => {
    await store.add({ role: 'assistant', text: 'готово', private: false, status: 'ok', tools: [{ tool: 'read_file', status: 'ok' }, { tool: 'write_file', status: 'not_run' }] });
    await store.close();
    store = await open();
    const [m] = await store.list({ limit: 5 });
    expect(m!.tools).toEqual([{ tool: 'read_file', status: 'ok' }, { tool: 'write_file', status: 'not_run' }]);
  });

  it('"no tools were called" ([]) is different from "no data" (undefined)', async () => {
    await store.add({ role: 'assistant', text: 'просто текст', private: false, status: 'ok', tools: [] });
    await store.add({ role: 'assistant', text: 'старое сообщение', private: false, status: 'ok' });
    const [a, b] = await store.list({ limit: 5 });
    expect(a!.tools).toEqual([]);
    expect(b!.tools).toBeUndefined();
    expect('tools' in b!).toBe(false);
  });

  it('the value returned by add() is the same as the one read back', async () => {
    const added = await store.add({ role: 'assistant', text: 'x', private: false, status: 'ok', tools: [{ tool: 'read_file', status: 'error' }] });
    const [read] = await store.list({ limit: 1 });
    expect(added.tools).toEqual(read!.tools);
  });

  it('a database made before this column existed is upgraded; its old messages say "no data", not "no tools"', async () => {
    await store.close();
    const raw = createClient({ url: url() });
    await raw.execute('DROP TABLE messages');
    await raw.execute(`CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, role TEXT NOT NULL, text TEXT NOT NULL, private INTEGER NOT NULL, status TEXT NOT NULL, provider TEXT, model TEXT, fallbacks TEXT)`);
    await raw.execute({ sql: 'INSERT INTO messages (ts, role, text, private, status) VALUES (1, ?, ?, 0, ?)', args: ['assistant', 'из прошлой версии', 'ok'] });
    raw.close();
    store = await open();
    const [old] = await store.list({ limit: 5 });
    expect(old!.text).toBe('из прошлой версии');
    expect(old!.tools).toBeUndefined();
    await store.add({ role: 'assistant', text: 'новое', private: false, status: 'ok', tools: [] });
    expect((await store.list({ limit: 5 })).map((m) => m.tools)).toEqual([undefined, []]);
  });

  it('opening an already upgraded database again does not fail', async () => {
    await store.close();
    store = await open();
    store = await (async () => {
      await store.close();
      return open();
    })();
    await expect(store.add({ role: 'assistant', text: 'x', private: false, status: 'ok', tools: [] })).resolves.toBeDefined();
  });

  it('a secret inside a tool name never reaches the disk', async () => {
    await store.add({ role: 'assistant', text: 'x', private: false, status: 'ok', tools: [{ tool: `bad_${SECRET}`, status: 'error' }] });
    const [m] = await store.list({ limit: 1 });
    expect(JSON.stringify(m)).not.toContain(SECRET);
  });

  it('a damaged tools column is read as "no data", not as a crash', async () => {
    await store.close();
    const raw = createClient({ url: url() });
    await raw.execute({ sql: 'INSERT INTO messages (ts, role, text, private, status, tools) VALUES (1, ?, ?, 0, ?, ?)', args: ['assistant', 'x', 'ok', '{not json'] });
    raw.close();
    store = await open();
    const [m] = await store.list({ limit: 5 });
    expect(m!.tools).toBeUndefined();
  });
});
