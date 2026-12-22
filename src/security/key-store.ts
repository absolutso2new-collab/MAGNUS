import { Entry } from '@napi-rs/keyring';

/**
 * Where persistent secrets (API keys, proxy address) live. Never files in the project.
 * The agent and its tools never get a KeyStore: only the startup code reads from it.
 * (A separate broker process is a later stage; this is the interface it will implement.)
 */
export interface KeyStore {
  get(name: string): string | undefined;
  set(name: string, value: string): void;
  delete(name: string): void;
}

export class KeyStoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'KeyStoreError';
  }
}

const NAME_RE = /^[A-Z][A-Z0-9_]{0,63}$/;
function assertName(name: string): void {
  if (!NAME_RE.test(name)) throw new KeyStoreError('Invalid secret name (use UPPER_CASE_WITH_UNDERSCORES, up to 64 chars)');
}

/** Read-only view of environment variables. */
export function createEnvKeyStore(env: Record<string, string | undefined> = process.env): KeyStore {
  return {
    get(name) {
      assertName(name);
      const v = env[name];
      return v === undefined || v === '' ? undefined : v;
    },
    set() {
      throw new KeyStoreError('The environment key store is read-only');
    },
    delete() {
      throw new KeyStoreError('The environment key store is read-only');
    },
  };
}

export interface KeyringEntryLike {
  getPassword(): string | null;
  setPassword(value: string): void;
  deletePassword(): boolean;
}

/** Windows Credential Manager (or the platform keychain) through @napi-rs/keyring. */
export function createKeyringStore(opts: { service?: string; entryFactory?: (service: string, name: string) => KeyringEntryLike } = {}): KeyStore {
  const service = opts.service ?? 'magnus';
  const make = opts.entryFactory ?? ((s: string, n: string): KeyringEntryLike => new Entry(s, n));
  // backend messages can contain secrets or system details: never pass them on
  const wrap = <T>(action: string, fn: () => T): T => {
    try {
      return fn();
    } catch {
      throw new KeyStoreError(`Keyring ${action} failed`);
    }
  };
  return {
    get(name) {
      assertName(name);
      return wrap('read', () => make(service, name).getPassword() ?? undefined);
    },
    set(name, value) {
      assertName(name);
      wrap('write', () => make(service, name).setPassword(value));
    },
    delete(name) {
      assertName(name);
      wrap('delete', () => void make(service, name).deletePassword());
    },
  };
}

/** Reads from the first store that has the value; writes go to the first writable store. */
export function createChainKeyStore(stores: readonly KeyStore[]): KeyStore {
  return {
    get(name) {
      for (const s of stores) {
        const v = s.get(name);
        if (v !== undefined) return v;
      }
      return undefined;
    },
    set(name, value) {
      for (const s of stores) {
        try {
          s.set(name, value);
          return;
        } catch (e) {
          if (!(e instanceof KeyStoreError) || !/read-only/.test(e.message)) throw e;
        }
      }
      throw new KeyStoreError('No writable key store');
    },
    delete(name) {
      for (const s of stores) {
        try {
          s.delete(name);
        } catch (e) {
          if (!(e instanceof KeyStoreError) || !/read-only/.test(e.message)) throw e;
        }
      }
    },
  };
}
