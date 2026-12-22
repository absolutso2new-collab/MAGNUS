import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { createClient } from '@libsql/client';
import type { ActionLog } from '../../security/action-log.js';

export interface SettingsStore {
  /** Private mode: ON at the first start, then the last saved state. Any problem reading it means ON. */
  getPrivate(): Promise<boolean>;
  setPrivate(value: boolean): Promise<void>;
  /** Raw stored text of a key (undefined if missing). Used by the permissions, which validate it themselves. */
  getRaw(key: string): Promise<string | undefined>;
  /** Writes a raw value (also used by tests to simulate damage). */
  setRaw(key: string, value: string): Promise<void>;
  close(): Promise<void>;
}

const PRIVATE_KEY = 'private_mode';

/** Small key-value settings in the same local database file as the chat history (data\state.db). */
export async function openSettingsStore(opts: { url: string; actionLog: Pick<ActionLog, 'append'> }): Promise<SettingsStore> {
  if (opts.url.startsWith('file:')) mkdirSync(path.dirname(decodeURI(opts.url.slice(5))), { recursive: true });
  const db = createClient({ url: opts.url });
  await db.execute('CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)');

  const read = async (key: string): Promise<string | undefined> => {
    const res = await db.execute({ sql: 'SELECT value FROM settings WHERE key = ?', args: [key] });
    const v = res.rows[0]?.['value'];
    return typeof v === 'string' ? v : undefined;
  };
  const write = async (key: string, value: string) => {
    await db.execute({ sql: 'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', args: [key, value] });
  };
  const getPrivate = async (): Promise<boolean> => {
    try {
      // only the exact stored text "false" turns private mode off; anything else (missing, damaged) is ON
      return (await read(PRIVATE_KEY)) !== 'false';
    } catch {
      return true;
    }
  };

  return {
    getPrivate,
    async setPrivate(value) {
      if (typeof value !== 'boolean') throw new Error('private mode must be a boolean');
      const before = await getPrivate();
      await write(PRIVATE_KEY, value ? 'true' : 'false');
      if (before !== value) opts.actionLog.append({ tool: 'setting:private_mode', args: { value }, decision: 'auto', result: 'changed' });
    },
    getRaw: read,
    setRaw: write,
    async close() {
      db.close();
    },
  };
}
