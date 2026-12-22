import { CLOUD_PRESETS, presetById } from '../../config/provider-presets.js';
import type { ActionEntry } from '../../security/action-log.js';
import { UserFacingError } from './ipc-guard.js';
import type { SettingsStore } from './settings-store.js';

const KEY = 'provider_consent';
const NEEDS = CLOUD_PRESETS.filter((p) => p.needsConsent).map((p) => p.id);

export type ConsentState = Record<string, boolean>;

/**
 * "I understand where my data goes": the owner's consent for the providers that need it (DeepSeek, OpenRouter).
 * Without it main does not give the key to the agent, so the provider cannot be used. Stored in the settings of data\state.db;
 * a missing or damaged value means "no consent". Kept in memory after load(), so the readers are synchronous.
 */
export function createConsentService(deps: { settings: Pick<SettingsStore, 'getRaw' | 'setRaw'>; actionLog: { append(entry: ActionEntry): void }; onChange?: () => void }) {
  let given: Record<string, boolean> = Object.fromEntries(NEEDS.map((id) => [id, false]));

  const parse = (raw: string | undefined): Record<string, boolean> => {
    const out: Record<string, boolean> = Object.fromEntries(NEEDS.map((id) => [id, false]));
    if (raw === undefined) return out;
    try {
      const v = JSON.parse(raw) as unknown;
      if (v === null || typeof v !== 'object' || Array.isArray(v)) return out;
      for (const id of NEEDS) {
        const x = Object.hasOwn(v, id) ? (v as Record<string, unknown>)[id] : undefined;
        if (x === true) out[id] = true; // only an exact true counts
      }
    } catch {
      // damaged: no consent
    }
    return out;
  };

  return {
    async load(): Promise<void> {
      try {
        given = parse(await deps.settings.getRaw(KEY));
      } catch {
        given = parse(undefined);
      }
    },

    state: (): ConsentState => ({ ...given }),

    /** Gemini, Groq and the local model need none; an unknown id is not allowed. */
    allowed(id: string): boolean {
      const preset = presetById(id);
      if (!preset) return id === 'ollama';
      return preset.needsConsent ? given[id] === true : true;
    },

    async set(id: string, value: boolean): Promise<ConsentState> {
      const preset = presetById(id);
      if (!preset) throw new UserFacingError('Неизвестный провайдер');
      if (!preset.needsConsent) throw new UserFacingError('Этот провайдер не требует согласия');
      if (typeof value !== 'boolean') throw new UserFacingError('Некорректное значение');
      const next = { ...given, [id]: value };
      await deps.settings.setRaw(KEY, JSON.stringify(next)); // if this fails, the consent stays as it was
      given = next;
      deps.actionLog.append({ tool: `setting:provider_consent_${id}`, args: { value }, decision: 'auto', result: 'changed' });
      try {
        deps.onChange?.();
      } catch {
        // the window is told later; the consent itself is saved
      }
      return { ...given };
    },
  };
}

export type ConsentService = ReturnType<typeof createConsentService>;
