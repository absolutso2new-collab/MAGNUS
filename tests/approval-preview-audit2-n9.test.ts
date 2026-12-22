import { describe, expect, it } from 'vitest';
import { showVisibly } from '../src/app/main/approval-preview.js';

// Audit 2, N9: more invisible characters were left unmarked in the approval window.

const label = (cp: number) => `‹U+${cp.toString(16).toUpperCase().padStart(4, '0')}›`;
const cases: Array<[string, number]> = [
  ['combining grapheme joiner', 0x034f],
  ['hangul choseong filler', 0x115f],
  ['hangul jungseong filler', 0x1160],
  ['khmer inherent vowel', 0x17b4],
  ['khmer inherent vowel 2', 0x17b5],
  ['mongolian free variation selector 1', 0x180b],
  ['mongolian free variation selector 3', 0x180d],
  ['braille blank', 0x2800],
  ['hangul filler', 0x3164],
  ['variation selector 1', 0xfe00],
  ['variation selector 16', 0xfe0f],
  ['halfwidth hangul filler', 0xffa0],
  ['tag latin a', 0xe0041],
  ['tag begin', 0xe0001],
  ['cancel tag', 0xe007f],
  ['variation selector 17', 0xe0100],
  ['variation selector 256', 0xe01ef],
];

describe('every invisible character is shown as a label', () => {
  for (const [name, cp] of cases) {
    it(`${name} (U+${cp.toString(16).toUpperCase()})`, () => {
      expect(showVisibly(`a${String.fromCodePoint(cp)}b`)).toBe(`a${label(cp)}b`);
    });
  }
  it('letters, digits, Cyrillic, emoji bodies, newline and tab are not touched', () => {
    expect(showVisibly('отчёт 12\n\tabc 😀')).toBe('отчёт 12\n\tabc 😀');
  });
});
