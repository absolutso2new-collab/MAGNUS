import { randomUUID } from 'node:crypto';
import path from 'node:path';

/**
 * Can an ordinary process write into the install folder? Then a program without rights could replace the files of Magnus, and they would get
 * the rights at an elevated start. Only a real attempt tells: one small file, removed at once.
 */
export function checkInstallWritable(dir: string, io: { write(p: string): void; remove(p: string): void }): boolean {
  const probe = path.win32.join(dir, `.magnus-write-check-${randomUUID()}`);
  try {
    io.write(probe);
  } catch {
    return false;
  }
  try {
    io.remove(probe);
  } catch {
    // it could write: that is the answer
  }
  return true;
}
