import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveAttachment } from '../src/app/main/attachment-asset.js';

describe('resolveAttachment (the pictures the window may ask for)', () => {
  let inbox = '';
  const make = () => {
    const root = mkdtempSync(path.join(tmpdir(), 'magnus-asset-'));
    inbox = path.join(root, 'inbox');
    mkdirSync(inbox);
    writeFileSync(path.join(inbox, '20261110211251-1-image.png'), new Uint8Array([1, 2, 3]));
    writeFileSync(path.join(inbox, '20261110211251-2-notes.txt'), 'secret');
    writeFileSync(path.join(root, 'outside.png'), new Uint8Array([9]));
    return root;
  };

  it('serves a picture of the inbox and nothing else', () => {
    const root = make();
    try {
      expect(resolveAttachment('/attachment/20261110211251-1-image.png', inbox)).toMatchObject({ type: 'image/png' });
      expect(resolveAttachment('/attachment/20261110211251-2-notes.txt', inbox)).toBeUndefined();
      expect(resolveAttachment('/attachment/..%2Foutside.png', inbox)).toBeUndefined();
      expect(resolveAttachment('/attachment/../outside.png', inbox)).toBeUndefined();
      expect(resolveAttachment('/attachment/20261110211251-9-missing.png', inbox)).toBeUndefined();
      expect(resolveAttachment('/attachment/image.png', inbox)).toBeUndefined();
      expect(resolveAttachment('/other/20261110211251-1-image.png', inbox)).toBeUndefined();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
