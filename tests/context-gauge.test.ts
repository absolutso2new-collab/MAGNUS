import { describe, expect, it } from 'vitest';
import { buildGauge, contextWindowOf, estimateTokens, FALLBACK_WINDOW } from '../src/app/shared/context-gauge.js';

const msg = (role: 'user' | 'assistant' | 'system', text: string, status: 'ok' | 'error' = 'ok') => ({ role, text, status });

describe('contextWindowOf', () => {
  it('the local model uses the configured window, clouds use their own', () => {
    expect(contextWindowOf('ollama', 8192)).toBe(8192);
    expect(contextWindowOf('gemini', 8192)).toBe(1_000_000);
    expect(contextWindowOf('groq', 8192)).toBeGreaterThanOrEqual(32_000);
    expect(contextWindowOf('something-new', 8192)).toBe(8192);
  });
});

describe('estimateTokens', () => {
  it('counts about three characters to a token', () => {
    expect(estimateTokens('')).toBe(0);
    expect(estimateTokens('abc')).toBe(1);
    expect(estimateTokens('a'.repeat(300))).toBe(100);
  });
});

describe('buildGauge', () => {
  it('before any answer it shows only the estimate of the dialog against the fallback window', () => {
    const g = buildGauge({ messages: [msg('user', 'x'.repeat(300)), msg('assistant', 'y'.repeat(300))], measured: null });
    expect(g.measured).toBe(false);
    expect(g.window).toBe(FALLBACK_WINDOW);
    expect(g.parts.find((p) => p.id === 'dialog')!.tokens).toBe(200);
    expect(g.used).toBe(200);
  });

  it('with a measured size the rest of it is the system prompt and the tools', () => {
    const g = buildGauge({ messages: [msg('user', 'x'.repeat(300))], measured: { used: 2000, window: 8192 } });
    expect(g.measured).toBe(true);
    expect(g.used).toBe(2000);
    expect(g.parts.find((p) => p.id === 'dialog')!.tokens).toBe(100);
    expect(g.parts.find((p) => p.id === 'system')!.tokens).toBe(1900);
    expect(g.parts.find((p) => p.id === 'free')!.tokens).toBe(6192);
    expect(g.percent).toBe(24);
  });

  it('messages of the app and failed answers are not part of the dialog', () => {
    const g = buildGauge({ messages: [msg('system', 'z'.repeat(900)), msg('assistant', 'e'.repeat(900), 'error'), msg('user', 'x'.repeat(30))], measured: null });
    expect(g.parts.find((p) => p.id === 'dialog')!.tokens).toBe(10);
  });

  it('the dialog is never bigger than what was measured, and the bar never goes over the window', () => {
    const g = buildGauge({ messages: [msg('user', 'x'.repeat(3000))], measured: { used: 100, window: 8192 } });
    expect(g.parts.find((p) => p.id === 'dialog')!.tokens).toBe(100);
    expect(g.parts.find((p) => p.id === 'system')!.tokens).toBe(0);
    const full = buildGauge({ messages: [], measured: { used: 9000, window: 8192 } });
    expect(full.percent).toBe(100);
    expect(full.parts.find((p) => p.id === 'free')!.tokens).toBe(0);
  });

  it('only the last ten messages count: the same ones the model gets', () => {
    const many = Array.from({ length: 14 }, (_, i) => msg(i % 2 === 0 ? 'user' : 'assistant', 'x'.repeat(30)));
    const g = buildGauge({ messages: many, measured: null });
    expect(g.parts.find((p) => p.id === 'dialog')!.tokens).toBe(100);
  });
});
