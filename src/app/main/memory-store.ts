import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { checkMemoryText, MEMORY_REFUSAL_TEXT } from '../../security/memory-filter.js';
import { MEMORY_MAX_ENTRIES, type MemoryEntry, type MemorySource } from '../shared/memory.js';

export type MemoryErrorCode = 'refused' | 'full' | 'not_found';

/** A refusal with a text that is safe to show: it never contains the note or a part of it. */
export class MemoryError extends Error {
  constructor(
    readonly code: MemoryErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'MemoryError';
  }
}

export interface MemoryStore {
  /** Newest-changed first. */
  list(): Promise<MemoryEntry[]>;
  get(id: number): Promise<MemoryEntry | undefined>;
  count(): Promise<number>;
  add(input: { text: string; source: MemorySource; cloudOk?: boolean; messageId?: number; sourceUrl?: string }): Promise<MemoryEntry>;
  /** The question that a run later marked private: its notes lose the mark for the cloud. Returns the ids that changed. */
  clearCloudForMessage(messageId: number): Promise<number[]>;
  update(id: number, change: { text?: string; cloudOk?: boolean }): Promise<MemoryEntry>;
  remove(id: number): Promise<void>;
  clear(): Promise<void>;
  close(): Promise<void>;
}

const SOURCES: readonly string[] = ['manual', 'message', 'web'];

/**
 * The memory of the owner in the same local database as the chat (data\state.db). The only place that writes it:
 * every note passes the filter (keys, tokens, passwords, the secrets the app holds) and the limits here.
 * Deleted text is overwritten (secure_delete) and the journal is truncated, so it does not stay in the file.
 */
export async function openMemoryStore(opts: { url: string; secrets: () => readonly (string | undefined)[]; now?: () => number }): Promise<MemoryStore> {
  if (opts.url.startsWith('file:')) mkdirSync(path.dirname(decodeURI(opts.url.slice(5))), { recursive: true });
  const db = createClient({ url: opts.url });
  const now = opts.now ?? (() => Date.now());
  try {
    await db.execute('PRAGMA secure_delete = ON');
  } catch {
    // not fatal: the delete still removes the rows; the checkpoint below does the rest
  }
  await db.execute(`CREATE TABLE IF NOT EXISTS memory (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    created INTEGER NOT NULL,
    updated INTEGER NOT NULL,
    text TEXT NOT NULL,
    source TEXT NOT NULL,
    cloud_ok INTEGER NOT NULL DEFAULT 0
  )`);
  // notes made from a message remember which one (to take the cloud mark off if that message is marked private later)
  const cols = await db.execute('PRAGMA table_info(memory)');
  if (!cols.rows.some((c) => c['name'] === 'message_id')) await db.execute('ALTER TABLE memory ADD COLUMN message_id INTEGER');
  if (!cols.rows.some((c) => c['name'] === 'source_url')) await db.execute('ALTER TABLE memory ADD COLUMN source_url TEXT');

  const toEntry = (r: Record<string, unknown>): MemoryEntry => ({
    id: Number(r['id']),
    created: Number(r['created']),
    updated: Number(r['updated']),
    text: String(r['text']),
    source: r['source'] === 'message' ? 'message' : r['source'] === 'web' ? 'web' : 'manual',
    cloudOk: Number(r['cloud_ok']) === 1,
    ...(typeof r['source_url'] === 'string' && r['source_url'] !== '' ? { sourceUrl: r['source_url'] } : {}),
  });

  const checked = (text: string): string => {
    const r = checkMemoryText(text, opts.secrets());
    if (!r.ok) throw new MemoryError('refused', MEMORY_REFUSAL_TEXT[r.reason]);
    return r.text;
  };
  const scrubFiles = async () => {
    try {
      await db.execute('PRAGMA wal_checkpoint(TRUNCATE)');
    } catch {
      // the file may not use a journal
    }
  };

  const get = async (id: number): Promise<MemoryEntry | undefined> => {
    const res = await db.execute({ sql: 'SELECT * FROM memory WHERE id = ?', args: [id] });
    return res.rows[0] ? toEntry(res.rows[0] as unknown as Record<string, unknown>) : undefined;
  };
  const count = async (): Promise<number> => Number((await db.execute('SELECT COUNT(*) AS n FROM memory')).rows[0]?.['n'] ?? 0);

  return {
    async list() {
      const res = await db.execute('SELECT * FROM memory ORDER BY updated DESC, id DESC');
      return res.rows.map((r) => toEntry(r as unknown as Record<string, unknown>));
    },
    get,
    count,

    async add({ text, source, cloudOk, messageId, sourceUrl }) {
      if (!SOURCES.includes(source)) throw new MemoryError('refused', 'Неизвестный источник записи');
      const clean = checked(text);
      if ((await count()) >= MEMORY_MAX_ENTRIES) throw new MemoryError('full', `В памяти уже ${MEMORY_MAX_ENTRIES} записей. Удалите ненужные`);
      const ts = now();
      const res = await db.execute({ sql: 'INSERT INTO memory (created, updated, text, source, cloud_ok, message_id, source_url) VALUES (?, ?, ?, ?, ?, ?, ?)', args: [ts, ts, clean, source, cloudOk === true ? 1 : 0, messageId ?? null, sourceUrl ?? null] });
      return { id: Number(res.lastInsertRowid), created: ts, updated: ts, text: clean, source, cloudOk: cloudOk === true, ...(sourceUrl ? { sourceUrl } : {}) };
    },

    async update(id, change) {
      const before = await get(id);
      if (!before) throw new MemoryError('not_found', 'Такой записи нет');
      const text = change.text === undefined ? before.text : checked(change.text);
      const cloudOk = change.cloudOk === undefined ? before.cloudOk : change.cloudOk;
      const ts = Math.max(now(), before.updated + 1);
      await db.execute({ sql: 'UPDATE memory SET text = ?, cloud_ok = ?, updated = ? WHERE id = ?', args: [text, cloudOk ? 1 : 0, ts, id] });
      await scrubFiles(); // the old text of the note must not stay in the file
      return { ...before, text, cloudOk, updated: ts };
    },

    async clearCloudForMessage(messageId) {
      const res = await db.execute({ sql: 'SELECT id FROM memory WHERE message_id = ? AND cloud_ok = 1', args: [messageId] });
      const ids = res.rows.map((r) => Number(r['id']));
      if (ids.length > 0) await db.execute({ sql: 'UPDATE memory SET cloud_ok = 0 WHERE message_id = ?', args: [messageId] });
      return ids;
    },

    async remove(id) {
      if (!(await get(id))) throw new MemoryError('not_found', 'Такой записи нет');
      await db.execute({ sql: 'DELETE FROM memory WHERE id = ?', args: [id] });
      await scrubFiles();
    },

    async clear() {
      await db.execute('DELETE FROM memory');
      await scrubFiles();
    },

    async close() {
      db.close();
    },
  };
}
