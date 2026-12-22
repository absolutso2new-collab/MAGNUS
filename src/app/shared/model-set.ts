import { z } from 'zod';
import type { ProviderRow } from './chat.js';
import { reasonText } from './reasons.js';

/**
 * Which models may answer this dialog. The MODE ("Авто" / "Приватно") says where a request may go at all; the MODELS say
 * which of the allowed ones answer. A chosen set is the list of allowed models: the order and the fall-back on an error or
 * a limit come from the Settings, inside the set. "Приватно" always wins: only the local model.
 */
export type ModelSetKind = 'auto' | 'groq' | 'gemini' | 'groq+gemini' | 'groq+gemini+local' | 'local' | 'manual';

export interface ModelSet {
  kind: ModelSetKind;
  /** manual only: the cloud models that were ticked. */
  ids?: string[];
  /** manual only: the local model was ticked. */
  local?: boolean;
}

export const DEFAULT_MODEL_SET: ModelSet = { kind: 'auto' };

export const modelSetSchema = z
  .strictObject({
    kind: z.enum(['auto', 'groq', 'gemini', 'groq+gemini', 'groq+gemini+local', 'local', 'manual']),
    ids: z.array(z.string().min(1).max(32)).max(8).optional(),
    local: z.boolean().optional(),
  })
  .refine((v) => v.kind !== 'manual' || (v.ids !== undefined && (v.ids.length > 0 || v.local === true)), { message: 'a manual choice needs at least one model' });

export const modelSetSetSchema = z.strictObject({ scope: z.enum(['dialog', 'default']), set: modelSetSchema });
export type ModelSetSetInput = z.infer<typeof modelSetSetSchema>;

export const MODEL_SET_PRESETS: ReadonlyArray<{ kind: ModelSetKind; label: string; short: string; hint: string }> = [
  { kind: 'auto', label: 'Авто (по порядку из Настроек)', short: 'Авто', hint: 'Все доступные модели по порядку из Настроек; локальная последняя' },
  { kind: 'groq', label: 'Только Groq', short: 'Только Groq', hint: 'Отвечает только Groq; если он недоступен, будет ошибка, а не другая модель' },
  { kind: 'gemini', label: 'Только Gemini', short: 'Только Gemini', hint: 'Отвечает только Gemini; если он недоступен, будет ошибка, а не другая модель' },
  { kind: 'groq+gemini', label: 'Groq + Gemini', short: 'Groq + Gemini', hint: 'Groq и Gemini, порядок из Настроек; локальная модель не подключается' },
  { kind: 'groq+gemini+local', label: 'Groq + Gemini + Локальная', short: 'Groq + Gemini + Локальная', hint: 'Groq и Gemini, а если они недоступны, локальная модель' },
  { kind: 'local', label: 'Только локальная', short: 'Только локальная', hint: 'Отвечает только локальная модель (Ollama): ничего не уходит в облако' },
  { kind: 'manual', label: 'Выбрать вручную…', short: 'Вручную', hint: 'Отметьте нужные модели галочками' },
];

const NAME: Record<string, string> = { groq: 'Groq', gemini: 'Gemini', deepseek: 'DeepSeek', openrouter: 'OpenRouter', ollama: 'Локальная' };
const nameOf = (id: string): string => NAME[id] ?? id;

/** The cloud models a choice allows (null = no restriction, the order of the Settings) and whether the local model is allowed. */
export function setMembers(set: ModelSet): { cloud: string[] | null; local: boolean } {
  switch (set.kind) {
    case 'auto':
      return { cloud: null, local: true };
    case 'groq':
      return { cloud: ['groq'], local: false };
    case 'gemini':
      return { cloud: ['gemini'], local: false };
    case 'groq+gemini':
      return { cloud: ['groq', 'gemini'], local: false };
    case 'groq+gemini+local':
      return { cloud: ['groq', 'gemini'], local: true };
    case 'local':
      return { cloud: [], local: true };
    case 'manual':
      return { cloud: [...(set.ids ?? [])], local: set.local === true };
  }
}

export function modelSetLabel(set: ModelSet): string {
  if (set.kind === 'manual') {
    const names = [...(set.ids ?? []).map(nameOf), ...(set.local ? [nameOf('ollama')] : [])];
    return `Вручную: ${names.join(', ')}`;
  }
  return MODEL_SET_PRESETS.find((p) => p.kind === set.kind)?.short ?? 'Авто';
}

/**
 * What goes to the agent for a request: the cloud models in the order of the Settings, cut to the chosen ones and to those that
 * can be used at all, and whether the local model is allowed. A private request gets no cloud model and always the local one.
 */
export function applyModelSet(set: ModelSet, order: readonly string[] | undefined, usableCloud: readonly string[], isPrivate: boolean): { providerOrder: string[] | undefined; allowLocal: boolean } {
  if (isPrivate) return { providerOrder: [], allowLocal: true };
  const members = setMembers(set);
  if (members.cloud === null) return { providerOrder: order === undefined ? undefined : [...order], allowLocal: true };
  const base = order ?? usableCloud;
  const chosen = base.filter((id) => members.cloud!.includes(id) && usableCloud.includes(id));
  return { providerOrder: [...new Set(chosen)], allowLocal: members.local };
}

/** The members of a choice that cannot answer now, with the reason in plain words (they are shown grey). */
export function unavailableInSet(set: ModelSet, rows: readonly ProviderRow[]): Array<{ id: string; reason: string }> {
  const members = setMembers(set);
  const ids = members.cloud ?? rows.filter((r) => r.kind === 'cloud').map((r) => r.id);
  const out: Array<{ id: string; reason: string }> = [];
  for (const id of ids) {
    const row = rows.find((r) => r.id === id);
    if (row === undefined) out.push({ id, reason: 'нет в списке' });
    else if (row.blocked) out.push({ id, reason: row.blocked });
    else if (row.enabled === false) out.push({ id, reason: 'выключена в Настройках' });
    else if (!row.available) out.push({ id, reason: row.cooldownKind ? reasonText(row.cooldownKind) : 'временно недоступна' });
  }
  return out;
}
