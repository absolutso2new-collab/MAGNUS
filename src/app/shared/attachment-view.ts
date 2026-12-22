export interface AttachmentView {
  name: string;
  size: string;
  file: string;
  seen: string | undefined;
  image: boolean;
}

const IMAGE_EXT = /\.(png|jpe?g|webp|gif|bmp)$/i;
const HEADER = /\[Вложение: (.+), ([^,\]]+ (?:Б|КБ|МБ)), сохранён: ([^\]]+)\](?:\nЧто прочитала модель зрения: ([^\n]*))?/g;

/** The message of the owner as it was stored: his text, then one block per attachment (see attachments.ts). */
export function parseAttachments(text: string): { body: string; items: AttachmentView[] } {
  const items: AttachmentView[] = [];
  for (const m of text.matchAll(HEADER)) {
    const file = (m[3] ?? '').split(/[\\/]/).pop() ?? '';
    items.push({ name: m[1] ?? '', size: m[2] ?? '', file, seen: m[4] !== undefined && m[4] !== '' ? m[4] : undefined, image: IMAGE_EXT.test(file) });
  }
  if (items.length === 0) return { body: text, items };
  return { body: text.replace(HEADER, '').trim(), items };
}
