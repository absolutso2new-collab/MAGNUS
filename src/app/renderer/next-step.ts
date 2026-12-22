import type { ProviderRow } from '../shared/chat.js';

export interface NextStep {
  title: string;
  text: string;
  action: string;
  target: 'models';
}

/**
 * R2: no model is connected at all. The list is loaded and every row is blocked (no key, no local model chosen); an empty list counts
 * too. False while the list is not loaded, and false when a model is only paused for a while (that is `nextStepFor`).
 */
export function noModelFor(providers: readonly ProviderRow[] | null | undefined): boolean {
  if (!providers || providers.length === 0) return false; // the real list always has rows (blocked ones included); an empty one is a list that is not here yet
  return providers.every((p) => p.blocked !== undefined);
}

/** What to do next when the agent cannot answer at all: no provider is usable. Null while the list is not loaded or something works. */
export function nextStepFor(providers: readonly ProviderRow[] | null | undefined): NextStep | null {
  if (!providers || providers.length === 0) return null;
  if (providers.some((p) => p.available && p.blocked === undefined)) return null;
  if (noModelFor(providers)) {
    return {
      title: 'Модель не подключена',
      text: 'Подключите локальную модель на этом компьютере или добавьте ключ Groq или Gemini. Пока модели нет, Магнус ответить не сможет.',
      action: 'Подключить модель',
      target: 'models',
    };
  }
  const local = providers.find((p) => p.kind === 'local');
  return {
    title: 'Что дальше? Магнусу нечем отвечать',
    text: local
      ? 'Ни одна модель сейчас не работает. Добавьте ключ облачной модели (например, Groq) или запустите Ollama на этом компьютере.'
      : 'Ни одна модель сейчас не работает. Добавьте ключ облачной модели, например Groq.',
    action: 'Добавить ключ',
    target: 'models',
  };
}
