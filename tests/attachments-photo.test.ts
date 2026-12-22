import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanOcr, createAttachments } from '../src/app/main/attachments.js';

let dir = '';
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'magnus-photo-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const png = { name: 'cat.png', mime: 'image/png', data: new Uint8Array([1, 2, 3]) };
const ocr = (text: string) => ({ read: async () => ({ ok: true, text }) });

describe('cleanOcr', () => {
  it('keeps real text', () => {
    expect(cleanOcr('Чек на 540 рублей')).toBe('Чек на 540 рублей');
    expect(cleanOcr('Invoice 42, total 990')).toBe('Invoice 42, total 990');
  });
  it('drops empty answers, "no text" answers and an echo of the question', () => {
    expect(cleanOcr('')).toBe('');
    expect(cleanOcr('Текст на изображении не обнаружен.')).toBe('');
    expect(cleanOcr('Оупиши – что на вобравах не с дчнием и галюйе. Перепиши – что на кело оше в')).toBe('');
    expect(cleanOcr('а б')).toBe('');
  });
});

describe('a photo with no text', () => {
  it('says plainly that there is no readable text and that the OCR model cannot describe photos', async () => {
    const r = await createAttachments({ dir: () => dir, vision: ocr('Оупиши – что на вобравах. Перепиши – что на кело'), now: () => 1 }).ingest([png]);
    expect(r.note).toMatch(/нет читаемого текста|не найдено/i);
    expect(r.note).toMatch(/модель описания/i);
    expect(r.note).not.toContain('вобравах');
    expect(r.display).not.toContain('вобравах');
  });

  it('with a describing model the answer of that model is what the main model gets', async () => {
    const asked: string[] = [];
    const describeModel = {
      available: () => true,
      read: async (_b: string, q?: string) => (asked.push(q ?? ''), { ok: true, text: 'Серый полосатый кот смотрит снизу вверх, на фоне светлая стена.' }),
    };
    const r = await createAttachments({ dir: () => dir, vision: ocr('Текст на изображении не обнаружен.'), describe: describeModel, now: () => 1 }).ingest([png]);
    expect(r.note).toContain('Серый полосатый кот');
    expect(r.note).not.toMatch(/нет читаемого текста/i);
    expect(r.display).toContain('Серый полосатый кот');
    expect(asked[0]).toMatch(/Опиши/);
  });

  it('both the description and the text are given when the picture has both', async () => {
    const r = await createAttachments({ dir: () => dir, vision: ocr('Чек на 540 рублей'), describe: { available: () => true, read: async () => ({ ok: true, text: 'Фото чека на столе.' }) }, now: () => 1 }).ingest([png]);
    expect(r.note).toContain('Фото чека на столе.');
    expect(r.note).toContain('Чек на 540 рублей');
  });

  it('a describing model that is not chosen is not asked', async () => {
    let asked = 0;
    const r = await createAttachments({ dir: () => dir, vision: ocr('Чек на 540 рублей'), describe: { available: () => false, read: async () => (asked++, { ok: true, text: 'x' }) }, now: () => 1 }).ingest([png]);
    expect(asked).toBe(0);
    expect(r.note).toContain('Чек на 540 рублей');
  });

  it('big pictures are shrunk before they go to the models', async () => {
    let seen = '';
    const shrink = (_d: Uint8Array) => new Uint8Array([9, 9]);
    await createAttachments({ dir: () => dir, vision: { read: async (b: string) => ((seen = b), { ok: true, text: 'Чек на 540 рублей' }) }, shrink, now: () => 1 }).ingest([png]);
    expect(seen).toBe(Buffer.from([9, 9]).toString('base64'));
  });
});
