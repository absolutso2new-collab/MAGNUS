import { lstat, open, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { redact } from '../../core/redact.js';
import type { LogEntry, LogFileInfo, LogLevel, LogPage } from '../shared/logs.js';

/**
 * Read-only access to logs\*.jsonl. Nothing here writes, renames or deletes. Only two kinds of names are readable:
 * app-YYYY-MM-DD.jsonl and actions.jsonl, directly inside the log folder (no paths, no links).
 */
export class LogError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LogError';
  }
}

const APP_FILE = /^app-\d{4}-\d{2}-\d{2}\.jsonl$/;
const ACTIONS_FILE = 'actions.jsonl';
export const isLogFileName = (name: string): boolean => name === ACTIONS_FILE || APP_FILE.test(name);

const DEFAULT_BLOCK_BYTES = 64 * 1024;
/** How much of the file one call may look at before it hands back a cursor ("search further"). */
const DEFAULT_BUDGET_BYTES = 4 * 1024 * 1024;
/** A longer line is not loaded. */
const MAX_LINE_BYTES = 256 * 1024;
const MAX_TITLE = 500;
const MAX_DETAILS = 2000;
const MAX_CAUSES = 10;

export async function listLogFiles(dir: string): Promise<LogFileInfo[]> {
  let names: string[];
  try {
    names = (await readdir(dir, { withFileTypes: true })).filter((d) => d.isFile() && isLogFileName(d.name)).map((d) => d.name);
  } catch {
    return [];
  }
  const out: LogFileInfo[] = [];
  for (const name of names) {
    try {
      out.push({ name, size: (await stat(path.join(dir, name))).size });
    } catch {
      // the file vanished between the two calls: skip it
    }
  }
  const rank = (n: string) => (n === ACTIONS_FILE ? 1 : 0);
  return out.sort((a, b) => rank(a.name) - rank(b.name) || (a.name < b.name ? 1 : -1));
}

export interface LogFilters {
  level?: LogLevel | undefined;
  taskId?: string | undefined;
  onlyErrors?: boolean | undefined;
  search?: string | undefined;
}

export interface ReadLogOptions {
  dir: string;
  file: string;
  cursor?: number;
  limit: number;
  filters: LogFilters;
  /** Exact strings to cut out (the live scrub list). Known key shapes are cut as well. */
  secrets: readonly (string | undefined)[];
  /** Test hooks. */
  blockBytes?: number;
  budgetBytes?: number;
}

const WARN_DECISIONS = new Set(['declined', 'denied', 'timeout', 'killed', 'permission_revoked', 'abandoned_on_restart', 'ignored']);

const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max)}…` : s);
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** `Name: message [code]` for each error of the chain, outermost first. Stack traces are left out. */
function causeChain(value: unknown, out: string[]): void {
  let current: unknown = value;
  for (let i = 0; i < MAX_CAUSES && isObject(current) && out.length < MAX_CAUSES; i++) {
    const name = typeof current.name === 'string' && current.name ? current.name : 'Error';
    const code = typeof current.code === 'string' ? ` [${current.code}]` : '';
    out.push(`${name}: ${String(current.message)}${code}`);
    current = current.cause;
  }
}

function toEntry(raw: unknown, file: string, offset: number, secrets: readonly (string | undefined)[]): { entry: LogEntry; haystack: string } | undefined {
  if (!isObject(raw)) return undefined;
  const clean = (s: string) => redact(s, secrets);
  const isAction = typeof raw.tool === 'string' && typeof raw.decision === 'string' && raw.level === undefined;

  let level: LogLevel;
  let title: string;
  const rest: Record<string, unknown> = {};
  const causes: string[] = [];
  if (isAction) {
    level = raw.decision === 'error' ? 'error' : WARN_DECISIONS.has(String(raw.decision)) ? 'warn' : 'info';
    title = `${String(raw.tool)} · ${String(raw.decision)}`;
  } else {
    level = (['debug', 'info', 'warn', 'error'] as const).find((l) => l === raw.level) ?? 'info';
    title = typeof raw.msg === 'string' ? raw.msg : raw.msg === undefined ? '(без сообщения)' : String(raw.msg);
  }
  for (const [k, v] of Object.entries(raw)) {
    if (k === 'ts' || k === 'level' || k === 'taskId' || k === 'msg') continue;
    if (isAction && (k === 'tool' || k === 'decision')) continue;
    if (!isAction && isObject(v) && 'message' in v) causeChain(v, causes);
    else rest[k] = v;
  }
  let detailsFull = '';
  try {
    detailsFull = Object.keys(rest).length > 0 ? JSON.stringify(rest) : '';
  } catch {
    detailsFull = '';
  }
  // clean first, then cut: a secret is never cut in half and left in the shown part
  const cleanTitle = clean(title);
  const cleanDetails = clean(detailsFull);
  const cleanCauses = causes.map(clean);
  const taskId = typeof raw.taskId === 'string' ? clean(raw.taskId) : undefined;
  const entry: LogEntry = {
    id: `${file}:${offset}`,
    ts: typeof raw.ts === 'string' ? clean(raw.ts).slice(0, 40) : '',
    level,
    ...(taskId !== undefined ? { taskId: cut(taskId, 64) } : {}),
    title: cut(cleanTitle, MAX_TITLE),
    details: cut(cleanDetails, MAX_DETAILS),
    causes: cleanCauses.map((c) => cut(c, MAX_TITLE)),
  };
  return { entry, haystack: [cleanTitle, cleanDetails, ...cleanCauses].join('\n').toLowerCase() };
}

function matches(e: LogEntry, haystack: string, f: LogFilters): boolean {
  if (f.level !== undefined && e.level !== f.level) return false;
  if (f.onlyErrors && e.level !== 'warn' && e.level !== 'error') return false;
  if (f.taskId !== undefined && e.taskId !== f.taskId) return false;
  if (f.search !== undefined && !haystack.includes(f.search.toLowerCase())) return false;
  return true;
}

/**
 * One page of a log file, newest first, read from the tail in blocks. Looks at no more than `budgetBytes` per call:
 * if nothing (or not enough) matched by then, the page is returned with a cursor to go on.
 * The cursor is a byte offset that always sits right after a line break, so pages never cut a line.
 */
export async function readLogPage(o: ReadLogOptions): Promise<LogPage> {
  if (!isLogFileName(o.file)) throw new LogError('Этот файл нельзя открыть');
  const full = path.join(o.dir, o.file);
  let info;
  try {
    info = await lstat(full);
  } catch {
    return { entries: [], nextCursor: null, scannedBytes: 0, skipped: 0, fileSize: 0 };
  }
  if (!info.isFile()) throw new LogError('Этот файл нельзя открыть');
  const size = info.size;
  const end = Math.min(o.cursor ?? size, size);
  const blockBytes = Math.max(8, o.blockBytes ?? DEFAULT_BLOCK_BYTES);
  const budget = o.budgetBytes ?? DEFAULT_BUDGET_BYTES;

  const entries: LogEntry[] = [];
  let skipped = 0;
  let scanned = 0;
  let nextCursor: number | null = null;
  const fh = await open(full, 'r');
  try {
    let blockEnd = end;
    /** From the start of an unfinished line to the end of what was looked at; includes the line break that ends it. */
    let tail: Buffer = Buffer.alloc(0);
    let discarding = false;
    let done = false;

    const take = (offset: number, bytes: Buffer): void => {
      let line = bytes;
      if (line.length > 0 && line[line.length - 1] === 0x0d) line = line.subarray(0, line.length - 1);
      if (line.length === 0) return;
      if (line.length > MAX_LINE_BYTES) {
        skipped++;
        return;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(line.toString('utf8'));
      } catch {
        skipped++;
        return;
      }
      const made = toEntry(parsed, o.file, offset, o.secrets);
      if (!made) {
        skipped++;
        return;
      }
      if (!matches(made.entry, made.haystack, o.filters)) return;
      entries.push(made.entry);
      if (entries.length >= o.limit) {
        nextCursor = offset === 0 ? null : offset;
        done = true;
      }
    };

    while (blockEnd > 0 && !done) {
      const start = Math.max(0, blockEnd - blockBytes);
      const buf = Buffer.alloc(blockEnd - start);
      const { bytesRead } = await fh.read(buf, 0, buf.length, start);
      scanned += bytesRead;

      let data: Buffer | undefined;
      if (discarding) {
        // we are inside a line that is too long: its end is after the last line break of this block
        const i = buf.lastIndexOf(0x0a);
        if (i >= 0) {
          discarding = false;
          data = buf.subarray(0, i + 1);
        }
      } else {
        data = Buffer.concat([buf, tail]);
      }

      if (data) {
        // `data` begins at file offset `start`
        let e = data.length;
        let followedByBreak = false;
        if (e > 0 && data[e - 1] === 0x0a) {
          e--;
          followedByBreak = true;
        }
        for (;;) {
          const s = e === 0 ? 0 : data.lastIndexOf(0x0a, e - 1) + 1;
          if (s === 0 && start > 0) {
            tail = data.subarray(0, e + (followedByBreak ? 1 : 0)); // the line may begin before this block
            if (tail.length > MAX_LINE_BYTES) {
              skipped++;
              tail = Buffer.alloc(0);
              discarding = true;
            }
            break;
          }
          take(start + s, data.subarray(s, e));
          if (done || s === 0) break;
          e = s - 1;
          followedByBreak = true;
        }
      }

      blockEnd = start;
      if (done) break;
      if (blockEnd > 0 && scanned >= budget) {
        // enough looking for one call: hand back a cursor right after the line break that ends the unfinished line
        nextCursor = discarding ? start : tail.length > 0 && tail[tail.length - 1] === 0x0a ? start + tail.length : null;
        if (nextCursor === null) continue; // the unfinished line has no end in sight yet: keep reading
        nextCursor = Math.min(nextCursor, end);
        if (nextCursor >= end) nextCursor = start; // always move back
        break;
      }
    }
    return { entries, nextCursor, scannedBytes: scanned, skipped, fileSize: size };
  } finally {
    await fh.close();
  }
}
