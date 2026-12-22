import { randomInt, timingSafeEqual } from 'node:crypto';
import { CODE_LENGTH, type ChallengeBitmap } from '../app/shared/challenge.js';

export { CODE_LENGTH, type ChallengeBitmap };

/**
 * A one-time code that only the owner can read (audit F2).
 *
 * A script that the agent started can click in our windows (SendInput, PostMessage, UI Automation): to a window such a click looks
 * like the owner's. It cannot read the code: the code is sent to the window as a picture of bits (never as text), the window is
 * hidden from screen capture (setContentProtection) and the picture is drawn on a canvas that has no accessible text. Where the code is
 * required, the click alone approves nothing: the owner types the code he sees. A wrong code three times declines the request.
 *
 * What this does not stop: a program that reads the memory of our renderer or main process, a driver that injects input below the
 * window system, and an owner who types the code for somebody else. See docs/ADMIN-MODE.md.
 */

export const CODE_PATTERN = /^\d{5}$/;
export const MAX_CODE_ATTEMPTS = 3;

export type Rand = (n: number) => number;
const defaultRand: Rand = (n) => randomInt(n);

const GLYPHS: Record<string, readonly string[]> = {
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00010', '00100', '01000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
};

const GLYPH_W = 5;
const GLYPH_H = 7;
const GAP = 1;
const MARGIN = 1;
const JITTER = 2;
const WIDTH = MARGIN * 2 + CODE_LENGTH * GLYPH_W + (CODE_LENGTH - 1) * GAP;
const HEIGHT = MARGIN * 2 + GLYPH_H + JITTER;

export function newCode(rand: Rand = defaultRand): string {
  let s = '';
  for (let i = 0; i < CODE_LENGTH; i++) s += String(rand(10));
  return s;
}

/** Draws the digits; every digit sits a little higher or lower (0 to 2 pixels) so that the picture is not a fixed grid. */
export function renderChallenge(code: string, rand: Rand = defaultRand): ChallengeBitmap {
  const cells = new Array<string>(WIDTH * HEIGHT).fill('0');
  [...code].slice(0, CODE_LENGTH).forEach((ch, i) => {
    const glyph = GLYPHS[ch];
    if (!glyph) return;
    const x0 = MARGIN + i * (GLYPH_W + GAP);
    const y0 = MARGIN + rand(JITTER + 1);
    glyph.forEach((row, y) => [...row].forEach((c, x) => void (c === '1' && (cells[(y0 + y) * WIDTH + x0 + x] = '1'))));
  });
  return { w: WIDTH, h: HEIGHT, bits: cells.join('') };
}

/** The reverse of renderChallenge: what the owner would read. Used by the tests and as a check of the picture. */
export function decodeChallenge(bm: ChallengeBitmap): string {
  let out = '';
  for (let i = 0; i < CODE_LENGTH; i++) {
    const x0 = MARGIN + i * (GLYPH_W + GAP);
    let found = '?';
    for (const [digit, glyph] of Object.entries(GLYPHS)) {
      for (let jy = 0; jy <= JITTER && found === '?'; jy++) {
        const y0 = MARGIN + jy;
        let same = true;
        for (let y = 0; y < GLYPH_H && same; y++) for (let x = 0; x < GLYPH_W && same; x++) same = (bm.bits[(y0 + y) * bm.w + x0 + x] === '1') === (glyph[y]![x] === '1');
        if (same) found = digit;
      }
      if (found !== '?') break;
    }
    out += found;
  }
  return out;
}

export function codesMatch(expected: string, typed: string): boolean {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(typed, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}
