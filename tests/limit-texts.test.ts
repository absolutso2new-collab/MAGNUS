import { describe, expect, it } from 'vitest';
import { DEFAULT_LIMITS, LIMIT_KEYS, LIMIT_NAME, validateLimits } from '../src/security/limits.js';
import { HOW_IT_WORKS, LIMIT_GROUPS, LIMIT_UI, MODEL_KINDS, limitWarning } from '../src/app/shared/limit-texts.js';

/** Words of the insides that the owner must never meet in this section. */
const INSIDE = /(?<![а-яё])[Шш]аг|step|\bS\b|local.?first|first.?chunk|cloudStep|localStep|totalMs|chunk|_ms|\bMs\b|облако шаг/i;

describe('"Лимиты запуска": every parameter has human words', () => {
  it('each parameter has a title, one line of meaning, an example, a tooltip and the recommended value', () => {
    for (const key of LIMIT_KEYS) {
      const t = LIMIT_UI[key];
      expect(t.title.length, key).toBeGreaterThan(8);
      expect(t.what.length, key).toBeGreaterThan(30);
      expect(t.what, key).not.toContain('\n');
      expect(t.example.length, key).toBeGreaterThan(8);
      expect(t.tooltip.length, key).toBeGreaterThan(t.what.length - 1);
      expect(t.recommended, key).toBe(DEFAULT_LIMITS[key]); // the recommended value IS the default of the code
    }
  });
  it('no inside terms in any text of the section (titles, lines, examples, tooltips, blocks)', () => {
    const all: string[] = [...Object.values(LIMIT_NAME)];
    for (const key of LIMIT_KEYS) all.push(...Object.values(LIMIT_UI[key]).filter((v): v is string => typeof v === 'string'));
    all.push(...HOW_IT_WORKS, ...LIMIT_GROUPS.flatMap((g) => [g.title, g.lead]), ...Object.values(MODEL_KINDS).flatMap((m) => [m.title, ...m.points]));
    for (const text of all) expect(text, text).not.toMatch(INSIDE);
  });
  it('the display names that main puts into its error messages are the same plain titles', () => {
    for (const key of LIMIT_KEYS) expect(LIMIT_NAME[key]).toBe(LIMIT_UI[key].title);
    const bad = validateLimits({ ...DEFAULT_LIMITS, steps: 0 }, DEFAULT_LIMITS);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error).not.toMatch(INSIDE);
  });
  it('the internal names of the settings are unchanged (compatibility of saved settings and the agent)', () => {
    expect([...LIMIT_KEYS]).toEqual(['steps', 'tokens', 'totalMs', 'cloudFirstChunkMs', 'cloudStepMs', 'localFirstChunkMs', 'localStepMs', 'pages', 'pageChars']);
  });
  it('"Как это работает" is 3 or 4 short lines', () => {
    expect(HOW_IT_WORKS.length).toBeGreaterThanOrEqual(3);
    expect(HOW_IT_WORKS.length).toBeLessThanOrEqual(4);
    for (const line of HOW_IT_WORKS) expect(line.length).toBeLessThan(260);
  });
  it('the local and the cloud model are explained in the owner\'s words', () => {
    const local = MODEL_KINDS.local.points.join(' ');
    expect(local).toMatch(/на этом компьютере/);
    expect(local).toMatch(/бесплатно/);
    expect(local).toMatch(/приватно/);
    expect(local).toMatch(/медленнее/);
    const cloud = MODEL_KINDS.cloud.points.join(' ');
    expect(cloud).toMatch(/быстрее и умнее/);
    expect(cloud).toMatch(/уходит провайдеру/);
    expect(cloud).toMatch(/тратит лимит/);
  });
  it('every parameter belongs to exactly one group', () => {
    const seen = LIMIT_GROUPS.flatMap((g) => g.keys);
    expect([...seen].sort()).toEqual([...LIMIT_KEYS].sort());
  });
});

describe('warnings for values that spend money or quota', () => {
  it('none at the recommended values', () => {
    for (const key of LIMIT_KEYS) expect(limitWarning(key, DEFAULT_LIMITS[key]), key).toBeNull();
  });
  it('a value above the recommended one is marked, for steps, tokens and the total time', () => {
    expect(limitWarning('steps', 25)).toMatch(/расход|лимит|деньги/i);
    expect(limitWarning('tokens', 120_000)).toMatch(/расход|лимит|деньги/i);
    expect(limitWarning('totalMs', 20 * 60_000)).toMatch(/долго|расход/i);
  });
  it('waiting times far above the recommended ones are marked as "долго ждать"; lower values are fine', () => {
    expect(limitWarning('cloudFirstChunkMs', 120_000)).toMatch(/ждать/);
    expect(limitWarning('localStepMs', 1_000_000)).toMatch(/ждать/);
    expect(limitWarning('steps', 5)).toBeNull();
  });
});
