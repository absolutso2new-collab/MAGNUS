import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { createClient } from '@libsql/client';
import type { ApprovalStatus } from '../shared/approval.js';

export interface ApprovalRow {
  id: string;
  runId: string;
  toolCallId: string;
  tool: string;
  /** SHA-256 of the exact arguments the owner is shown. */
  argsHash: string;
  /** Sanitized arguments (path, size, hash): never the full content. */
  argsSummary: string;
  private: boolean;
  createdAt: number;
  expiresAt: number;
  status: ApprovalStatus;
  decidedAt?: number;
  via?: string;
}

export interface ApprovalStore {
  create(row: ApprovalRow): Promise<void>;
  get(id: string): Promise<ApprovalRow | undefined>;
  /** Pending requests, oldest first. */
  listPending(): Promise<ApprovalRow[]>;
  /** Decides a PENDING request exactly once. False if it was already decided (or does not exist). */
  resolve(id: string, status: Exclude<ApprovalStatus, 'pending' | 'args_changed'>, via: string, now: number): Promise<boolean>;
  /** An approved request whose execution was cancelled because the arguments changed. */
  markArgsChanged(id: string): Promise<boolean>;
  /** Closes every pending request as abandoned_on_restart and returns them. */
  abandonAllPending(now: number): Promise<ApprovalRow[]>;
  /** Closes the database connection. */
  close(): Promise<void>;
}

const FINAL = new Set(['approved', 'declined', 'timeout', 'killed', 'abandoned_on_restart', 'permission_revoked']);

/**
 * The list of approval requests we keep ourselves (Mastra does not restore them after a restart,
 * and has no timeout). Lives in the same local database file as the chat history.
 */
export async function openApprovalStore(opts: { url: string }): Promise<ApprovalStore> {
  if (opts.url.startsWith('file:')) mkdirSync(path.dirname(decodeURI(opts.url.slice(5))), { recursive: true });
  const db = createClient({ url: opts.url });
  await db.execute(`CREATE TABLE IF NOT EXISTS pending_approvals (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    tool_call_id TEXT NOT NULL,
    tool TEXT NOT NULL,
    args_hash TEXT NOT NULL,
    args_summary TEXT NOT NULL,
    private INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    status TEXT NOT NULL,
    decided_at INTEGER,
    via TEXT
  )`);

  const toRow = (r: Record<string, unknown>): ApprovalRow => ({
    id: String(r['id']),
    runId: String(r['run_id']),
    toolCallId: String(r['tool_call_id']),
    tool: String(r['tool']),
    argsHash: String(r['args_hash']),
    argsSummary: String(r['args_summary']),
    private: Number(r['private']) === 1,
    createdAt: Number(r['created_at']),
    expiresAt: Number(r['expires_at']),
    status: String(r['status']) as ApprovalStatus,
    ...(r['decided_at'] === null || r['decided_at'] === undefined ? {} : { decidedAt: Number(r['decided_at']) }),
    ...(r['via'] ? { via: String(r['via']) } : {}),
  });

  const store: ApprovalStore = {
    async create(row) {
      await db.execute({
        sql: `INSERT INTO pending_approvals (id, run_id, tool_call_id, tool, args_hash, args_summary, private, created_at, expires_at, status)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        args: [row.id, row.runId, row.toolCallId, row.tool, row.argsHash, row.argsSummary, row.private ? 1 : 0, row.createdAt, row.expiresAt, row.status],
      });
    },
    async get(id) {
      const r = await db.execute({ sql: 'SELECT * FROM pending_approvals WHERE id = ?', args: [id] });
      return r.rows[0] ? toRow(r.rows[0] as unknown as Record<string, unknown>) : undefined;
    },
    async listPending() {
      const r = await db.execute("SELECT * FROM pending_approvals WHERE status = 'pending' ORDER BY created_at ASC, id ASC");
      return r.rows.map((x) => toRow(x as unknown as Record<string, unknown>));
    },
    async resolve(id, status, via, now) {
      if (!FINAL.has(status)) throw new Error('Invalid final status of an approval request');
      // one atomic statement: only a request that is still pending can be closed, and only once
      const r = await db.execute({ sql: "UPDATE pending_approvals SET status = ?, via = ?, decided_at = ? WHERE id = ? AND status = 'pending'", args: [status, via, now, id] });
      return r.rowsAffected === 1;
    },
    async markArgsChanged(id) {
      const r = await db.execute({ sql: "UPDATE pending_approvals SET status = 'args_changed' WHERE id = ? AND status = 'approved'", args: [id] });
      return r.rowsAffected === 1;
    },
    async abandonAllPending(now) {
      const pending = await store.listPending();
      const closed: ApprovalRow[] = [];
      for (const row of pending) {
        if (await store.resolve(row.id, 'abandoned_on_restart', 'restart', now)) closed.push({ ...row, status: 'abandoned_on_restart', via: 'restart', decidedAt: now });
      }
      return closed;
    },
    async close() {
      db.close();
    },
  };
  return store;
}
