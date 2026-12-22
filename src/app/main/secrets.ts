import { PROXY_KEY_NAME, proxySecrets } from '../../core/proxy.js';
import type { KeyStore } from '../../security/key-store.js';
import { SECRET_NAMES } from './child-env.js';

/** Reads the secrets the agent needs (environment first, then the keyring). A failing keyring only skips that value. */
export function readAgentSecrets(keys: KeyStore, log: { warn(msg: string, fields?: Record<string, unknown>): void }, opts: { withhold?: (name: string) => boolean } = {}): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of SECRET_NAMES) {
    if (opts.withhold?.(name)) continue; // a key the owner has not allowed to be used stays in main
    try {
      const value = keys.get(name);
      if (value) out[name] = value;
    } catch {
      log.warn('secrets: the key store could not be read for one value', { name });
    }
  }
  return out;
}

/** Everything that must be scrubbed from logs, stored messages and error text. */
export function secretsToScrub(secrets: Readonly<Record<string, string>>): string[] {
  return [...Object.values(secrets), ...proxySecrets(secrets[PROXY_KEY_NAME])];
}
