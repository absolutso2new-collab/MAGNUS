import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { runKeyringSelfTest } from '../src/security/keyring-selftest.js';
import { createKeyringStore, type KeyringEntryLike } from '../src/security/key-store.js';

function fakeBackend(opts: { failOn?: 'set' | 'get' | 'delete'; wrongRead?: boolean; keepAfterDelete?: boolean } = {}) {
  const data = new Map<string, string>();
  const calls: string[] = [];
  const entryFactory = (service: string, name: string): KeyringEntryLike => ({
    getPassword: () => {
      calls.push('get');
      if (opts.failOn === 'get') throw new Error('backend secret detail');
      const v = data.get(`${service}/${name}`);
      return v === undefined ? null : opts.wrongRead ? `${v}x` : v;
    },
    setPassword: (v) => {
      calls.push('set');
      if (opts.failOn === 'set') throw new Error('backend secret detail');
      data.set(`${service}/${name}`, v);
    },
    deletePassword: () => {
      calls.push('delete');
      if (opts.failOn === 'delete') throw new Error('backend secret detail');
      if (!opts.keepAfterDelete) data.delete(`${service}/${name}`);
      return true;
    },
  });
  return { data, calls, store: createKeyringStore({ service: 'magnus-selftest', entryFactory }) };
}

describe('runKeyringSelfTest', () => {
  it('write, read, delete: all OK, nothing is left, the secret value is not in the output', () => {
    const b = fakeBackend();
    const r = runKeyringSelfTest(b.store);
    expect(r.ok).toBe(true);
    expect(r.lines).toEqual(['запись: OK', 'чтение: OK', 'удаление: OK']);
    expect(b.data.size).toBe(0);
    expect(b.calls).toEqual(['set', 'get', 'delete', 'get']);
  });

  it('uses a name that cannot collide with a real key', () => {
    const names: string[] = [];
    const store = { get: () => undefined, set: (n: string) => void names.push(n), delete: () => undefined };
    runKeyringSelfTest(store);
    expect(names[0]).toMatch(/^MAGNUS_SELFTEST_[0-9A-F]{16}$/);
    for (const real of ['GEMINI_API_KEY', 'GROQ_API_KEY', 'MAGNUS_GEMINI_PROXY']) expect(names[0]).not.toBe(real);
  });

  it('a failing write is FAIL, and the delete in "finally" still runs', () => {
    const b = fakeBackend({ failOn: 'set' });
    const r = runKeyringSelfTest(b.store);
    expect(r.ok).toBe(false);
    expect(r.lines[0]).toBe('запись: FAIL');
    expect(b.calls).toContain('delete');
  });

  it('a wrong value read back is FAIL, the secret is deleted anyway', () => {
    const b = fakeBackend({ wrongRead: true });
    const r = runKeyringSelfTest(b.store);
    expect(r.ok).toBe(false);
    expect(r.lines).toContain('чтение: FAIL');
    expect(b.data.size).toBe(0);
  });

  it('a delete that did not remove the secret is FAIL', () => {
    const r = runKeyringSelfTest(fakeBackend({ keepAfterDelete: true }).store);
    expect(r.ok).toBe(false);
    expect(r.lines).toContain('удаление: FAIL');
  });

  it('a failing read does not stop the delete', () => {
    const b = fakeBackend({ failOn: 'get' });
    const r = runKeyringSelfTest(b.store);
    expect(r.ok).toBe(false);
    expect(b.calls).toContain('delete');
  });

  it('the output has only OK/FAIL lines: no value, no backend message', () => {
    for (const opts of [{}, { failOn: 'set' as const }, { failOn: 'get' as const }, { failOn: 'delete' as const }, { wrongRead: true }]) {
      const text = runKeyringSelfTest(fakeBackend(opts).store).lines.join('\n');
      expect(text).not.toContain('backend');
      for (const line of text.split('\n')) expect(line).toMatch(/^(запись|чтение|удаление): (OK|FAIL)$/);
    }
  });

  it('the script prints only what the self-test returns and deletes in a finally block', () => {
    const src = readFileSync('src/security/keyring-selftest.ts', 'utf8');
    expect(src).toMatch(/finally\s*\{/);
    const tool = readFileSync('src/tools/check-keyring.ts', 'utf8');
    expect(tool).not.toMatch(/console\.\w+\([^)]*(value|secret)/i);
  });
});

describe('the main process loggers cut secrets out', () => {
  it('the main logger shares the scrub list (it was an empty array before)', () => {
    const src = readFileSync('src/app/main/index.ts', 'utf8');
    expect(src).toMatch(/const scrubList: string\[\] = \[\];\s*\nconst mainLog = createAppLogger\(\{ dir: paths\.logs, secrets: scrubList \}\)/);
    expect(src).not.toMatch(/createAppLogger\(\{[^}]*secrets: \[\]/);
  });

  it('the scrub list only grows during a session', () => {
    const src = readFileSync('src/app/main/index.ts', 'utf8');
    expect(src).toContain('retainedSecrets');
  });
});
