import { describe, expect, it } from 'vitest';
import { addFiles, MAX_ATTACH, MAX_ATTACH_BYTES, toPayload } from '../src/app/renderer/attach-files.js';

const file = (name: string, size = 3, type = 'text/plain') => new File([new Uint8Array(size)], name, { type });

describe('addFiles', () => {
  it('adds files up to the limit and says why the rest was left', () => {
    const many = Array.from({ length: MAX_ATTACH + 2 }, (_, i) => file(`a${i}.txt`));
    const r = addFiles([], many);
    expect(r.files).toHaveLength(MAX_ATTACH);
    expect(r.error).toMatch(/не больше/);
  });

  it('refuses a file that is too large, keeps the others', () => {
    const big = file('big.zip', 1);
    Object.defineProperty(big, 'size', { value: MAX_ATTACH_BYTES + 1 });
    const r = addFiles([file('ok.txt')], [big, file('b.txt')]);
    expect(r.files.map((f) => f.name)).toEqual(['ok.txt', 'b.txt']);
    expect(r.error).toMatch(/слишком большой/);
  });

  it('no error when everything fits', () => {
    expect(addFiles([], [file('a.txt')]).error).toBeNull();
  });
});

describe('toPayload', () => {
  it('turns files into name, type and bytes', async () => {
    const [p] = await toPayload([new File([new Uint8Array([1, 2, 3])], 'a.png', { type: 'image/png' })]);
    expect(p).toMatchObject({ name: 'a.png', mime: 'image/png' });
    expect(Array.from(p!.data)).toEqual([1, 2, 3]);
  });

  it('gives a pasted picture without a name a name', async () => {
    const [p] = await toPayload([new File([new Uint8Array([1])], '', { type: 'image/png' })]);
    expect(p!.name).toBe('image.png');
  });
});
