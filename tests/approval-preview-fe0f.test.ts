import { describe, expect, it } from 'vitest';
import { showVisibly } from '../src/app/main/approval-preview.js';

// U+FE0F ("show as a picture") is invisible. After an emoji it is normal and not marked; anywhere else it still is.

const FE0F = '️';
const mark = '‹U+FE0F›';

describe('U+FE0F in the approval window', () => {
  it.each([
    ['heart', '❤'],
    ['warning sign', '⚠'],
    ['copyright sign', '©'],
    ['sun behind cloud', '☁'],
    ['a pictograph (surrogate pair)', '\u{1F44D}'],
  ])('after %s it is not marked', (_name, emoji) => {
    expect(showVisibly(`a${emoji}${FE0F}b`)).toBe(`a${emoji}${FE0F}b`);
  });

  it('after an ordinary letter, a space or at the start it is marked', () => {
    expect(showVisibly(`a${FE0F}b`)).toBe(`a${mark}b`);
    expect(showVisibly(`a ${FE0F}b`)).toBe(`a ${mark}b`);
    expect(showVisibly(`${FE0F}b`)).toBe(`${mark}b`);
  });

  it('a second one in a row is marked: only the first belongs to the emoji', () => {
    expect(showVisibly(`❤${FE0F}${FE0F}`)).toBe(`❤${FE0F}${mark}`);
  });

  it('the other variation selectors stay marked even after an emoji', () => {
    expect(showVisibly('❤︎')).toBe('❤‹U+FE0E›');
    expect(showVisibly('❤︀')).toBe('❤‹U+FE00›');
    expect(showVisibly('\u{1F44D}\u{E0100}')).toBe('\u{1F44D}‹U+E0100›');
  });

  it('a hidden character between the emoji and U+FE0F does not hide the selector', () => {
    expect(showVisibly(`❤​${FE0F}`)).toBe(`❤‹U+200B›${mark}`);
  });
});
