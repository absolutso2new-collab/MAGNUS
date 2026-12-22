import { describe, expect, it } from 'vitest';
import { classifyError, COOLDOWN } from '../src/core/error-classifier.js';

describe('classifyError', () => {
  it('400 with a location message = provider unavailable, long cooldown', () => {
    const r = classifyError({ status: 400, message: 'User location is not supported for the API use.' });
    expect(r.kind).toBe('location');
    expect(r.action).toBe('cooldown');
    expect(r.cooldownMs).toBe(COOLDOWN.unavailableMs);
  });

  it('400 without a location message is a plain bad request: next model, no cooldown', () => {
    const r = classifyError({ status: 400, message: 'invalid tool schema' });
    expect(r.kind).toBe('bad_request');
    expect(r.action).toBe('next_model');
    expect(r.cooldownMs).toBeUndefined();
  });

  it('403 = provider unavailable, long cooldown', () => {
    const r = classifyError({ status: 403 });
    expect(r.kind).toBe('forbidden');
    expect(r.action).toBe('cooldown');
    expect(r.cooldownMs).toBe(COOLDOWN.unavailableMs);
  });

  it('401 = bad key, long cooldown', () => {
    const r = classifyError({ status: 401 });
    expect(r.kind).toBe('auth');
    expect(r.action).toBe('cooldown');
  });

  it('429 waits for reset using Retry-After seconds', () => {
    const r = classifyError({ status: 429, retryAfterSeconds: 42 });
    expect(r.kind).toBe('rate_limit');
    expect(r.action).toBe('wait_reset');
    expect(r.cooldownMs).toBe(42_000);
  });

  it('429 without Retry-After uses the default wait', () => {
    expect(classifyError({ status: 429 }).cooldownMs).toBe(COOLDOWN.rateLimitDefaultMs);
  });

  it('429 Retry-After is capped', () => {
    expect(classifyError({ status: 429, retryAfterSeconds: 999_999 }).cooldownMs).toBe(COOLDOWN.rateLimitMaxMs);
  });

  it.each([500, 502, 503, 504])('%i = next model, short cooldown', (status) => {
    const r = classifyError({ status });
    expect(r.kind).toBe('server_error');
    expect(r.action).toBe('next_model');
    expect(r.cooldownMs).toBe(COOLDOWN.transientMs);
  });

  it('timeout (by name or code) = next model', () => {
    expect(classifyError({ name: 'MastraTimeoutError' }).kind).toBe('timeout');
    expect(classifyError({ name: 'TimeoutError' }).kind).toBe('timeout');
    expect(classifyError({ code: 'ETIMEDOUT' }).kind).toBe('timeout');
    expect(classifyError({ name: 'AbortError', timedOut: true }).kind).toBe('timeout');
    expect(classifyError({ name: 'TimeoutError' }).action).toBe('next_model');
  });

  it('network failures = next model', () => {
    for (const code of ['ECONNREFUSED', 'ENOTFOUND', 'ECONNRESET', 'EAI_AGAIN']) {
      const r = classifyError({ code });
      expect(r.kind).toBe('network');
      expect(r.action).toBe('next_model');
    }
  });

  it('unknown errors fall through to the next model', () => {
    const r = classifyError({ message: 'something odd' });
    expect(r.kind).toBe('unknown');
    expect(r.action).toBe('next_model');
  });

  it('accepts a real Error object with status/cause', () => {
    const err = Object.assign(new Error('boom'), { statusCode: 503 });
    expect(classifyError(err).kind).toBe('server_error');
    const wrapped = new Error('wrapped', { cause: { status: 403 } });
    expect(classifyError(wrapped).kind).toBe('forbidden');
  });
});
