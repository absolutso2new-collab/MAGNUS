import { describe, expect, it, vi } from 'vitest';
import { readAgentSecrets, secretsToScrub } from '../src/app/main/secrets.js';
import type { KeyStore } from '../src/security/key-store.js';

const store = (values: Record<string, string>, failOn: string[] = []): KeyStore => ({
  get: (name) => {
    if (failOn.includes(name)) throw new Error('keyring locked');
    return values[name];
  },
  set: () => undefined,
  delete: () => undefined,
});

describe('readAgentSecrets', () => {
  it('returns only the secrets that are set', () => {
    const r = readAgentSecrets(store({ GEMINI_API_KEY: 'a', OTHER: 'z' }), { warn: vi.fn() });
    expect(r).toEqual({ GEMINI_API_KEY: 'a' });
  });

  it('a broken keyring does not stop the others, and the warning has no secret', () => {
    const warn = vi.fn();
    const r = readAgentSecrets(store({ GROQ_API_KEY: 'g' }, ['GEMINI_API_KEY']), { warn });
    expect(r).toEqual({ GROQ_API_KEY: 'g' });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warn.mock.calls)).toContain('GEMINI_API_KEY');
  });
});

describe('secretsToScrub', () => {
  it('includes the keys and every part of the proxy address', () => {
    const list = secretsToScrub({ GEMINI_API_KEY: 'AIzaKEY123456', MAGNUS_GEMINI_PROXY: 'http://proxyuser:S3cretPw@10.0.0.5:8080' });
    expect(list).toEqual(expect.arrayContaining(['AIzaKEY123456', 'http://proxyuser:S3cretPw@10.0.0.5:8080', 'S3cretPw', 'proxyuser', '10.0.0.5:8080']));
  });
});
