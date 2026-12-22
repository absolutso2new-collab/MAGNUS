import { describe, expect, it } from 'vitest';
import { assertStepLimit, createRepeatDetector, createRunLimits, stopReasonFromSteps } from '../src/security/loop-guard.js';

describe('repeat detector', () => {
  it('stops on the 3rd identical call in a row', () => {
    const d = createRepeatDetector();
    expect(d.record('read_file', { path: 'a.txt' }).stop).toBe(false);
    expect(d.record('read_file', { path: 'a.txt' }).stop).toBe(false);
    expect(d.record('read_file', { path: 'a.txt' }).stop).toBe(true);
  });

  it('a different call in between resets the counter', () => {
    const d = createRepeatDetector();
    d.record('read_file', { path: 'a.txt' });
    d.record('read_file', { path: 'a.txt' });
    d.record('read_file', { path: 'b.txt' });
    expect(d.record('read_file', { path: 'a.txt' }).stop).toBe(false);
  });

  it('same tool with different args is not a repeat', () => {
    const d = createRepeatDetector();
    for (const path of ['1', '2', '3', '4']) expect(d.record('read_file', { path }).stop).toBe(false);
  });

  it('argument key order does not matter', () => {
    const d = createRepeatDetector();
    d.record('write_file', { path: 'a', content: 'x' });
    d.record('write_file', { content: 'x', path: 'a' });
    expect(d.record('write_file', { path: 'a', content: 'x' }).stop).toBe(true);
  });

  it('stays stopped once triggered', () => {
    const d = createRepeatDetector();
    for (let i = 0; i < 3; i++) d.record('t', {});
    expect(d.record('other', {}).stop).toBe(true);
  });

  it('the limit is configurable', () => {
    const d = createRepeatDetector({ limit: 2 });
    d.record('t', {});
    expect(d.record('t', {}).stop).toBe(true);
  });
});

describe('step limit', () => {
  it.each([15, 20, 25])('accepts %i', (n) => {
    expect(() => assertStepLimit(n)).not.toThrow();
  });

  it.each([0, 1, 14, 26, 100, 1.5, NaN, Infinity])('rejects %s (allowed range is 15..25)', (n) => {
    expect(() => assertStepLimit(n)).toThrow();
  });
});

describe('run limits (steps, tokens, time)', () => {
  const base = { maxSteps: 20, maxTokens: 10_000, maxMs: 60_000 };

  it('ok while under every limit', () => {
    let t = 0;
    const l = createRunLimits({ ...base, now: () => t });
    t = 1_000;
    expect(l.check({ steps: 3, tokens: 500 })).toEqual({ ok: true });
  });

  it('stops on steps', () => {
    const l = createRunLimits({ ...base, now: () => 0 });
    expect(l.check({ steps: 20, tokens: 0 })).toEqual({ ok: false, reason: 'max_steps' });
  });

  it('stops on tokens', () => {
    const l = createRunLimits({ ...base, now: () => 0 });
    expect(l.check({ steps: 1, tokens: 10_000 })).toEqual({ ok: false, reason: 'max_tokens' });
  });

  it('stops on time, using the injected clock (no real waiting)', () => {
    let t = 1_000;
    const l = createRunLimits({ ...base, now: () => t });
    t += 60_000;
    expect(l.check({ steps: 1, tokens: 1 })).toEqual({ ok: false, reason: 'max_time' });
  });

  it('refuses a step limit outside 15..25 at construction', () => {
    expect(() => createRunLimits({ ...base, maxSteps: 100, now: () => 0 })).toThrow();
  });
});

describe('stopReasonFromSteps (stateless, so it works with Mastra stopWhen)', () => {
  const call = (toolName: string, input: unknown) => ({ toolName, input });
  const step = (calls: Array<{ toolName?: string; input?: unknown; args?: unknown }>, totalTokens = 10) => ({ toolCalls: calls, usage: { totalTokens } });

  it('null while nothing is wrong', () => {
    expect(stopReasonFromSteps([step([call('read_file', { path: 'a' })])], { maxTokens: 1000 })).toBeNull();
  });

  it('repeat: 3 identical tool calls in a row across steps', () => {
    const s = step([call('read_file', { path: 'a' })]);
    expect(stopReasonFromSteps([s, s, s], { maxTokens: 1000 })).toBe('repeat');
  });

  it('repeat inside a single step with parallel calls', () => {
    const s = step([call('t', { a: 1 }), call('t', { a: 1 }), call('t', { a: 1 })]);
    expect(stopReasonFromSteps([s], { maxTokens: 1000 })).toBe('repeat');
  });

  it('old-style "args" field is understood too', () => {
    const s = step([{ toolName: 't', args: { a: 1 } }]);
    expect(stopReasonFromSteps([s, s, s], { maxTokens: 1000 })).toBe('repeat');
  });

  it('not a repeat when something different happened in between', () => {
    const a = step([call('t', { p: 1 })]);
    expect(stopReasonFromSteps([a, a, step([call('t', { p: 2 })]), a], { maxTokens: 1000 })).toBeNull();
  });

  it('tokens are summed over all steps', () => {
    const steps = [step([], 400), step([], 400), step([], 200)];
    expect(stopReasonFromSteps(steps, { maxTokens: 1000 })).toBe('max_tokens');
    expect(stopReasonFromSteps(steps, { maxTokens: 1001 })).toBeNull();
  });

  it('missing usage counts as zero, not NaN', () => {
    expect(stopReasonFromSteps([{ toolCalls: [] }], { maxTokens: 10 })).toBeNull();
  });
});
