import { describe, expect, it } from 'vitest';
import { ceilingFromEnv, clampLimits, DEFAULT_LIMITS, LIMIT_FLOORS, LIMIT_KEYS, resolveStoredLimits, validateLimits, type Limits } from '../src/security/limits.js';

const C = DEFAULT_LIMITS;

describe('the ceiling (values from ARCHITECTURE.md and the config)', () => {
  it('defaults: 20 steps, 60 000 tokens, 5 minutes, cloud 15 s / 60 s, local 60 s / 180 s', () => {
    expect(DEFAULT_LIMITS).toEqual({ steps: 20, tokens: 60_000, totalMs: 300_000, cloudFirstChunkMs: 15_000, cloudStepMs: 60_000, localFirstChunkMs: 60_000, localStepMs: 180_000, pages: 6, pageChars: 9_000 });
    expect(LIMIT_KEYS).toHaveLength(9);
  });
  it('no environment: the defaults', () => {
    expect(ceilingFromEnv({})).toEqual(DEFAULT_LIMITS);
  });
  it('MAGNUS_MAX_STEPS moves the step ceiling, but only inside 15..25 (the architecture range)', () => {
    expect(ceilingFromEnv({ MAGNUS_MAX_STEPS: '25' }).steps).toBe(25);
    expect(ceilingFromEnv({ MAGNUS_MAX_STEPS: '15' }).steps).toBe(15);
    expect(() => ceilingFromEnv({ MAGNUS_MAX_STEPS: '26' })).toThrow();
    expect(() => ceilingFromEnv({ MAGNUS_MAX_STEPS: '5' })).toThrow();
  });
});

describe('validateLimits: only DOWN from the ceiling', () => {
  it('the ceiling itself is accepted', () => {
    expect(validateLimits(C, C)).toEqual({ ok: true, limits: C });
  });
  it('a lower value is accepted', () => {
    const r = validateLimits({ ...C, steps: 5, tokens: 20_000, totalMs: 60_000 }, C);
    expect(r).toMatchObject({ ok: true, limits: { steps: 5, tokens: 20_000, totalMs: 60_000 } });
  });
  for (const key of LIMIT_KEYS) {
    it(`${key}: one above the ceiling is refused, the floor is accepted, one below the floor is refused`, () => {
      expect(validateLimits({ ...C, [key]: C[key] + 1 }, C).ok).toBe(false);
      const atFloor: Limits = { ...C, [key]: LIMIT_FLOORS[key] };
      // keep first-chunk <= step so only the floor is under test
      if (key.endsWith('StepMs')) atFloor[key.replace('StepMs', 'FirstChunkMs') as 'cloudFirstChunkMs'] = LIMIT_FLOORS[key];
      expect(validateLimits(atFloor, C).ok).toBe(true);
      expect(validateLimits({ ...C, [key]: LIMIT_FLOORS[key] - 1 }, C).ok).toBe(false);
    });
  }
  it('the error says which value and the allowed range, in Russian', () => {
    const r = validateLimits({ ...C, steps: 99 }, C);
    expect(r).toEqual({ ok: false, error: expect.stringMatching(/Сколько действий.*1.*20/) });
  });
  for (const bad of [1.5, NaN, Infinity, -1, 0, '5', null, undefined, true]) {
    it(`refuses ${String(bad)} as a value`, () => {
      expect(validateLimits({ ...C, steps: bad }, C).ok).toBe(false);
    });
  }
  it('refuses a missing key, an extra key and non-objects', () => {
    const { steps: _s, ...missing } = C;
    expect(validateLimits(missing, C).ok).toBe(false);
    expect(validateLimits({ ...C, extra: 1 }, C).ok).toBe(false);
    for (const x of [null, undefined, 5, 'x', [], [1]]) expect(validateLimits(x, C).ok).toBe(false);
  });
  it('first-chunk timeout cannot be longer than the step timeout (cloud and local)', () => {
    expect(validateLimits({ ...C, cloudFirstChunkMs: 10_000, cloudStepMs: 5_000 }, C).ok).toBe(false);
    expect(validateLimits({ ...C, localFirstChunkMs: 30_000, localStepMs: 20_000 }, C).ok).toBe(false);
  });
  it('a lowered environment ceiling is the limit for the check', () => {
    const low = ceilingFromEnv({ MAGNUS_MAX_STEPS: '15' });
    expect(validateLimits({ ...low, steps: 16 }, low).ok).toBe(false);
    expect(validateLimits({ ...low, steps: 15 }, low).ok).toBe(true);
  });
});

describe('resolveStoredLimits: what was saved, checked again', () => {
  it('nothing saved: the ceiling, not damaged', () => {
    expect(resolveStoredLimits(undefined, C)).toEqual({ limits: C, damaged: false });
  });
  it('a valid saved value is used', () => {
    expect(resolveStoredLimits(JSON.stringify({ ...C, steps: 7 }), C)).toEqual({ limits: { ...C, steps: 7 }, damaged: false });
  });
  it('garbage means the ceiling and is reported as damaged', () => {
    for (const raw of ['', 'not json', '[]', 'null', '5']) expect(resolveStoredLimits(raw, C), raw).toEqual({ limits: C, damaged: true });
  });
  it('a field that is invalid falls back to the ceiling for that field only', () => {
    const r = resolveStoredLimits(JSON.stringify({ ...C, steps: 7, tokens: 'many', totalMs: 5 }), C);
    expect(r.limits).toEqual({ ...C, steps: 7 });
    expect(r.damaged).toBe(true);
  });
  it('a saved value above a ceiling that was lowered later is cut to the new ceiling', () => {
    const low = ceilingFromEnv({ MAGNUS_MAX_STEPS: '15' });
    expect(resolveStoredLimits(JSON.stringify({ ...C, steps: 20 }), low).limits.steps).toBe(15);
  });
});

describe('clampLimits (the agent side: it never trusts main)', () => {
  it('nothing sent: the ceiling', () => {
    expect(clampLimits(undefined, C)).toEqual(C);
  });
  it('values above the ceiling are cut, below the floor are raised, junk falls back to the ceiling', () => {
    const r = clampLimits({ steps: 999, tokens: 1, totalMs: 'x' as never, cloudStepMs: 30_000 }, C);
    expect(r.steps).toBe(20);
    expect(r.tokens).toBe(LIMIT_FLOORS.tokens);
    expect(r.totalMs).toBe(C.totalMs);
    expect(r.cloudStepMs).toBe(30_000);
  });
  it('keeps first-chunk <= step', () => {
    const r = clampLimits({ cloudFirstChunkMs: 15_000, cloudStepMs: 2_000 }, C);
    expect(r.cloudFirstChunkMs).toBeLessThanOrEqual(r.cloudStepMs);
  });
});
