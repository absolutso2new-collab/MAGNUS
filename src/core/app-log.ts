/**
 * Diagnostic log: logs/app-YYYY-MM-DD.jsonl. Separate from the actions journal (actions.jsonl).
 * Small own logger, no dependencies. Every record goes through redact(). Never throws.
 */
import { appendFileSync, mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { redact } from './redact.js';

export type Level = 'info' | 'warn' | 'error';

export interface SerializedError {
  name?: string;
  message: string;
  code?: string;
  status?: number;
  stack?: string;
  cause?: SerializedError;
}

export function serializeError(err: unknown, depth = 0, seen = new Set<unknown>()): SerializedError {
  if (!(err instanceof Error)) {
    if (typeof err === 'object' && err !== null && 'message' in err) return { message: String((err as { message: unknown }).message) };
    return { message: String(err) };
  }
  if (seen.has(err) || depth > 8) return { message: '[circular or too deep]' };
  seen.add(err);
  const e = err as Error & { code?: unknown; status?: unknown; statusCode?: unknown };
  const out: SerializedError = { name: e.name, message: e.message };
  if (typeof e.code === 'string') out.code = e.code;
  const status = e.status ?? e.statusCode;
  if (typeof status === 'number') out.status = status;
  if (e.stack) out.stack = e.stack;
  if (e.cause !== undefined) out.cause = serializeError(e.cause, depth + 1, seen);
  return out;
}

export interface ModelCallInfo {
  provider: string;
  model: string;
  status?: number;
  ms: number;
  /** Why we moved on to the next model (e.g. "location", "rate_limit", "timeout"). */
  fallbackReason?: string;
}

export interface AppLogger {
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
  error(msg: string, fields?: Record<string, unknown>): void;
  modelCall(info: ModelCallInfo): void;
  child(bindings: { taskId: string }): AppLogger;
}

export interface AppLoggerOptions {
  dir: string;
  now?: () => Date;
  secrets?: readonly (string | undefined)[];
  retentionDays?: number;
}

const FILE_RE = /^app-(\d{4})-(\d{2})-(\d{2})\.jsonl$/;
const pad = (n: number) => String(n).padStart(2, '0');
const dayKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

function withErrors(fields: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v instanceof Error ? serializeError(v) : v]));
}

export function createAppLogger(opts: AppLoggerOptions): AppLogger {
  const now = opts.now ?? (() => new Date());
  const retentionDays = opts.retentionDays ?? 14;
  const secrets = opts.secrets ?? [];
  let pruned: string | undefined;

  function prune(today: Date): void {
    const midnight = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
    for (const name of readdirSync(opts.dir)) {
      const m = FILE_RE.exec(name);
      if (!m) continue; // only our own files are ever touched
      const fileDay = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
      const ageDays = Math.round((midnight - fileDay) / 86_400_000);
      if (ageDays > retentionDays) unlinkSync(path.join(opts.dir, name));
    }
  }

  function write(level: Level, taskId: string, msg: string, fields: Record<string, unknown> = {}): void {
    try {
      const t = now();
      mkdirSync(opts.dir, { recursive: true });
      const key = dayKey(t);
      if (pruned !== key) {
        pruned = key;
        prune(t);
      }
      const record = { ts: t.toISOString(), level, taskId, msg, ...withErrors(fields) };
      appendFileSync(path.join(opts.dir, `app-${key}.jsonl`), `${redact(JSON.stringify(record), secrets)}\n`, 'utf8');
    } catch {
      // logging must never break the thing being logged
    }
  }

  const make = (taskId: string): AppLogger => ({
    info: (msg, f) => write('info', taskId, msg, f),
    warn: (msg, f) => write('warn', taskId, msg, f),
    error: (msg, f) => write('error', taskId, msg, f),
    modelCall(info) {
      const failed = info.fallbackReason !== undefined || (info.status !== undefined && info.status >= 400);
      write(failed ? 'warn' : 'info', taskId, 'model_call', { ...info });
    },
    child: (b) => make(b.taskId),
  });
  return make('system');
}

/** Formats the newest warn/error records for `npm run logs:errors`. Skips unreadable lines. */
export function formatErrorLines(lines: readonly string[], opts: { limit: number }): string {
  const records: Record<string, any>[] = [];
  for (const line of lines) {
    try {
      const r = JSON.parse(line) as Record<string, any>;
      if (r.level === 'warn' || r.level === 'error') records.push(r);
    } catch {
      // not JSON: ignore
    }
  }
  return records
    .slice(-opts.limit)
    .map((r) => {
      const { ts, level, taskId, msg, err, ...rest } = r;
      const extra = Object.entries(rest)
        .map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v) : String(v)}`)
        .join(' ');
      const head = `[${ts}] ${String(level).toUpperCase()} task=${taskId} ${msg}${extra ? ` ${extra}` : ''}`;
      const chain: string[] = [];
      for (let e = err as SerializedError | undefined, i = 0; e && i < 9; e = e.cause, i++) {
        const code = e.code ? ` [${e.code}]` : '';
        chain.push(`${'  '.repeat(i + 1)}${i === 0 ? '' : 'caused by: '}${e.name ?? 'Error'}: ${e.message}${code}`);
      }
      return [head, ...chain].join('\n');
    })
    .join('\n');
}
