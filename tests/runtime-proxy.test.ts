import { describe, expect, it, vi } from 'vitest';
import { resolveGeminiProxy } from '../src/core/model-factories.js';
import { KeyStoreError, type KeyStore } from '../src/security/key-store.js';

const URL_WITH_PW = 'http://proxyuser:S3cretPw@proxy.example.net:3128';
const store = (value: string | undefined | Error): KeyStore => ({
  get: () => {
    if (value instanceof Error) throw value;
    return value;
  },
  set: () => undefined,
  delete: () => undefined,
});
const fakeFetch = (async () => new Response('x')) as unknown as typeof fetch;

describe('resolveGeminiProxy', () => {
  it('no proxy configured: disabled, nothing special for any provider', () => {
    const r = resolveGeminiProxy(store(undefined), { makeProxyFetch: () => fakeFetch });
    expect(r.enabled).toBe(false);
    expect(r.secrets).toEqual([]);
    expect(r.baseFetchFor('gemini')).toBeUndefined();
  });

  it('configured: enabled, gemini only, and the secrets are ready for the log scrubbers', () => {
    const make = vi.fn(() => fakeFetch);
    const r = resolveGeminiProxy(store(URL_WITH_PW), { makeProxyFetch: make });
    expect(r.enabled).toBe(true);
    expect(r.baseFetchFor('gemini')).toBe(fakeFetch);
    expect(r.baseFetchFor('groq')).toBeUndefined();
    expect(r.baseFetchFor('ollama')).toBeUndefined();
    expect(r.secrets).toEqual(expect.arrayContaining([URL_WITH_PW, 'S3cretPw']));
    expect(make).toHaveBeenCalledTimes(1);
  });

  it('an invalid address disables the proxy (cloud falls back) and the warning has no address', () => {
    const r = resolveGeminiProxy(store('socks5://u:S3cretPw@h:1'), { makeProxyFetch: () => fakeFetch });
    expect(r.enabled).toBe(false);
    expect(r.warning).toBeDefined();
    expect(r.warning).not.toContain('S3cretPw');
    expect(r.secrets).toEqual(expect.arrayContaining(['socks5://u:S3cretPw@h:1'])); // still scrubbed everywhere
  });

  it('a keyring failure disables the proxy with a generic warning', () => {
    const r = resolveGeminiProxy(store(new KeyStoreError('Keyring read failed')), { makeProxyFetch: () => fakeFetch });
    expect(r.enabled).toBe(false);
    expect(r.warning).toMatch(/keyring/i);
  });
});
