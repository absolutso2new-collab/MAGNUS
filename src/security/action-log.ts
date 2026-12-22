import { createHash } from 'node:crypto';
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readSync, statSync } from 'node:fs';
import path from 'node:path';
import { redact } from '../core/redact.js';

export type Decision = 'approved' | 'denied' | 'timeout' | 'auto' | 'declined' | 'killed' | 'abandoned_on_restart' | 'ignored' | 'permission_revoked' | 'error';

export interface ActionEntry {
  tool: string;
  args: unknown;
  decision: Decision;
  result: unknown;
  taskId?: string;
}

export interface ActionLog {
  append(entry: ActionEntry): void;
}

const LONG_STRING = 500;
const SECRET_KEY = /authorization|api[-_]?key|token|secret|password|passwd|cookie/i;

/** Long strings (file contents) are replaced by length + hash; secret-looking keys are blanked. */
function sanitize(value: unknown, depth = 0): unknown {
  if (depth > 8) return '[too deep]';
  if (typeof value === 'string') {
    return value.length > LONG_STRING
      ? { length: value.length, sha256: createHash('sha256').update(value).digest('hex') }
      : value;
  }
  if (Array.isArray(value)) return value.map((v) => sanitize(v, depth + 1));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, SECRET_KEY.test(k) ? '[REDACTED]' : sanitize(v, depth + 1)]),
    );
  }
  return value;
}

function endsWithNewline(file: string): boolean {
  if (!existsSync(file)) return true;
  const size = statSync(file).size;
  if (size === 0) return true;
  const fd = openSync(file, 'r');
  try {
    const buf = Buffer.alloc(1);
    readSync(fd, buf, 0, 1, size - 1);
    return buf[0] === 0x0a;
  } finally {
    closeSync(fd);
  }
}

/** Append-only JSONL journal of tool calls. The returned object has no way to edit or delete. */
export function createActionLog(opts: { file: string; now?: () => Date; secrets?: readonly (string | undefined)[] }): ActionLog {
  const now = opts.now ?? (() => new Date());
  const secrets = opts.secrets ?? [];
  return {
    append(entry) {
      const record = {
        ts: now().toISOString(),
        tool: entry.tool,
        args: sanitize(entry.args),
        decision: entry.decision,
        result: sanitize(entry.result),
        ...(entry.taskId === undefined ? {} : { taskId: entry.taskId }),
      };
      const line = redact(JSON.stringify(record), secrets);
      mkdirSync(path.dirname(opts.file), { recursive: true });
      // a crash can leave a half-written line: start the next record on a fresh line
      const prefix = endsWithNewline(opts.file) ? '' : '\n';
      appendFileSync(opts.file, `${prefix}${line}\n`, 'utf8');
    },
  };
}
