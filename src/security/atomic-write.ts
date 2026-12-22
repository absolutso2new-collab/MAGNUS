import { randomBytes } from 'node:crypto';
import { closeSync, fsyncSync, openSync, readdirSync, renameSync, unlinkSync, writeSync } from 'node:fs';
import path from 'node:path';

/** Every temp file of an interrupted write contains this marker, so startup cleanup can find it. */
export const TEMP_MARKER = '.magnus-tmp-';

export interface AtomicIo {
  rename(from: string, to: string): void;
  unlink(file: string): void;
}

const realIo: AtomicIo = { rename: renameSync, unlink: unlinkSync };

const BUSY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

/** On Windows a locked or read-only target fails the rename with EPERM/EBUSY/EACCES: say so in plain words. */
function explainRenameError(e: unknown, target: string): unknown {
  const code = (e as NodeJS.ErrnoException | undefined)?.code;
  if (typeof code !== 'string' || !BUSY_CODES.has(code)) return e;
  return new Error(
    `Cannot replace "${path.basename(target)}": ${code} (the file is locked or protected by another program). The old file is unchanged.`,
    { cause: e },
  );
}

/**
 * Writes `content` next to `target` and renames it over the target.
 * A crash leaves either the old file or the new one, never half of a file.
 * The temp file is removed if anything fails (best effort; startup cleanup catches the rest).
 */
export function writeAtomic(target: string, content: string, io: Partial<AtomicIo> = {}): void {
  const { rename, unlink } = { ...realIo, ...io };
  const tmp = path.join(path.dirname(target), `.${path.basename(target)}${TEMP_MARKER}${randomBytes(6).toString('hex')}`);
  const fd = openSync(tmp, 'wx'); // never reuses an existing file
  try {
    try {
      writeSync(fd, content, null, 'utf8');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    try {
      rename(tmp, target);
    } catch (e) {
      throw explainRenameError(e, target);
    }
  } catch (e) {
    try {
      unlink(tmp);
    } catch {
      // the process may be dying: cleanupTempFiles removes it at the next start
    }
    throw e;
  }
}

/** Removes temp files left by interrupted writes, in `dir` and its subfolders. Returns how many were removed. */
export function cleanupTempFiles(dir: string): number {
  let removed = 0;
  let entries: import('node:fs').Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      removed += cleanupTempFiles(full); // real directories only: isDirectory() is false for symlinks and junctions
    } else if (entry.isFile() && entry.name.includes(TEMP_MARKER)) {
      try {
        unlinkSync(full);
        removed++;
      } catch {
        // locked by someone: leave it, try again next start
      }
    }
  }
  return removed;
}
