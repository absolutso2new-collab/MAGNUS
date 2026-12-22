import { existsSync, lstatSync, realpathSync } from 'node:fs';
import path from 'node:path';

export type PathGuardReason = 'invalid' | 'outside_roots' | 'reserved_name' | 'link' | 'forbidden' | 'executable' | 'autostart';

export class PathGuardError extends Error {
  readonly reason: PathGuardReason;
  constructor(reason: PathGuardReason, message: string) {
    super(message);
    this.name = 'PathGuardError';
    this.reason = reason;
  }
}

export interface PathGuardOptions {
  /** Folders the path must stay inside. Must exist. */
  roots: readonly string[];
  /** Where relative paths start. Defaults to roots[0]. */
  base?: string;
}

const RESERVED = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;
const ILLEGAL_CHARS = /[<>"|?*\0]/;
const SHORT_NAME = /~\d/;
const win = process.platform === 'win32';

const fold = (p: string) => (win ? p.toLowerCase() : p);

export function isInside(root: string, target: string): boolean {
  const r = fold(path.resolve(root));
  const t = fold(path.resolve(target));
  return t === r || t.startsWith(r.endsWith(path.sep) ? r : r + path.sep);
}

export function checkRawInput(input: string): void {
  if (typeof input !== 'string' || input.length === 0) throw new PathGuardError('invalid', 'Empty path');
  if (ILLEGAL_CHARS.test(input)) throw new PathGuardError('invalid', 'Path contains illegal characters');
  // \\?\ \\.\ \\server\share //server/share
  if (/^[\\/]{2}/.test(input)) throw new PathGuardError('invalid', 'Device, extended-length and UNC paths are not allowed');
  // C:foo (drive-relative) is ambiguous; C:\foo is fine
  if (/^[A-Za-z]:(?![\\/])/.test(input)) throw new PathGuardError('invalid', 'Drive-relative paths are not allowed');
  // after an optional "C:\" prefix no ":" may remain (alternate data streams)
  if (input.replace(/^[A-Za-z]:[\\/]/, '').includes(':')) throw new PathGuardError('invalid', 'Colons (alternate data streams) are not allowed');
}

function checkSegments(relative: string): string[] {
  const segments = relative.split(/[\\/]+/).filter((s) => s !== '' && s !== '.');
  for (const seg of segments) {
    if (seg === '..') throw new PathGuardError('outside_roots', 'Parent traversal is not allowed');
    if (/[. ]$/.test(seg)) throw new PathGuardError('invalid', `Segment "${seg}" ends with a dot or space (Windows strips it)`);
    if (RESERVED.test(seg)) throw new PathGuardError('reserved_name', `"${seg}" is a reserved Windows device name`);
    if (SHORT_NAME.test(seg)) throw new PathGuardError('invalid', `"${seg}" looks like an 8.3 short name`);
  }
  return segments;
}

/** No component below the root may be a symlink or junction (lstat reports both as links). */
function checkNoLinks(root: string, segments: string[]): void {
  let current = root;
  for (const seg of segments) {
    current = path.join(current, seg);
    if (!existsSync(current) && !isDanglingLink(current)) break; // the rest does not exist yet
    if (lstatSync(current).isSymbolicLink()) throw new PathGuardError('link', `"${seg}" is a symlink or junction`);
  }
}

function isDanglingLink(p: string): boolean {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * Returns an absolute path that is guaranteed (lexically and on disk) to be inside one of the roots.
 * Throws PathGuardError otherwise. Pure check: creates nothing.
 */
export function resolveSafePath(input: string, opts: PathGuardOptions): string {
  checkRawInput(input);
  if (opts.roots.length === 0) throw new PathGuardError('outside_roots', 'No allowed folders configured');

  const realRoots = opts.roots.map((r) => realpathSync(r));
  const base = opts.base ?? realRoots[0]!;
  const resolved = path.resolve(base, input);

  const root = realRoots.find((r) => isInside(r, resolved));
  if (root === undefined) throw new PathGuardError('outside_roots', 'Path is outside the allowed folders');

  const relative = path.relative(root, resolved);
  const segments = checkSegments(relative);
  checkNoLinks(root, segments);
  return resolved;
}
