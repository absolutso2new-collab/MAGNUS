import { deflateRawSync, deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { extractDocText } from '../src/app/main/doc-text.js';
import { readZipEntry } from '../src/app/main/zip-read.js';

function zip(files: Record<string, string>, store = false): Uint8Array {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text, 'utf8');
    const body = store ? raw : deflateRawSync(raw);
    const nameBuf = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(store ? 0 : 8, 8);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    parts.push(local, nameBuf, body);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(store ? 0 : 8, 10);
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

describe('readZipEntry', () => {
  it('reads deflated and stored entries', () => {
    expect(readZipEntry(zip({ 'a.txt': 'привет' }), 'a.txt', 1000)).toBe('привет');
    expect(readZipEntry(zip({ 'a.txt': 'hello' }, true), 'a.txt', 1000)).toBe('hello');
  });
  it('returns null for a missing entry or a file that is not an archive', () => {
    expect(readZipEntry(zip({ 'a.txt': 'x' }), 'b.txt', 1000)).toBeNull();
    expect(readZipEntry(new Uint8Array([1, 2, 3]), 'a.txt', 1000)).toBeNull();
  });
  it('an entry that unpacks to more than the limit is refused (no zip bombs)', () => {
    expect(readZipEntry(zip({ 'big.xml': 'a'.repeat(100_000) }), 'big.xml', 1000)).toBeNull();
  });
});

describe('docx', () => {
  const docx = zip({ 'word/document.xml': '<w:document><w:body><w:p><w:r><w:t>Договор №5</w:t></w:r></w:p><w:p><w:r><w:t xml:space="preserve">Сумма: </w:t></w:r><w:r><w:t>1 000 &amp; больше</w:t></w:r></w:p></w:body></w:document>' });
  it('gives the paragraphs as lines', () => {
    const r = extractDocText('docx', docx);
    expect(r.ok).toBe(true);
    expect(r.text).toBe('Договор №5\nСумма: 1 000 & больше');
  });
  it('a broken file says so', () => {
    expect(extractDocText('docx', new Uint8Array([1, 2, 3])).ok).toBe(false);
  });
});

describe('pptx and xlsx', () => {
  it('pptx: the text of the slides in order', () => {
    const pptx = zip({
      'ppt/slides/slide2.xml': '<p:sld><a:t>Второй</a:t></p:sld>',
      'ppt/slides/slide1.xml': '<p:sld><a:t>Первый</a:t><a:t>слайд</a:t></p:sld>',
    });
    const r = extractDocText('pptx', pptx);
    expect(r.text).toBe('Слайд 1: Первый слайд\nСлайд 2: Второй');
  });
  it('xlsx: the strings of the table', () => {
    const xlsx = zip({ 'xl/sharedStrings.xml': '<sst><si><t>Имя</t></si><si><t>Цена</t></si></sst>' });
    const r = extractDocText('xlsx', xlsx);
    expect(r.ok).toBe(true);
    expect(r.text).toContain('Имя');
    expect(r.text).toContain('Цена');
  });
});

describe('pdf', () => {
  const pdf = (content: string, compress: boolean): Uint8Array => {
    const body = compress ? deflateSync(Buffer.from(content, 'latin1')) : Buffer.from(content, 'latin1');
    return new Uint8Array(Buffer.concat([Buffer.from(`%PDF-1.4\n1 0 obj\n<< /Length ${body.length}${compress ? ' /Filter /FlateDecode' : ''} >>\nstream\n`, 'latin1'), body, Buffer.from('\nendstream\nendobj\n%%EOF', 'latin1')]));
  };
  it('reads the text of a simple page, compressed or not', () => {
    for (const compress of [false, true]) {
      const r = extractDocText('pdf', pdf('BT /F1 12 Tf 72 700 Td (Invoice 42) Tj 0 -14 Td [(Total: ) -20 (990)] TJ ET', compress));
      expect(r.ok, String(compress)).toBe(true);
      expect(r.text).toContain('Invoice 42');
      expect(r.text).toContain('Total: 990');
    }
  });
  it('a page with no readable text says it needs a picture', () => {
    const r = extractDocText('pdf', pdf('q 100 0 0 100 0 0 cm /Im1 Do Q', false));
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/скриншот|картинк/i);
  });
});
