/**
 * The order of the model providers that the owner picks in the app.
 * Plain data and no Node imports: the app window (renderer) uses the types too.
 *
 * Rules: Ollama is always last and cannot be switched off (the guaranteed fallback); only providers that are
 * usable (have a key and are allowed by the environment) can be in the order; the environment is the ceiling.
 * "private" and the Cloud switch are not decided here: the router applies them to every order.
 */

import { CLOUD_PROVIDER_IDS } from '../config/provider-presets.js';

export const LOCAL_ID = 'ollama';
export const CLOUD_IDS: readonly string[] = CLOUD_PROVIDER_IDS;
const KNOWN_IDS: readonly string[] = [...CLOUD_IDS, LOCAL_ID];
const MAX_ITEMS = 8;

/** What is saved: all usable cloud providers in the owner's order, then Ollama; `disabled` are the cloud ones switched off. */
export interface StoredOrder {
  order: string[];
  disabled: string[];
}

export interface OrderRow {
  id: string;
  enabled: boolean;
}

const isStringList = (v: unknown): v is string[] => Array.isArray(v) && v.length <= MAX_ITEMS && v.every((x) => typeof x === 'string');
const hasDuplicates = (list: readonly string[]) => new Set(list).size !== list.length;

/** Shape and rules that do not depend on what is usable. Returns an error text or undefined. */
function shapeError(c: unknown): string | undefined {
  if (c === null || typeof c !== 'object' || Array.isArray(c)) return 'Порядок моделей задан неверно';
  const o = c as Record<string, unknown>;
  const keys = Object.keys(o);
  if (keys.length !== 2 || !keys.includes('order') || !keys.includes('disabled')) return 'Порядок моделей задан неверно';
  if (!isStringList(o['order']) || !isStringList(o['disabled'])) return 'Порядок моделей задан неверно';
  const { order, disabled } = o as { order: string[]; disabled: string[] };
  const unknown = order.find((id) => !KNOWN_IDS.includes(id));
  if (unknown !== undefined) return `Неизвестный провайдер «${unknown}»`;
  if (hasDuplicates(order) || hasDuplicates(disabled)) return 'В порядке моделей есть повторы';
  if (order[order.length - 1] !== LOCAL_ID) return 'Ollama должна быть последней: это запасной вариант, который всегда остаётся';
  if (disabled.includes(LOCAL_ID)) return 'Ollama нельзя отключить';
  if (disabled.some((id) => !order.includes(id))) return 'Отключён провайдер, которого нет в порядке';
  return undefined;
}

/** What the owner wants to save, checked against the providers that are usable right now. */
export function validateOrderInput(candidate: unknown, usable: readonly string[]): { ok: true; value: StoredOrder } | { ok: false; error: string } {
  const bad = shapeError(candidate);
  if (bad) return { ok: false, error: bad };
  const { order, disabled } = candidate as StoredOrder;
  const cloud = order.filter((id) => id !== LOCAL_ID);
  const notUsable = cloud.find((id) => !usable.includes(id));
  if (notUsable !== undefined) return { ok: false, error: `Провайдер «${notUsable}» сейчас недоступен` };
  const missing = usable.find((id) => !cloud.includes(id));
  if (missing !== undefined) return { ok: false, error: `Список устарел: в нём нет провайдера «${missing}». Обновите окно` };
  return { ok: true, value: { order: [...order], disabled: [...disabled] } };
}

/**
 * What was saved earlier, checked again. A damaged value reads as "nothing saved" (the default order).
 * A provider that is not usable any more is dropped without calling the value damaged.
 */
export function resolveStoredOrder(raw: string | undefined, usable: readonly string[]): { stored: StoredOrder | undefined; damaged: boolean } {
  if (raw === undefined) return { stored: undefined, damaged: false };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { stored: undefined, damaged: true };
  }
  if (shapeError(parsed) !== undefined) return { stored: undefined, damaged: true };
  const saved = parsed as StoredOrder;
  const keep = (id: string) => id === LOCAL_ID || usable.includes(id);
  return { stored: { order: saved.order.filter(keep), disabled: saved.disabled.filter(keep) }, damaged: false };
}

/** The cloud providers in the order they are shown, with their switch. New usable providers come last and OFF. */
export function effectiveCloudRows(stored: StoredOrder | undefined, usable: readonly string[]): OrderRow[] {
  if (stored === undefined) return usable.map((id) => ({ id, enabled: true }));
  const saved = stored.order.filter((id) => id !== LOCAL_ID && usable.includes(id));
  const fresh = usable.filter((id) => !saved.includes(id));
  return [...saved.map((id) => ({ id, enabled: !stored.disabled.includes(id) })), ...fresh.map((id) => ({ id, enabled: false }))];
}

/** What main sends with a request: the enabled cloud providers in order. undefined = nothing was saved (keep the environment order). */
export function runOrderOf(stored: StoredOrder | undefined, usable: readonly string[]): string[] | undefined {
  if (stored === undefined) return undefined;
  return effectiveCloudRows(stored, usable).filter((r) => r.enabled).map((r) => r.id);
}

/**
 * The agent side: whatever main sent, the result holds only cloud providers that the agent itself allows,
 * once each, in the given order. Anything that is not a list means "no order" (the environment order stays).
 */
export function clampRunOrder(candidate: unknown, allowedCloud: readonly string[]): string[] | undefined {
  if (!Array.isArray(candidate)) return undefined;
  const out: string[] = [];
  for (const id of candidate) {
    if (typeof id === 'string' && allowedCloud.includes(id) && CLOUD_IDS.includes(id) && !out.includes(id)) out.push(id);
  }
  return out;
}
