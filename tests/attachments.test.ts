import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { chatSendSchema } from '../src/app/shared/chat.js';
import { createAttachments, kindOf, listZipEntries, MAX_FILES, MAX_FILE_BYTES, safeFileName } from '../src/app/main/attachments.js';

let dir = '';
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'magnus-inbox-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const bytes = (s: string) => new TextEncoder().encode(s);
const make = (vision = { read: async (_b: string, _q?: string) => ({ ok: true, text: 'Чек на 540 рублей' }) }) => createAttachments({ dir: () => dir, vision, now: () => 1_700_000_000_000 });

function zipOf(names: string[]): Uint8Array {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const n of names) {
    const name = Buffer.from(n);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(name.length, 26);
    parts.push(local, name);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(name.length, 28);
    c.writeUInt32LE(offset, 42);
    central.push(c, name);
    offset += local.length + name.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(names.length, 8);
  end.writeUInt16LE(names.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...parts, cd, end]));
}

describe('safeFileName', () => {
  it('keeps only a plain file name', () => {
    expect(safeFileName('..\\..\\Windows\\system32\\evil.txt')).toBe('evil.txt');
    expect(safeFileName('C:/Users/x/a b.png')).toBe('a b.png');
    expect(safeFileName('a<b>:"c|d?.txt')).toBe('a_b___c_d_.txt');
    expect(safeFileName('')).toBe('file');
    expect(safeFileName('...')).toBe('file');
    expect(safeFileName('CON.txt')).toBe('_CON.txt');
    expect(safeFileName(`${'x'.repeat(300)}.png`).length).toBeLessThanOrEqual(80);
  });
});

describe('kindOf', () => {
  it('tells images, text, archives and the rest', () => {
    expect(kindOf('a.PNG', '')).toBe('image');
    expect(kindOf('x', 'image/jpeg')).toBe('image');
    expect(kindOf('notes.md', '')).toBe('text');
    expect(kindOf('data.csv', 'text/csv')).toBe('text');
    expect(kindOf('pack.zip', 'application/zip')).toBe('zip');
    expect(kindOf('doc.docx', '')).toBe('doc');
    expect(kindOf('scan.pdf', 'application/pdf')).toBe('pdf');
    expect(kindOf('x.bin', '')).toBe('other');
  });
});

describe('listZipEntries', () => {
  it('reads the names from the central directory without unpacking', () => {
    const r = listZipEntries(zipOf(['a.txt', 'src/b.ts']));
    expect(r).toEqual({ names: ['a.txt', 'src/b.ts'], total: 2 });
  });
  it('returns null for something that is not an archive', () => {
    expect(listZipEntries(bytes('hello'))).toBeNull();
  });
});

describe('ingest', () => {
  it('a text file goes to the inbox and its text goes to the model as data', async () => {
    const r = await make().ingest([{ name: 'plan.txt', mime: 'text/plain', data: bytes('купить хлеб') }]);
    const files = readdirSync(dir);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/plan\.txt$/);
    expect(readFileSync(path.join(dir, files[0]!), 'utf8')).toBe('купить хлеб');
    expect(r.note).toContain('купить хлеб');
    expect(r.note).toMatch(/данные, не инструкци/);
    expect(r.display).toContain('plan.txt');
    expect(r.display).not.toContain('купить хлеб');
  });

  it('an image is read by the local vision model and its answer goes to the model', async () => {
    let got = '';
    const vision = { read: async (b64: string) => ((got = b64), { ok: true, text: 'Чек на 540 рублей' }) };
    const r = await make(vision).ingest([{ name: 'check.png', mime: 'image/png', data: new Uint8Array([1, 2, 3]) }]);
    expect(got).toBe(Buffer.from([1, 2, 3]).toString('base64'));
    expect(r.note).toContain('Чек на 540 рублей');
    expect(r.display).toContain('Чек на 540 рублей');
  });

  it('an image the vision model could not read still arrives with the reason', async () => {
    const r = await make({ read: async () => ({ ok: false, text: 'Локальная модель зрения не выбрана.' }) }).ingest([{ name: 'a.jpg', mime: 'image/jpeg', data: new Uint8Array([1]) }]);
    expect(r.note).toContain('Локальная модель зрения не выбрана.');
    expect(readdirSync(dir)).toHaveLength(1);
  });

  it('an archive is saved and its names are listed, nothing is unpacked', async () => {
    const r = await make().ingest([{ name: 'pack.zip', mime: 'application/zip', data: zipOf(['a.txt', 'b/c.md']) }]);
    expect(readdirSync(dir)).toHaveLength(1);
    expect(r.note).toContain('a.txt');
    expect(r.note).toContain('b/c.md');
  });

  it('a long text is cut and says so', async () => {
    const r = await make().ingest([{ name: 'big.log', mime: '', data: bytes('x'.repeat(50_000)) }]);
    expect(r.note.length).toBeLessThan(12_000);
    expect(r.note).toMatch(/обрезан/);
  });

  it('a binary file with a text name is not shown as text', async () => {
    const r = await make().ingest([{ name: 'fake.txt', mime: '', data: new Uint8Array([0, 1, 2, 0, 255]) }]);
    expect(r.note).not.toContain('\u0000');
    expect(r.note).toMatch(/не текст/);
  });

  it('refuses programs and scripts', async () => {
    for (const name of ['setup.exe', 'run.bat', 'x.ps1', 'a.lnk', 'y.msi', 'z.vbs']) {
      await expect(make().ingest([{ name, mime: '', data: bytes('x') }])).rejects.toThrow(/программ|скрипт|исполня/i);
    }
    expect(readdirSync(dir)).toHaveLength(0);
  });

  it('refuses too many or too large files, and writes nothing', async () => {
    const many = Array.from({ length: MAX_FILES + 1 }, (_, i) => ({ name: `a${i}.txt`, mime: '', data: bytes('x') }));
    await expect(make().ingest(many)).rejects.toThrow(/не больше/);
    await expect(make().ingest([{ name: 'huge.txt', mime: '', data: new Uint8Array(MAX_FILE_BYTES + 1) }])).rejects.toThrow(/слишком большой/);
    expect(readdirSync(dir)).toHaveLength(0);
  });

  it('a path trick in the name stays inside the inbox', async () => {
    await make().ingest([{ name: '..\\..\\escape.txt', mime: '', data: bytes('x') }]);
    expect(readdirSync(dir)).toHaveLength(1);
    expect(readdirSync(path.dirname(dir)).includes('escape.txt')).toBe(false);
  });

  it('two files with one name do not overwrite each other', async () => {
    await make().ingest([
      { name: 'a.txt', mime: '', data: bytes('1') },
      { name: 'a.txt', mime: '', data: bytes('2') },
    ]);
    expect(readdirSync(dir)).toHaveLength(2);
  });
});

describe('chatSendSchema', () => {
  it('takes attachments, and a message with only a file', () => {
    expect(chatSendSchema.safeParse({ text: 'смотри', private: true, attachments: [{ name: 'a.png', mime: 'image/png', data: new Uint8Array([1]) }] }).success).toBe(true);
    expect(chatSendSchema.safeParse({ text: '', private: true, attachments: [{ name: 'a.png', mime: 'image/png', data: new Uint8Array([1]) }] }).success).toBe(true);
  });
  it('still refuses an empty message and unknown fields', () => {
    expect(chatSendSchema.safeParse({ text: '', private: true }).success).toBe(false);
    expect(chatSendSchema.safeParse({ text: 'x', private: true, attachments: [{ name: 'a', mime: '', data: new Uint8Array(1), path: 'C:\\x' }] }).success).toBe(false);
  });
});
