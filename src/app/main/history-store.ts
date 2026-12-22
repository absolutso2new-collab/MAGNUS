import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { redact } from '../../core/redact.js';
import type { ChatMessage, FallbackNote, MessageStatus, ToolNote } from '../shared/chat.js';

export interface NewMessage {
  role: 'user' | 'assistant' | 'system';
  text: string;
  private: boolean;
  status: MessageStatus;
  provider?: string;
  model?: string;
  fallbacks?: FallbackNote[];
  /** [] = no tool was called; undefined = not recorded. */
  tools?: ToolNote[];
}

export interface HistoryStore {
  add(message: NewMessage): Promise<ChatMessage>;
  /** Oldest first within the page; `before` pages backwards. */
  list(opts: { limit: number; before?: number }): Promise<ChatMessage[]>;
  /** One stored message by id, or undefined. */
  get(id: number): Promise<ChatMessage | undefined>;
  /** Marks a stored message as private (it never goes into a cloud request). One way: it is never unmarked. */
  markPrivate(id: number): Promise<void>;
  close(): Promise<void>;
}

/**
 * Chat history on disk (libSQL file). Everything is scrubbed with the current secrets before it is written:
 * the history never holds an API key or the proxy address, even if one was pasted into a message.
 */
export async function openHistoryStore(opts: {
  url: string;
  secrets: () => readonly (string | undefined)[];
  now?: () => number;
}): Promise<HistoryStore> {
  if (opts.url.startsWith('file:')) mkdirSync(path.dirname(decodeURI(opts.url.slice(5))), { recursive: true });
  const db = createClient({ url: opts.url });
  const now = opts.now ?? (() => Date.now());
  await db.execute(`CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts INTEGER NOT NULL,
    role TEXT NOT NULL,
    text TEXT NOT NULL,
    private INTEGER NOT NULL,
    status TEXT NOT NULL,
    provider TEXT,
    model TEXT,
    fallbacks TEXT
  )`);
  // databases made before the tools note existed get the column; their old rows keep NULL = "no data"
  const columns = await db.execute('PRAGMA table_info(messages)');
  if (!columns.rows.some((c) => c['name'] === 'tools')) await db.execute('ALTER TABLE messages ADD COLUMN tools TEXT');

  const clean = (s: string) => redact(s, opts.secrets());
  const cleanTools = (tools: ToolNote[]): ToolNote[] =>
    tools.map((t) => ({
      tool: clean(t.tool),
      status: t.status,
      ...(typeof t.args === 'string' && t.args !== '' ? { args: clean(t.args).slice(0, 120) } : {}),
      ...(typeof t.preview === 'string' && t.preview !== '' ? { preview: clean(t.preview).slice(0, 160) } : {}),
      ...(typeof t.ms === 'number' && Number.isFinite(t.ms) && t.ms >= 0 ? { ms: Math.round(t.ms) } : {}),
    }));
  const parseTools = (raw: unknown): ToolNote[] | undefined => {
    if (typeof raw !== 'string') return undefined;
    try {
      const v = JSON.parse(raw) as unknown;
      if (!Array.isArray(v)) return undefined;
      const ok = v.every((t) => t !== null && typeof t === 'object' && typeof (t as ToolNote).tool === 'string' && ['ok', 'error', 'not_run'].includes((t as ToolNote).status));
      if (!ok) return undefined;
      return (v as ToolNote[]).map((t) => ({
        tool: t.tool,
        status: t.status,
        ...(typeof t.args === 'string' ? { args: t.args.slice(0, 120) } : {}),
        ...(typeof t.preview === 'string' ? { preview: t.preview.slice(0, 160) } : {}),
        ...(typeof t.ms === 'number' && Number.isFinite(t.ms) ? { ms: t.ms } : {}),
      }));
    } catch {
      return undefined; // a damaged value is "no data"
    }
  };
  const toMessage = (r: Record<string, unknown>): ChatMessage => ({
    id: Number(r.id),
    ts: Number(r.ts),
    role: r.role as ChatMessage['role'],
    text: String(r.text),
    private: Number(r.private) === 1,
    status: r.status as MessageStatus,
    ...(r.provider ? { provider: String(r.provider) } : {}),
    ...(r.model ? { model: String(r.model) } : {}),
    ...(r.fallbacks ? { fallbacks: JSON.parse(String(r.fallbacks)) as FallbackNote[] } : {}),
    ...(parseTools(r['tools']) ? { tools: parseTools(r['tools'])! } : {}),
  });

  return {
    async add(m) {
      const ts = now();
      const fallbacks = m.fallbacks?.map((f) => ({ provider: clean(f.provider), reason: clean(f.reason) }));
      const tools = m.tools ? cleanTools(m.tools) : undefined;
      const res = await db.execute({
        sql: 'INSERT INTO messages (ts, role, text, private, status, provider, model, fallbacks, tools) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        args: [
          ts,
          m.role,
          clean(m.text),
          m.private ? 1 : 0,
          m.status,
          m.provider === undefined ? null : clean(m.provider),
          m.model === undefined ? null : clean(m.model),
          fallbacks ? JSON.stringify(fallbacks) : null,
          tools ? JSON.stringify(tools) : null,
        ],
      });
      return {
        id: Number(res.lastInsertRowid),
        ts,
        role: m.role,
        text: clean(m.text),
        private: m.private,
        status: m.status,
        ...(m.provider === undefined ? {} : { provider: clean(m.provider) }),
        ...(m.model === undefined ? {} : { model: clean(m.model) }),
        ...(fallbacks ? { fallbacks } : {}),
        ...(tools ? { tools } : {}),
      };
    },

    async list({ limit, before }) {
      const res = await db.execute({
        sql: `SELECT * FROM messages ${before === undefined ? '' : 'WHERE id < ?'} ORDER BY id DESC LIMIT ?`,
        args: before === undefined ? [limit] : [before, limit],
      });
      return res.rows.map((r) => toMessage(r as unknown as Record<string, unknown>)).reverse();
    },

    async get(id) {
      const res = await db.execute({ sql: 'SELECT * FROM messages WHERE id = ?', args: [id] });
      return res.rows[0] ? toMessage(res.rows[0] as unknown as Record<string, unknown>) : undefined;
    },

    async markPrivate(id) {
      await db.execute({ sql: 'UPDATE messages SET private = 1 WHERE id = ?', args: [id] });
    },

    async close() {
      db.close();
    },
  };
}
