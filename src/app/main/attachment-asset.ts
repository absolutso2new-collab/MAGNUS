import { readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';

const NAME = /^[0-9]{14}-[0-9]+-[^\\/:*?"<>|\u0000-\u001f]{1,80}$/;
const TYPES: Readonly<Record<string, string>> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.bmp': 'image/bmp' };
const MAX_BYTES = 30 * 1024 * 1024;

/**
 * magnus://app/attachment/<file>: only a picture that Magnus itself saved into the inbox (the name has the form of the saved
 * names, the type is a picture, the real path stays inside the inbox). Anything else is refused.
 */
export function resolveAttachment(pathname: string, inboxDir: string): { body: Uint8Array; type: string } | undefined {
  if (/%2e|%2f|%5c|%00/i.test(pathname)) return undefined;
  const m = /^\/attachment\/([^/]+)$/.exec(pathname);
  if (!m) return undefined;
  let name: string;
  try {
    name = decodeURIComponent(m[1]!);
  } catch {
    return undefined;
  }
  const type = TYPES[path.extname(name).toLowerCase()];
  if (type === undefined || !NAME.test(name)) return undefined;
  try {
    const root = realpathSync(inboxDir);
    const real = realpathSync(path.join(root, name));
    if (path.dirname(real) !== root) return undefined;
    const st = statSync(real);
    if (!st.isFile() || st.size > MAX_BYTES) return undefined;
    return { body: new Uint8Array(readFileSync(real)), type };
  } catch {
    return undefined;
  }
}
