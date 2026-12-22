export const MAX_ATTACH = 8;
export const MAX_ATTACH_BYTES = 25 * 1024 * 1024;

export interface AttachPayload {
  name: string;
  mime: string;
  data: Uint8Array<ArrayBuffer>;
}

export function addFiles(current: readonly File[], incoming: readonly File[]): { files: File[]; error: string | null } {
  const files = [...current];
  let error: string | null = null;
  for (const f of incoming) {
    if (f.size > MAX_ATTACH_BYTES) {
      error = `Файл «${f.name || 'без имени'}» слишком большой (больше ${MAX_ATTACH_BYTES / 1024 / 1024} МБ).`;
      continue;
    }
    if (files.length >= MAX_ATTACH) {
      error = `Можно приложить не больше ${MAX_ATTACH} файлов за раз.`;
      break;
    }
    files.push(f);
  }
  return { files, error };
}

export function filesOf(data: DataTransfer | null): File[] {
  if (!data) return [];
  const fromFiles = Array.from(data.files ?? []);
  if (fromFiles.length > 0) return fromFiles;
  const out: File[] = [];
  for (const item of Array.from(data.items ?? [])) {
    if (item.kind !== 'file') continue;
    const f = item.getAsFile();
    if (f) out.push(f);
  }
  return out;
}

const extOfType = (type: string): string => {
  const sub = type.split('/')[1] ?? '';
  return sub === 'jpeg' ? 'jpg' : sub.replace(/[^a-z0-9]/gi, '') || 'bin';
};

export async function toPayload(files: readonly File[]): Promise<AttachPayload[]> {
  const out: AttachPayload[] = [];
  for (const f of files) {
    const name = f.name !== '' ? f.name : `${f.type.startsWith('image/') ? 'image' : 'file'}.${extOfType(f.type)}`;
    out.push({ name, mime: f.type, data: new Uint8Array(await f.arrayBuffer()) });
  }
  return out;
}

export const sizeLabel = (n: number): string => (n < 1024 ? `${n} Б` : n < 1024 * 1024 ? `${Math.round(n / 1024)} КБ` : `${(n / 1024 / 1024).toFixed(1)} МБ`);
