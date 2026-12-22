import { randomBytes } from 'node:crypto';
import type { KeyStore } from './key-store.js';

export interface SelfTestResult {
  ok: boolean;
  /** One "step: OK|FAIL" line per step. Never a value, never a backend message. */
  lines: string[];
}

/**
 * Writes, reads and deletes a throw-away secret under a name that cannot collide with a real key.
 * The delete runs in `finally`, so nothing stays in the keyring whatever happens in between.
 */
export function runKeyringSelfTest(store: KeyStore): SelfTestResult {
  const name = `MAGNUS_SELFTEST_${randomBytes(8).toString('hex').toUpperCase()}`;
  const value = randomBytes(16).toString('hex');
  const attempt = (fn: () => boolean): boolean => {
    try {
      return fn();
    } catch {
      return false;
    }
  };
  const mark = (label: string, ok: boolean) => `${label}: ${ok ? 'OK' : 'FAIL'}`;

  let written = false;
  let read = false;
  let deleted = false;
  try {
    written = attempt(() => (store.set(name, value), true));
    read = written && attempt(() => store.get(name) === value);
  } finally {
    // runs even if the steps above threw something unexpected
    deleted = attempt(() => (store.delete(name), true)) && attempt(() => store.get(name) === undefined);
  }
  const lines = [mark('запись', written), mark('чтение', read), mark('удаление', deleted)];
  return { ok: written && read && deleted, lines };
}
