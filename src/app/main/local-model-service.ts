import { listInstalledModels, OLLAMA_MODEL_NAME } from '../../core/ollama-models.js';
import type { ActionEntry } from '../../security/action-log.js';
import { UserFacingError } from './ipc-guard.js';
import type { SettingsStore } from './settings-store.js';

const KEY = 'ollama_model';

export interface LocalModelState {
  /** The model the local provider uses now. */
  current: string;
  /** The owner's choice, or null (the default is used). */
  chosen: string | null;
  installed: string[];
  reachable: boolean;
  reason?: string;
  /** How the model calls tools: our JSON protocol or its own native calling (set by OLLAMA_TOOLS). */
  tools: 'json' | 'native';
}

export interface LocalModelDeps {
  settings: Pick<SettingsStore, 'getRaw' | 'setRaw'>;
  actionLog: { append(entry: ActionEntry): void };
  host: string;
  defaultModel: string;
  tools?: 'json' | 'native';
  fetch?: typeof fetch;
  isStopped: () => boolean;
  onChange?: () => void;
  key?: string;
  envKey?: string;
}

/**
 * The local model chosen in the Settings. The list comes from Ollama on this computer (nothing goes out to the network); a name is
 * accepted only if Ollama lists it. Stored in the settings of data\state.db and passed to the agent as OLLAMA_MODEL.
 */
export function createLocalModelService(deps: LocalModelDeps) {
  const key = deps.key ?? KEY;
  const envKey = deps.envKey ?? 'OLLAMA_MODEL';
  let chosen: string | null = null;
  return {
    async load(): Promise<void> {
      try {
        const raw = await deps.settings.getRaw(key);
        chosen = raw !== undefined && OLLAMA_MODEL_NAME.test(raw) ? raw : null;
      } catch {
        chosen = null;
      }
    },
    async state(): Promise<LocalModelState> {
      const r = await listInstalledModels(deps.host, deps.fetch);
      return {
        current: chosen ?? deps.defaultModel,
        chosen,
        installed: r.ok ? r.models : [],
        reachable: r.ok,
        ...(r.ok ? {} : { reason: r.reason }),
        tools: deps.tools ?? 'json',
      };
    },
    chosenModel: (): string | null => chosen,
    /** The setting for the agent process. Empty while the default is used. */
    // empty = no model: a fresh install connects nothing by itself (R1); the agent and the provider list read this
    env: (): Record<string, string> => ({ [envKey]: chosen ?? '' }),
    async set(model: string | null): Promise<LocalModelState> {
      if (deps.isStopped()) throw new UserFacingError('Приложение остановлено кнопкой аварийной остановки. Нажмите «Продолжить».');
      if (model !== null) {
        if (typeof model !== 'string' || !OLLAMA_MODEL_NAME.test(model)) throw new UserFacingError('Название модели содержит недопустимые символы.');
        const r = await listInstalledModels(deps.host, deps.fetch);
        if (!r.ok) throw new UserFacingError(r.reason);
        if (!r.models.includes(model)) throw new UserFacingError('Такой модели нет среди установленных в Ollama.');
      }
      await deps.settings.setRaw(key, model ?? '');
      chosen = model;
      deps.actionLog.append({ tool: `setting:${key}`, args: { model }, decision: 'auto', result: 'changed' });
      try {
        deps.onChange?.();
      } catch {
        // the agent learns later; the choice itself is saved
      }
      return this.state();
    },
  };
}

export type LocalModelService = ReturnType<typeof createLocalModelService>;
