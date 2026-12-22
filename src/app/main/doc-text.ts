import { inflateSync } from 'node:zlib';
import { readZipEntry, zipNames } from './zip-read.js';

export type DocKind = 'docx' | 'pptx' | 'xlsx' | 'pdf';

export interface DocText {
  ok: boolean;
  text: string;
}

const MAX_XML_BYTES = 8 * 1024 * 1024;
const MAX_STREAM_BYTES = 8 * 1024 * 1024;
const MIN_READABLE = 8;

const ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (s: string): string =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, g: string) => {
    if (g.startsWith('#x') || g.startsWith('#X')) return String.fromCodePoint(parseInt(g.slice(2), 16) || 32);
    if (g.startsWith('#')) return String.fromCodePoint(parseInt(g.slice(1), 10) || 32);
    return ENTITIES[g.toLowerCase()] ?? m;
  });

const tidy = (s: string): string =>
  s
    .split('\n')
    .map((l) => l.replace(/[ \t]+$/g, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

function docx(data: Uint8Array): DocText {
  const xml = readZipEntry(data, 'word/document.xml', MAX_XML_BYTES);
  if (xml === null) return { ok: false, text: 'Не удалось прочитать документ Word: файл повреждён или не docx.' };
  const text = tidy(
    decode(
      xml
        .replace(/<\/w:tc>/g, ' | ')
        .replace(/<\/w:tr>/g, '\n')
        .replace(/<\/w:p>/g, '\n')
        .replace(/<w:tab\/>/g, '\t')
        .replace(/<w:br\/>/g, '\n')
        .replace(/<[^>]+>/g, ''),
    ),
  );
  return text === '' ? { ok: false, text: 'В документе Word нет текста.' } : { ok: true, text };
}

function pptx(data: Uint8Array): DocText {
  const slides = zipNames(data)
    .map((n) => ({ n, num: /^ppt\/slides\/slide(\d+)\.xml$/.exec(n)?.[1] }))
    .filter((x): x is { n: string; num: string } => x.num !== undefined)
    .sort((a, b) => Number(a.num) - Number(b.num));
  if (slides.length === 0) return { ok: false, text: 'Не удалось прочитать презентацию: файл повреждён или не pptx.' };
  const lines: string[] = [];
  for (const s of slides) {
    const xml = readZipEntry(data, s.n, MAX_XML_BYTES) ?? '';
    const parts = [...xml.matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)].map((m) => decode(m[1] ?? ''));
    lines.push(`Слайд ${Number(s.num)}: ${parts.join(' ')}`.trimEnd());
  }
  return { ok: true, text: lines.join('\n') };
}

function xlsx(data: Uint8Array): DocText {
  const xml = readZipEntry(data, 'xl/sharedStrings.xml', MAX_XML_BYTES);
  if (xml === null) return { ok: false, text: 'Не удалось прочитать таблицу: нет общих строк (файл повреждён или в нём только числа).' };
  const strings = [...xml.matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => decode([...(m[1] ?? '').matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1] ?? '').join('')));
  return strings.length === 0 ? { ok: false, text: 'В таблице нет текста.' } : { ok: true, text: strings.join('\n') };
}

const unescapePdf = (s: string): string =>
  s.replace(/\\([nrtbf()\\]|[0-7]{1,3}|\r?\n)/g, (_m, g: string) => {
    if (g === 'n') return '\n';
    if (g === 'r') return '\r';
    if (g === 't') return '\t';
    if (g === 'b') return '\b';
    if (g === 'f') return '\f';
    if (g === '(' || g === ')' || g === '\\') return g;
    if (/^[0-7]+$/.test(g)) return String.fromCharCode(parseInt(g, 8));
    return '';
  });

function pdfStreams(buf: Buffer): string[] {
  const raw = buf.toString('latin1');
  const out: string[] = [];
  const re = /stream\r?\n/g;
  for (let m = re.exec(raw); m !== null; m = re.exec(raw)) {
    const start = m.index + m[0].length;
    const end = raw.indexOf('endstream', start);
    if (end < 0) break;
    const dictStart = raw.lastIndexOf('obj', m.index);
    const dict = raw.slice(dictStart < 0 ? 0 : dictStart, m.index);
    const body = buf.subarray(start, end);
    if (/\/FlateDecode/.test(dict)) {
      try {
        out.push(inflateSync(body, { maxOutputLength: MAX_STREAM_BYTES }).toString('latin1'));
      } catch {
        // an unreadable stream is skipped
      }
    } else if (!/\/Filter/.test(dict)) {
      out.push(body.toString('latin1'));
    }
    re.lastIndex = end;
  }
  return out;
}

function pdfText(content: string): string {
  const lines: string[] = [];
  for (const block of content.matchAll(/BT([\s\S]*?)ET/g)) {
    let line = '';
    const flush = () => {
      if (line.trim() !== '') lines.push(line);
      line = '';
    };
    const body = block[1] ?? '';
    const re = /\[((?:\\.|[^\]\\])*)\]\s*TJ|\(((?:\\.|[^\\)])*)\)\s*(?:Tj|'|")|(-?[\d.]+)\s+(-?[\d.]+)\s+T[dD]|T\*/g;
    for (let m = re.exec(body); m !== null; m = re.exec(body)) {
      if (m[1] !== undefined) {
        for (const s of m[1].matchAll(/\(((?:\\.|[^\\)])*)\)/g)) line += unescapePdf(s[1] ?? '');
      } else if (m[2] !== undefined) {
        line += unescapePdf(m[2]);
      } else {
        flush();
      }
    }
    flush();
  }
  return lines.join('\n');
}

function pdf(data: Uint8Array): DocText {
  const buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (buf.subarray(0, 5).toString('latin1') !== '%PDF-') return { ok: false, text: 'Не удалось прочитать PDF: файл повреждён или это не PDF.' };
  const text = tidy(
    pdfStreams(buf)
      .map(pdfText)
      .filter((t) => t !== '')
      .join('\n'),
  );
  const readable = (text.match(/[\p{L}\p{N}]/gu) ?? []).length;
  if (readable < MIN_READABLE || readable / Math.max(1, text.replace(/\s/g, '').length) < 0.6) {
    return { ok: false, text: 'В PDF нет читаемого текста (скан, картинки или шрифты без текста). Пришлите скриншот страницы: картинки читаются.' };
  }
  return { ok: true, text };
}

export function extractDocText(kind: DocKind, data: Uint8Array): DocText {
  switch (kind) {
    case 'docx':
      return docx(data);
    case 'pptx':
      return pptx(data);
    case 'xlsx':
      return xlsx(data);
    case 'pdf':
      return pdf(data);
  }
}
