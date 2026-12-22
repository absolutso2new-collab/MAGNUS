import { presetById } from '../../config/provider-presets.js';
import type { ActionEntry } from '../../security/action-log.js';
import { UserFacingError } from './ipc-guard.js';
import type { SettingsStore } from './settings-store.js';

const KEY = 'provider_models';
/** The providers whose model the owner chooses in the app. */
export const CHOOSABLE = ['deepseek', 'openrouter', 'gemini', 'groq'] as const;
/** Names DeepSeek's own documentation lists (read 2026-10-28); a choice among them needs no check first. */
const KNOWN: Readonly<Record<string, readonly string[]>> = {
  deepseek: ['deepseek-flash', 'deepseek-v4-pro'],
  // Groq production chat models, console.groq.com/docs/models (read 2026-11-02)
  groq: ['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'llama-3.3-70b-versatile', 'llama-3.1-8b-instant'],
  // gemini-flash-lite-latest answered a live check on 2026-10-28 (docs/STAGE1-NOTES.md); the others are the stable names of
  // ai.google.dev/gemini-api/docs/models (read 2026-11-02) and were not tried live
  gemini: ['gemini-flash-lite-latest', 'gemini-flash-latest', 'gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'],
};
export const MODEL_NAME = /^[A-Za-z0-9._:/~-]{1,100}$/;

const HIDDEN_KEY = 'provider_models_hidden';

export interface ModelChoiceState {
  chosen: Record<string, string>;
  /** Models the owner took out of the list of a provider (names only). */
  hidden: Record<string, string[]>;
  /** The lists of the last good check (kept in memory until the app is closed). */
  lists: Record<string, string[]>;
  known: Record<string, string[]>;
}

/**
 * The model of DeepSeek and OpenRouter, chosen by the owner. A name is accepted only if it is plain text and the provider listed it
 * (or DeepSeek's documentation names it), so a typo or a made-up name never reaches a request. Stored in the settings of data\state.db.
 */
export function createModelChoiceService(deps: {
  settings: Pick<SettingsStore, 'getRaw' | 'setRaw'>;
  actionLog: { append(entry: ActionEntry): void };
  /** The lists of the last good checks, by provider. */
  lists: () => Record<string, string[]>;
  onChange?: () => void;
}) {
  let chosen: Record<string, string> = {};
  let hidden: Record<string, string[]> = {};

  const parseHidden = (raw: string | undefined): Record<string, string[]> => {
    if (raw === undefined) return {};
    try {
      const v = JSON.parse(raw) as unknown;
      if (v === null || typeof v !== 'object' || Array.isArray(v)) return {};
      const out: Record<string, string[]> = {};
      for (const id of CHOOSABLE) {
        const list = Object.hasOwn(v, id) ? (v as Record<string, unknown>)[id] : undefined;
        if (!Array.isArray(list)) continue;
        const names = [...new Set(list.filter((m): m is string => typeof m === 'string' && MODEL_NAME.test(m)))];
        if (names.length > 0) out[id] = names;
      }
      return out;
    } catch {
      return {};
    }
  };

  /** The model a provider uses now: the owner's choice, or the default of the preset. */
  const inUse = (provider: string): string | undefined => (Object.hasOwn(chosen, provider) ? chosen[provider] : presetById(provider)?.defaultModel);

  const parse =(raw: string | undefined): Record<string, string> => {
    if (raw === undefined) return {};
    try {
      const v = JSON.parse(raw) as unknown;
      if (v === null || typeof v !== 'object' || Array.isArray(v)) return {};
      const out: Record<string, string> = {};
      for (const id of CHOOSABLE) {
        const m = Object.hasOwn(v, id) ? (v as Record<string, unknown>)[id] : undefined;
        if (typeof m === 'string' && MODEL_NAME.test(m)) out[id] = m;
      }
      return out;
    } catch {
      return {};
    }
  };

  const state = async (): Promise<ModelChoiceState> => ({ chosen: { ...chosen }, hidden: Object.fromEntries(Object.entries(hidden).map(([k, v]) => [k, [...v]])), lists: { ...deps.lists() }, known: Object.fromEntries(Object.entries(KNOWN).map(([k, v]) => [k, [...v]])) });

  return {
    async load(): Promise<void> {
      try {
        chosen = parse(await deps.settings.getRaw(KEY));
      } catch {
        chosen = {};
      }
      try {
        hidden = parseHidden(await deps.settings.getRaw(HIDDEN_KEY));
      } catch {
        hidden = {};
      }
    },

    /** Takes a model out of the list of a provider (model = a name) or puts all of them back (model = null). The model in use stays. */
    async hide(provider: string, model: string | null): Promise<ModelChoiceState> {
      if (!(CHOOSABLE as readonly string[]).includes(provider)) throw new UserFacingError('Неизвестный провайдер: список моделей меняется только для Gemini, Groq, DeepSeek и OpenRouter');
      const next = { ...hidden };
      if (model === null) delete next[provider];
      else {
        if (typeof model !== 'string' || !MODEL_NAME.test(model)) throw new UserFacingError('Название модели содержит недопустимые символы');
        if (model === inUse(provider)) throw new UserFacingError('Эта модель уже используется: сначала выберите другую, потом уберите эту из списка');
        next[provider] = [...new Set([...(next[provider] ?? []), model])];
      }
      await deps.settings.setRaw(HIDDEN_KEY, JSON.stringify(next));
      hidden = next;
      deps.actionLog.append({ tool: `setting:provider_models_hidden_${provider}`, args: model === null ? { restore: true } : { hide: model }, decision: 'auto', result: 'changed' });
      try {
        deps.onChange?.();
      } catch {
        // the window is told later; the change itself is saved
      }
      return state();
    },

    state,

    /** The model names as settings for the agent process (DEEPSEEK_MODEL, OPENROUTER_MODEL). */
    env(): Record<string, string> {
      const out: Record<string, string> = {};
      for (const id of CHOOSABLE) {
        const preset = presetById(id);
        if (preset && chosen[id]) out[preset.modelEnv] = chosen[id]!;
      }
      return out;
    },

    chosen: (id: string): string | undefined => (Object.hasOwn(chosen, id) ? chosen[id] : undefined),

    async set(provider: string, model: string | null): Promise<ModelChoiceState> {
      if (!(CHOOSABLE as readonly string[]).includes(provider)) throw new UserFacingError('Неизвестный провайдер: модель выбирается только для Gemini, Groq, DeepSeek и OpenRouter');
      const next = { ...chosen };
      if (model === null) delete next[provider];
      else {
        if (typeof model !== 'string' || !MODEL_NAME.test(model)) throw new UserFacingError('Название модели содержит недопустимые символы');
        if (hidden[provider]?.includes(model) === true) throw new UserFacingError('Эта модель убрана из списка: верните её кнопкой «Вернуть убранные»');
        const listed = deps.lists()[provider]?.includes(model) === true || KNOWN[provider]?.includes(model) === true;
        if (!listed) throw new UserFacingError('Сначала нажмите «Проверить»: модель выбирается из списка, который отдаёт провайдер');
        next[provider] = model;
      }
      await deps.settings.setRaw(KEY, JSON.stringify(next)); // if this fails, the choice stays as it was
      chosen = next;
      deps.actionLog.append({ tool: `setting:provider_model_${provider}`, args: { model }, decision: 'auto', result: 'changed' });
      try {
        deps.onChange?.();
      } catch {
        // the window is told later; the choice itself is saved
      }
      return state();
    },
  };
}

export type ModelChoiceService = ReturnType<typeof createModelChoiceService>;
