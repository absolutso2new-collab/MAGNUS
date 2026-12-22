import { copyFileSync, constants, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { AccessDeniedError, applyDeadline, authorizePath, LEVEL_ONE, type AccessPolicy, type AuthorizedPath, type RunAccess } from './access-policy.js';
import { type AtomicIo, writeAtomic } from './atomic-write.js';
import { isInside } from './path-guard.js';
import { assertPermission, type Permissions } from './permissions.js';
import type { ZoneConfig } from './zones.js';

export const MAX_READ_BYTES = 1_000_000;
export const MAX_WRITE_BYTES = 1_000_000;
export const MAX_LIST_ENTRIES = 500;

export interface FileOpsContext {
  /** Folders read_file may read from (sandbox, docs). */
  readRoots: readonly string[];
  /** The only folder write_file may write to. */
  writeRoot: string;
  /** Where backups of overwritten files go. */
  backupDir: string;
  flags: Permissions;
  /** Forbidden places. Default: only the sandbox is known (tests); the app passes the full zone config. */
  zones?: ZoneConfig;
  /** The level, chosen folders and local-only mark of the run that is working now. Read at every call. Default: level 1. */
  access?: () => RunAccess;
  /** Called when a read or a listing outside the sandbox and docs was allowed: the run now holds data that must stay private. */
  onOutsideRead?: () => void;
  /** Called when a read or a listing returned data of this computer (any folder): the network tools are closed for the rest of the run. */
  onData?: () => void;
  /** Called with the real path just before a file is written (the run may need to mark it). */
  onWrite?: (realPath: string) => void;
  now: () => Date;
  /** Test hook: replaces rename/unlink in the atomic write to simulate a crash. */
  io?: Partial<AtomicIo>;
}

/** The one place that builds the policy of this moment: zones, docs, level, folders, local-only. */
function policyOf(ctx: FileOpsContext): AccessPolicy {
  const zones = ctx.zones ?? { sandbox: ctx.writeRoot, protectedPaths: [], systemDirs: [] };
  return { ...applyDeadline(ctx.access?.() ?? LEVEL_ONE, ctx.now().getTime()), zones, docsRoots: ctx.readRoots.filter((r) => !isInside(ctx.writeRoot, r)) };
}

/** The real path write_file would write to now, or undefined when the policy refuses it. Approvals are bound to it. */
export function realPathForApproval(ctx: FileOpsContext, tool: string, args: unknown): string | undefined {
  if (tool !== 'write_file' || args === null || typeof args !== 'object') return undefined;
  const p = (args as { path?: unknown }).path;
  if (typeof p !== 'string') return undefined;
  try {
    return authorizePath(p, 'write', policyOf(ctx)).real;
  } catch {
    return undefined;
  }
}

/** Throws the policy refusal when write_file may not write to this path now. Writes nothing. */
export function assertWritable(ctx: FileOpsContext, args: { path: string }): void {
  authorizePath(args.path, 'write', policyOf(ctx));
}

const samePath = (a: string, b: string) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);

export async function readFileOp(ctx: FileOpsContext, args: { path: string }): Promise<{ path: string; content: string }> {
  assertPermission(ctx.flags, 'readFiles');
  const auth = authorizePath(args.path, 'read', policyOf(ctx));
  // before the content is read: the run is private from here on (a marked file is derived from personal data)
  if (auth.zone === 'outside' || auth.tainted) ctx.onOutsideRead?.();
  const target = auth.real;
  const st = statSync(target);
  if (!st.isFile()) throw new Error('Not a regular file');
  if (st.size > MAX_READ_BYTES) throw new Error(`File is too large (${st.size} bytes, limit ${MAX_READ_BYTES})`);
  const content = readFileSync(target, 'utf8');
  ctx.onData?.();
  return { path: target, content };
}

export interface DirEntry {
  name: string;
  type: 'file' | 'dir' | 'other';
}

/** Lists a folder. Entries the policy would refuse (forbidden names, links out, protected folders) are left out. */
export async function listDirOp(ctx: FileOpsContext, args: { path: string }): Promise<{ path: string; entries: DirEntry[]; truncated: boolean }> {
  assertPermission(ctx.flags, 'readFiles');
  const policy = policyOf(ctx);
  const auth = authorizePath(args.path, 'read', policy);
  if (auth.zone === 'outside') ctx.onOutsideRead?.();
  if (!statSync(auth.real).isDirectory()) throw new Error('Not a folder');
  const entries: DirEntry[] = [];
  let truncated = false;
  for (const e of readdirSync(auth.real, { withFileTypes: true })) {
    try {
      authorizePath(path.join(auth.real, e.name), 'read', policy);
    } catch {
      continue; // hidden from the model, as if it were not there
    }
    if (entries.length >= MAX_LIST_ENTRIES) {
      truncated = true;
      break;
    }
    entries.push({ name: e.name, type: e.isDirectory() ? 'dir' : e.isFile() ? 'file' : 'other' });
  }
  ctx.onData?.();
  return { path: auth.real, entries, truncated };
}

/** Copies of files overwritten OUTSIDE the sandbox (personal files) are kept this long, then removed. */
export const BACKUP_KEEP_DAYS_OUTSIDE = 30;
/** Subfolder of the backup folder for those copies. Sandbox backups stay in the backup folder itself and are never removed. */
const OUTSIDE_BACKUP_DIR = 'outside';

const STAMP = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z-/;
/**
 * When the copy was made: the stamp in its name. The modification time of a copy is the original's (copyFile keeps it),
 * so an old file's fresh copy would look old (audit N3). A name without a stamp falls back to its modification time.
 */
function copyTimeMs(name: string, mtimeMs: number): number {
  const m = STAMP.exec(name);
  const t = m ? Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`) : NaN;
  return Number.isFinite(t) ? t : mtimeMs;
}

/** Removes the copies in `<backupDir>/outside` older than BACKUP_KEEP_DAYS_OUTSIDE. Regular files only. Returns how many were removed. */
export function pruneOutsideBackups(backupDir: string, nowMs: number): number {
  const dir = path.join(backupDir, OUTSIDE_BACKUP_DIR);
  let removed = 0;
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return 0; // no such folder: nothing to remove
  }
  for (const name of names) {
    const file = path.join(dir, name);
    try {
      const st = lstatSync(file); // a link is never followed
      if (st.isFile() && nowMs - copyTimeMs(name, st.mtimeMs) > BACKUP_KEEP_DAYS_OUTSIDE * 86_400_000) {
        unlinkSync(file);
        removed += 1;
      }
    } catch {
      // one file that cannot be removed does not stop the others
    }
  }
  return removed;
}

/** Copies `target` into the backup folder under a unique name. Throws if it cannot (caller must then not write). */
function backup(ctx: FileOpsContext, target: string, outsideSandbox: boolean): string {
  const backupDir = outsideSandbox ? path.join(ctx.backupDir, OUTSIDE_BACKUP_DIR) : ctx.backupDir;
  mkdirSync(backupDir, { recursive: true });
  const stamp = ctx.now().toISOString().replace(/[:.]/g, '-');
  const base = path.basename(target);
  for (let n = 0; n < 1000; n++) {
    const dest = path.join(backupDir, `${stamp}-${n}-${base}`);
    try {
      copyFileSync(target, dest, constants.COPYFILE_EXCL); // never overwrites an older backup
      return dest;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
  }
  throw new Error('Could not find a free backup name');
}

export async function writeFileOp(
  ctx: FileOpsContext,
  args: { path: string; content: string },
  /** The real path the owner approved. When given, the path is computed again here and must be the same. */
  expectedReal?: string,
): Promise<{ path: string; bytes: number; backupPath?: string }> {
  assertPermission(ctx.flags, 'writeFiles');
  const auth: AuthorizedPath = authorizePath(args.path, 'write', policyOf(ctx));
  if (expectedReal !== undefined && !samePath(auth.real, expectedReal)) throw new AccessDeniedError('path_changed');
  const target = auth.real;
  const bytes = Buffer.byteLength(args.content, 'utf8');
  if (bytes > MAX_WRITE_BYTES) throw new Error(`Content is too large (${bytes} bytes, limit ${MAX_WRITE_BYTES})`);

  let backupPath: string | undefined;
  if (existsSync(target)) {
    if (!statSync(target).isFile()) throw new Error('Target exists and is not a regular file');
    backupPath = backup(ctx, target, !auth.insideSandbox); // fail-closed: if this throws, nothing is written
  }
  ctx.onWrite?.(target); // before the write: if the app dies in between, a mark without a file is harmless, a file without a mark is not
  mkdirSync(path.dirname(target), { recursive: true });
  writeAtomic(target, args.content, ctx.io);
  return backupPath === undefined ? { path: target, bytes } : { path: target, bytes, backupPath };
}
