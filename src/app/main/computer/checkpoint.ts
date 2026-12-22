import { createHash } from 'node:crypto';
import type { SessionState } from './automat-service.js';

const KEY = 'automat_checkpoint';
const MAX_AGE_MS = 5 * 60_000;

/** What the elevated instance needs to go on: the task, the last steps (names only), the budget, the mode. */
export interface CheckpointData {
  task: string;
  steps: string[];
  session?: SessionState | undefined;
  automat: boolean;
  /** Level 3 was on: until when (undefined with no limit). */
  level3?: { until?: number | undefined; unlimited?: boolean | undefined } | undefined;
}

interface Store {
  getRaw(k: string): Promise<string | undefined>;
  setRaw(k: string, v: string): Promise<void>;
  deleteRaw(k: string): Promise<void>;
}

const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

/** `token` is the one-time nonce of this restart (the same as in elevate-pending.json); a checkpoint without it is never honoured. */
export async function writeCheckpoint(store: Store, data: CheckpointData, now: number, token: string): Promise<void> {
  const body = JSON.stringify({ at: now, token, data });
  await store.setRaw(KEY, JSON.stringify({ sha: sha(body), body }));
}

/**
 * One-time: the value is removed before anything else (F4). Honoured only in an elevated instance that was started by the restart of
 * this Magnus: `ctx.token` is the nonce of the fresh elevate-pending.json, and it must be the one written into the checkpoint.
 * A plain start, a stale or forged checkpoint, an old one: nothing (the level is 1 and there is no session).
 */
export async function readCheckpoint(store: Store, now: number, ctx: { elevated: boolean; token: string | undefined }): Promise<CheckpointData | undefined> {
  const raw = await store.getRaw(KEY).catch(() => undefined);
  if (raw === undefined) return undefined;
  await store.deleteRaw(KEY).catch(() => undefined);
  try {
    const outer = JSON.parse(raw) as { sha?: unknown; body?: unknown };
    if (typeof outer.body !== 'string' || outer.sha !== sha(outer.body)) return undefined;
    const inner = JSON.parse(outer.body) as { at?: unknown; token?: unknown; data?: CheckpointData };
    if (!ctx.elevated || typeof ctx.token !== 'string' || ctx.token === '' || inner.token !== ctx.token) return undefined;
    if (typeof inner.at !== 'number' || now - inner.at > MAX_AGE_MS || now < inner.at || !inner.data || typeof inner.data.task !== 'string') return undefined;
    return inner.data;
  } catch {
    return undefined;
  }
}

export const dropCheckpoint = (store: Store): Promise<void> => store.deleteRaw(KEY);
