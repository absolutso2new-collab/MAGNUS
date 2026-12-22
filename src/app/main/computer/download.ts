import { createWriteStream, existsSync, mkdirSync, unlinkSync } from 'node:fs';
import path from 'node:path';

export interface DownloadResult {
  ok: boolean;
  /** Where the file is, when it was saved. */
  file?: string;
  bytes?: number;
  text: string;
}

const MAX_BYTES = 8 * 1024 * 1024 * 1024;
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/** A file name that Windows takes: no folders, no reserved names, no characters of a path. */
export function safeFileName(raw: string): string {
  const base = raw.replace(/[\u0000-\u001f<>:"/\\|?*]+/g, '_').replace(/[. ]+$/, '').trim().slice(0, 180);
  return base === '' || RESERVED.test(base) ? 'download' : base;
}

/** The name the server or the address gives the file. */
export function nameFromResponse(url: string, disposition: string | null): string {
  const star = /filename\*\s*=\s*(?:UTF-8'')?([^;]+)/i.exec(disposition ?? '');
  if (star) {
    try {
      return safeFileName(decodeURIComponent(star[1]!.trim().replace(/^"|"$/g, '')));
    } catch {
      // falls through to the plain name
    }
  }
  const plain = /filename\s*=\s*"?([^";]+)"?/i.exec(disposition ?? '');
  if (plain) return safeFileName(plain[1]!.trim());
  let last = '';
  try {
    last = decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).pop() ?? '');
  } catch {
    last = '';
  }
  return safeFileName(last);
}

/** A free name in the folder: "file.exe", then "file (1).exe" and so on. Nothing is ever overwritten. */
export function freePath(dir: string, name: string, exists: (p: string) => boolean = existsSync): string {
  const ext = path.win32.extname(name);
  const stem = name.slice(0, name.length - ext.length);
  let candidate = path.win32.join(dir, name);
  for (let i = 1; exists(candidate) && i < 1000; i++) candidate = path.win32.join(dir, `${stem} (${i})${ext}`);
  return candidate;
}

/** Saves the body of a web address into the folder of downloads. The page of an error (not 2xx) is not saved. */
export async function downloadFile(o: { url: string; name?: string | undefined; dir: string; fetch: typeof fetch; signal?: AbortSignal; maxBytes?: number }): Promise<DownloadResult> {
  const limit = o.maxBytes ?? MAX_BYTES;
  let res: Response;
  try {
    res = await o.fetch(o.url, { redirect: 'follow', ...(o.signal ? { signal: o.signal } : {}) });
  } catch (e) {
    return { ok: false, text: `Не удалось скачать: ${e instanceof Error ? e.message.slice(0, 200) : 'ошибка сети'}` };
  }
  if (!res.ok || res.body === null) return { ok: false, text: `Не удалось скачать: сервер ответил кодом ${res.status}.` };
  const declared = Number(res.headers.get('content-length') ?? '0');
  if (declared > limit) return { ok: false, text: 'Файл слишком большой для скачивания этим инструментом.' };
  mkdirSync(o.dir, { recursive: true });
  const file = freePath(o.dir, o.name !== undefined ? safeFileName(o.name) : nameFromResponse(res.url || o.url, res.headers.get('content-disposition')));
  const out = createWriteStream(file, { flags: 'wx' });
  let bytes = 0;
  const fail = (text: string): DownloadResult => {
    out.destroy();
    try {
      unlinkSync(file);
    } catch {
      // nothing was written
    }
    return { ok: false, text };
  };
  try {
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) {
        await reader.cancel().catch(() => undefined);
        return fail('Файл слишком большой для скачивания этим инструментом.');
      }
      if (!out.write(value)) await new Promise<void>((resolve) => out.once('drain', () => resolve()));
    }
    await new Promise<void>((resolve, reject) => {
      out.once('error', reject);
      out.end(() => resolve());
    });
  } catch (e) {
    return fail(`Скачивание прервалось: ${e instanceof Error ? e.message.slice(0, 200) : 'ошибка'}`);
  }
  return { ok: true, file, bytes, text: `Скачано: ${file} (${bytes} байт).` };
}
