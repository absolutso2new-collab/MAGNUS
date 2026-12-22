import type { ActionEntry } from '../../security/action-log.js';
import type { KeyStore } from '../../security/key-store.js';
import { OWN_KEY_PROVIDER_IDS, TTS_PROVIDERS, type OwnKeyProviderId } from '../shared/voice-providers.js';
import type { VoiceKeysState } from '../shared/voice.js';
import { UserFacingError } from './ipc-guard.js';

/**
 * The keys of the voice services that have their own key (OpenAI, ElevenLabs, Yandex). They live in the same Windows keyring as the other keys
 * (service "magnus") but under their own names, which are NOT among the secrets the agent process gets: only main reads them, at the
 * moment a sentence is made. The window can set or remove a key and see "set / not set"; the value never comes back.
 */
export interface VoiceKeysDeps {
  /** Read-only view of the environment (stronger than the keyring). */
  env: KeyStore;
  keyring: KeyStore;
  actionLog: { append(entry: ActionEntry): void };
  /** Adds strings that must be cut out of logs and error text (called with the new value BEFORE it is written). */
  scrub: (extra: readonly string[]) => void;
  /** A key changed: the state of the voice is sent to the window again. */
  onChange?: () => void;
}

const MAX_CHARS = 2000;
const MIN_CHARS = 8;
const FORBIDDEN = /[\s\p{Z}\p{Cc}\p{Cf}]/u;

const read = (store: KeyStore, name: string): string | undefined => {
  try {
    return store.get(name);
  } catch {
    return undefined;
  }
};

export function createVoiceKeysService(deps: VoiceKeysDeps) {
  const nameOf = (p: OwnKeyProviderId): string => {
    if (!(OWN_KEY_PROVIDER_IDS as readonly string[]).includes(p)) throw new UserFacingError('Неизвестный сервис озвучки');
    return TTS_PROVIDERS[p].keyName;
  };
  const audit = (p: OwnKeyProviderId, decision: ActionEntry['decision'], result: string) => deps.actionLog.append({ tool: `setting:voice_key_${p}`, args: {}, decision, result });
  const refuse = (p: OwnKeyProviderId, message: string, reason: string): never => {
    audit(p, 'denied', reason);
    throw new UserFacingError(message);
  };
  const notify = () => {
    try {
      deps.onChange?.();
    } catch {
      // the window is gone
    }
  };

  return {
    status(): VoiceKeysState {
      const out = {} as VoiceKeysState;
      for (const p of OWN_KEY_PROVIDER_IDS) {
        const name = TTS_PROVIDERS[p].keyName;
        out[p] = read(deps.env, name) !== undefined ? { set: true, source: 'env' } : read(deps.keyring, name) !== undefined ? { set: true, source: 'keyring' } : { set: false, source: 'none' };
      }
      return out;
    },

    /** The value in use (environment first, then the keyring). Only main calls this. */
    get(p: OwnKeyProviderId): string | undefined {
      const name = nameOf(p);
      return read(deps.env, name) ?? read(deps.keyring, name);
    },

    set(p: OwnKeyProviderId, value: string): VoiceKeysState {
      const name = nameOf(p);
      if (read(deps.env, name) !== undefined) return refuse(p, `Ключ задан переменной окружения ${name}: она главнее. Уберите переменную и перезапустите приложение.`, 'locked_by_environment');
      if (value === '') return refuse(p, 'Ключ пустой', 'invalid');
      if (value.length > MAX_CHARS) return refuse(p, 'Ключ слишком длинный', 'invalid');
      if (FORBIDDEN.test(value)) return refuse(p, 'В ключе не должно быть пробелов и переводов строк', 'invalid');
      if (value.length < MIN_CHARS) return refuse(p, 'Ключ слишком короткий', 'invalid');
      const old = read(deps.keyring, name);
      deps.scrub([value, ...(old ? [old] : [])]); // first the scrub list: from now on the value can appear in a log only as [REDACTED]
      try {
        deps.keyring.set(name, value);
      } catch {
        audit(p, 'denied', 'keyring_failed');
        throw new UserFacingError('Связка ключей Windows не отвечает. Ключ не сохранён.');
      }
      audit(p, 'auto', 'changed');
      notify();
      return this.status();
    },

    remove(p: OwnKeyProviderId): VoiceKeysState {
      const name = nameOf(p);
      const old = read(deps.keyring, name);
      if (old === undefined) {
        if (read(deps.env, name) !== undefined) return refuse(p, `Ключ задан переменной окружения ${name}. Уберите её и перезапустите приложение.`, 'locked_by_environment');
        return refuse(p, 'Нечего удалять: ключ не задан', 'not_set');
      }
      deps.scrub([old]);
      try {
        deps.keyring.delete(name);
      } catch {
        audit(p, 'denied', 'keyring_failed');
        throw new UserFacingError('Связка ключей Windows не отвечает. Ключ не удалён.');
      }
      audit(p, 'auto', 'deleted');
      notify();
      return this.status();
    },
  };
}

export type VoiceKeysService = ReturnType<typeof createVoiceKeysService>;
