import { describe, expect, it } from 'vitest';
import { COOLDOWN } from '../src/core/error-classifier.js';
import { createProviderRouter, type ProviderEntry } from '../src/core/router.js';

const gemini: ProviderEntry = { id: 'gemini', kind: 'cloud' };
const groq: ProviderEntry = { id: 'groq', kind: 'cloud' };
const local: ProviderEntry = { id: 'ollama', kind: 'local' };

function setup(providers: ProviderEntry[], cloudEnabled = true) {
  let t = 1_000_000;
  const router = createProviderRouter({ providers, cloudEnabled, now: () => t });
  return { router, advance: (ms: number) => void (t += ms) };
}
const ids = (r: ReturnType<typeof createProviderRouter>, o?: { private?: boolean }) => r.available(o).map((p) => p.id);

describe('router: order and flags', () => {
  it('keeps the order from the config (the order is the owner decision, not hard-coded)', () => {
    expect(ids(setup([groq, gemini, local]).router)).toEqual(['groq', 'gemini', 'ollama']);
  });

  it('the local provider is always last, wherever the list puts it', () => {
    expect(ids(setup([local, gemini]).router)).toEqual(['gemini', 'ollama']);
    expect(ids(setup([groq, local, gemini]).router)).toEqual(['groq', 'gemini', 'ollama']);
    expect(ids(setup([local, gemini], false).router)).toEqual(['ollama']);
    expect(ids(setup([local, gemini]).router, { private: true })).toEqual(['ollama']);
  });

  it('cloud disabled by the flag: only local providers', () => {
    expect(ids(setup([gemini, groq, local], false).router)).toEqual(['ollama']);
  });
});

describe('router: the cloud flag can change while the app runs', () => {
  it('setCloudEnabled switches the cloud off and on again for the next request', () => {
    const { router } = setup([gemini, groq, local]);
    expect(ids(router)).toEqual(['gemini', 'groq', 'ollama']);
    router.setCloudEnabled(false);
    expect(router.cloudEnabled()).toBe(false);
    expect(ids(router)).toEqual(['ollama']);
    router.setCloudEnabled(true);
    expect(ids(router)).toEqual(['gemini', 'groq', 'ollama']);
  });
  it('a provider on cooldown stays on cooldown after the cloud is switched off and on', () => {
    const { router } = setup([gemini, local]);
    router.report('gemini', { status: 429 });
    router.setCloudEnabled(false);
    router.setCloudEnabled(true);
    expect(ids(router)).toEqual(['ollama']);
  });
});

describe('router: private requests never leave the machine', () => {
  it('private => only local, even when cloud is enabled and healthy', () => {
    expect(ids(setup([gemini, groq, local]).router, { private: true })).toEqual(['ollama']);
  });

  it('private with no local provider => empty list (never falls back to cloud)', () => {
    expect(ids(setup([gemini, groq]).router, { private: true })).toEqual([]);
  });

  it('private stays local-only after cooldowns expire', () => {
    const { router, advance } = setup([gemini, local]);
    router.report('gemini', { status: 429 });
    advance(24 * 60 * 60_000);
    expect(ids(router, { private: true })).toEqual(['ollama']);
  });
});

describe('router: cooldowns follow the error classifier', () => {
  it('400 location => long cooldown, then available again', () => {
    const { router, advance } = setup([gemini, local]);
    router.report('gemini', { status: 400, message: 'User location is not supported for the API use.' });
    expect(ids(router)).toEqual(['ollama']);
    advance(COOLDOWN.unavailableMs - 1);
    expect(ids(router)).toEqual(['ollama']);
    advance(1);
    expect(ids(router)).toEqual(['gemini', 'ollama']);
  });

  it('403 => long cooldown', () => {
    const { router } = setup([groq, local]);
    router.report('groq', { status: 403 });
    expect(ids(router)).toEqual(['ollama']);
  });

  it('429 waits for the reset time from Retry-After', () => {
    const { router, advance } = setup([groq, local]);
    router.report('groq', { status: 429, retryAfterSeconds: 30 });
    expect(ids(router)).toEqual(['ollama']);
    advance(30_000);
    expect(ids(router)).toEqual(['groq', 'ollama']);
  });

  it('5xx and timeouts => short pause only', () => {
    const { router, advance } = setup([gemini, local]);
    router.report('gemini', { status: 503 });
    expect(ids(router)).toEqual(['ollama']);
    advance(COOLDOWN.transientMs);
    expect(ids(router)).toEqual(['gemini', 'ollama']);
    router.report('gemini', { name: 'MastraTimeoutError' });
    expect(ids(router)).toEqual(['ollama']);
  });

  it('plain 400 (bad request) does not ban the provider', () => {
    const { router } = setup([gemini, local]);
    router.report('gemini', { status: 400, message: 'invalid schema' });
    expect(ids(router)).toEqual(['gemini', 'ollama']);
  });

  it('a local provider is never removed from the list, even after errors (last resort)', () => {
    const { router } = setup([local]);
    router.report('ollama', { status: 500 });
    router.report('ollama', { code: 'ECONNREFUSED' });
    expect(ids(router)).toEqual(['ollama']);
  });

  it('a success clears the pause of that provider', () => {
    const { router } = setup([gemini, local]);
    router.report('gemini', { status: 503 });
    router.reportSuccess('gemini');
    expect(ids(router)).toEqual(['gemini', 'ollama']);
  });

  it('reporting an unknown provider id is an error, not silently ignored', () => {
    expect(() => setup([gemini]).router.report('nope', { status: 500 })).toThrow();
  });

  it('exposes the state for a dashboard: reason and time left', () => {
    const { router } = setup([groq, local]);
    router.report('groq', { status: 429, retryAfterSeconds: 10 });
    expect(router.status().find((s) => s.id === 'groq')).toMatchObject({ kind: 'rate_limit', retryInMs: 10_000 });
  });
});
