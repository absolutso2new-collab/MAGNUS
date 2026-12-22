import { describe, expect, it } from 'vitest';
import {
  createChainKeyStore,
  createEnvKeyStore,
  createKeyringStore,
  KeyStoreError,
  type KeyringEntryLike,
} from '../src/security/key-store.js';

function fakeKeyring(initial: Record<string, string> = {}, failWith?: Error) {
  const data = new Map(Object.entries(initial));
  const calls: string[] = [];
  const entryFactory = (service: string, name: string): KeyringEntryLike => ({
    getPassword: () => {
      calls.push(`get:${service}:${name}`);
      if (failWith) throw failWith;
      return data.get(name) ?? null;
    },
    setPassword: (v) => void data.set(name, v),
    deletePassword: () => data.delete(name),
  });
  return { entryFactory, data, calls };
}

describe('env key store (read-only)', () => {
  it('reads values from the given env object', () => {
    expect(createEnvKeyStore({ MAGNUS_GEMINI_PROXY: 'http://h:1' }).get('MAGNUS_GEMINI_PROXY')).toBe('http://h:1');
  });
  it('missing or empty = undefined', () => {
    const s = createEnvKeyStore({ A: '' });
    expect(s.get('A')).toBeUndefined();
    expect(s.get('B')).toBeUndefined();
  });
  it('refuses to write or delete', () => {
    const s = createEnvKeyStore({});
    expect(() => s.set('A', 'x')).toThrow(KeyStoreError);
    expect(() => s.delete('A')).toThrow(KeyStoreError);
  });
});

describe('keyring key store', () => {
  it('set / get / delete round trip under the service name "magnus"', () => {
    const k = fakeKeyring();
    const s = createKeyringStore({ entryFactory: k.entryFactory });
    s.set('GEMINI_API_KEY', 'abc-123-secret');
    expect(s.get('GEMINI_API_KEY')).toBe('abc-123-secret');
    s.delete('GEMINI_API_KEY');
    expect(s.get('GEMINI_API_KEY')).toBeUndefined();
    expect(k.calls[0]).toBe('get:magnus:GEMINI_API_KEY');
  });

  it('only upper-case env-style names are accepted (no path-like or odd names)', () => {
    const s = createKeyringStore({ entryFactory: fakeKeyring().entryFactory });
    for (const bad of ['', 'lower', 'A B', '../x', 'A'.repeat(100)]) {
      expect(() => s.get(bad)).toThrow(KeyStoreError);
    }
  });

  it('a backend failure becomes a KeyStoreError that does not echo the secret or the backend message', () => {
    const k = fakeKeyring({}, new Error('dbus failure while reading hunter2-secret'));
    const s = createKeyringStore({ entryFactory: k.entryFactory });
    try {
      s.get('MAGNUS_GEMINI_PROXY');
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(KeyStoreError);
      expect((e as Error).message).not.toContain('hunter2-secret');
    }
  });
});

describe('chain key store', () => {
  it('the first store that has the value wins (env overrides the keyring)', () => {
    const k = fakeKeyring({ MAGNUS_GEMINI_PROXY: 'http://from-keyring:1' });
    const chain = createChainKeyStore([createEnvKeyStore({ MAGNUS_GEMINI_PROXY: 'http://from-env:1' }), createKeyringStore({ entryFactory: k.entryFactory })]);
    expect(chain.get('MAGNUS_GEMINI_PROXY')).toBe('http://from-env:1');
  });

  it('falls through to the keyring when env has nothing', () => {
    const k = fakeKeyring({ MAGNUS_GEMINI_PROXY: 'http://from-keyring:1' });
    const chain = createChainKeyStore([createEnvKeyStore({}), createKeyringStore({ entryFactory: k.entryFactory })]);
    expect(chain.get('MAGNUS_GEMINI_PROXY')).toBe('http://from-keyring:1');
  });

  it('set goes to the first writable store, skipping the read-only env store', () => {
    const k = fakeKeyring();
    const chain = createChainKeyStore([createEnvKeyStore({}), createKeyringStore({ entryFactory: k.entryFactory })]);
    chain.set('MAGNUS_GEMINI_PROXY', 'http://x:1');
    expect(k.data.get('MAGNUS_GEMINI_PROXY')).toBe('http://x:1');
  });
});
