import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAttachments } from '../src/app/main/attachments.js';

let dir = '';
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'magnus-docs-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function zip(files: Record<string, string>): Uint8Array {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text, 'utf8');
    const body = deflateRawSync(raw);
    const nameBuf = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    parts.push(local, nameBuf, body);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(8, 10);
    c.writeUInt32LE(body.length, 20);
    c.writeUInt32LE(raw.length, 24);
    c.writeUInt16LE(nameBuf.length, 28);
    c.writeUInt32LE(offset, 42);
    central.push(c, nameBuf);
    offset += local.length + nameBuf.length + body.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...parts, cd, end]));
}

const seen: string[] = [];
const vision = {
  read: async (b64: string) => {
    seen.push(b64);
    return { ok: true, text: `текст страницы ${seen.length}` };
  },
};
const make = (pdfPages?: (file: string, max: number) => Promise<string[]>) => createAttachments({ dir: () => dir, vision, now: () => 1_700_000_000_000, ...(pdfPages ? { pdfPages } : {}) });

describe('documents as attachments', () => {
  it('a Word file is read as text', async () => {
    const docx = zip({ 'word/document.xml': '<w:p><w:r><w:t>Акт выполненных работ</w:t></w:r></w:p>' });
    const r = await make().ingest([{ name: 'act.docx', mime: '', data: docx }]);
    expect(r.note).toContain('Акт выполненных работ');
    expect(r.note).toContain('тип="документ"');
  });

  it('a broken Word file arrives with the reason and the saved path', async () => {
    const r = await make().ingest([{ name: 'bad.docx', mime: '', data: new Uint8Array([1, 2, 3]) }]);
    expect(r.note).toMatch(/не удалось прочитать/i);
    expect(r.note).toContain('bad.docx');
  });

  it('a PDF with a text layer is read as text and the vision model is not used', async () => {
    seen.length = 0;
    const pdf = new Uint8Array(Buffer.from('%PDF-1.4\n1 0 obj\n<< /Length 60 >>\nstream\nBT /F1 12 Tf 72 700 Td (Invoice number 4242) Tj ET\nendstream\nendobj\n%%EOF', 'latin1'));
    const r = await make(async () => ['AAAA']).ingest([{ name: 'inv.pdf', mime: 'application/pdf', data: pdf }]);
    expect(r.note).toContain('Invoice number 4242');
    expect(seen).toHaveLength(0);
  });

  it('a scanned PDF is drawn page by page and the vision model reads the pictures', async () => {
    seen.length = 0;
    const scan = new Uint8Array(Buffer.from('%PDF-1.4\n1 0 obj\n<< /Length 30 >>\nstream\nq 100 0 0 100 0 0 cm /Im1 Do Q\nendstream\nendobj\n%%EOF', 'latin1'));
    let asked: { file: string; max: number } | undefined;
    const r = await make(async (file, max) => ((asked = { file, max }), ['UEFHRTE=', 'UEFHRTI='])).ingest([{ name: 'scan.pdf', mime: 'application/pdf', data: scan }]);
    expect(asked?.max).toBe(4);
    expect(path.dirname(asked!.file)).toBe(path.resolve(dir));
    expect(seen).toEqual(['UEFHRTE=', 'UEFHRTI=']);
    expect(r.note).toContain('Страница 1');
    expect(r.note).toContain('текст страницы 2');
  });

  it('a scanned PDF that could not be drawn says what to do instead', async () => {
    const scan = new Uint8Array(Buffer.from('%PDF-1.4\n1 0 obj\n<< /Length 30 >>\nstream\nq 100 0 0 100 0 0 cm /Im1 Do Q\nendstream\nendobj\n%%EOF', 'latin1'));
    const r = await make(async () => {
      throw new Error('нет окна');
    }).ingest([{ name: 'scan.pdf', mime: 'application/pdf', data: scan }]);
    expect(r.note).toMatch(/скриншот/i);
  });
});
