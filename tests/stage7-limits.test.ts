import { describe, expect, it } from 'vitest';
import { clampLimits, DEFAULT_LIMITS, LIMIT_FLOORS, resolveStoredLimits, validateLimits } from '../src/security/limits.js';
import { LIMIT_GROUPS, LIMIT_UI, shownValue } from '../src/app/shared/limit-texts.js';

describe('launch limits of the browser: pages per request and the length of a page', () => {
  it('the defaults keep one page call near 3000 tokens (about 3 characters per token)', () => {
    expect(DEFAULT_LIMITS.pages).toBe(6);
    expect(DEFAULT_LIMITS.pageChars).toBe(9_000);
    expect(DEFAULT_LIMITS.pageChars / 3).toBeLessThanOrEqual(3_000);
  });
  it('limits saved before this stage (without the two new keys) are not damaged: they take the ceiling', () => {
    const old = JSON.stringify({ steps: 10, tokens: 20_000, totalMs: 100_000, cloudFirstChunkMs: 5_000, cloudStepMs: 20_000, localFirstChunkMs: 5_000, localStepMs: 20_000 });
    const r = resolveStoredLimits(old, DEFAULT_LIMITS);
    expect(r.damaged).toBe(false);
    expect(r.limits).toMatchObject({ steps: 10, pages: DEFAULT_LIMITS.pages, pageChars: DEFAULT_LIMITS.pageChars });
  });
  it('the owner can only lower them, within the floor', () => {
    expect(validateLimits({ ...DEFAULT_LIMITS, pages: 2, pageChars: 3_000 }, DEFAULT_LIMITS).ok).toBe(true);
    expect(validateLimits({ ...DEFAULT_LIMITS, pages: 7 }, DEFAULT_LIMITS).ok).toBe(false);
    expect(validateLimits({ ...DEFAULT_LIMITS, pageChars: 90_000 }, DEFAULT_LIMITS).ok).toBe(false);
    expect(validateLimits({ ...DEFAULT_LIMITS, pages: 0 }, DEFAULT_LIMITS).ok).toBe(false);
    expect(validateLimits({ ...DEFAULT_LIMITS, pageChars: LIMIT_FLOORS.pageChars - 1 }, DEFAULT_LIMITS).ok).toBe(false);
  });
  it('the agent side never goes above the ceiling or below the floor', () => {
    expect(clampLimits({ pages: 500, pageChars: 10_000_000 }, DEFAULT_LIMITS)).toMatchObject({ pages: 6, pageChars: 9_000 });
    expect(clampLimits({ pages: -3, pageChars: 1 }, DEFAULT_LIMITS)).toMatchObject({ pages: 1, pageChars: 1_500 });
    expect(clampLimits(undefined, DEFAULT_LIMITS)).toMatchObject({ pages: 6, pageChars: 9_000 });
  });
  it('the screen has a group with plain labels and example values; the numbers are not shown as seconds', () => {
    const g = LIMIT_GROUPS.find((x) => x.id === 'web');
    expect(g?.keys).toEqual(['pages', 'pageChars']);
    expect(LIMIT_UI.pages.title).toBe('Страниц из интернета за один запрос');
    expect(LIMIT_UI.pageChars.title).toBe('Максимальная длина страницы за один вызов (знаков)');
    expect(LIMIT_UI.pages.example).toMatch(/Пример/);
    expect(shownValue('pages', 6)).toBe('6');
    expect(shownValue('pageChars', 9000)).toBe('9000');
  });
});
