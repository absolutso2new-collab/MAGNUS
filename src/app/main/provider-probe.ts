import { presetById } from '../../config/provider-presets.js';
import { createHostGuardFetch, HostGuardError } from '../../core/host-guard.js';
import type { ProbeResult } from '../shared/connections.js';
import { judgeProbe, SLOW_MS } from './connection-probe.js';

export type ProviderProbeTarget = 'deepseek' | 'openrouter';

export interface ToolProbeResult {
  target: ProviderProbeTarget;
  verdict: 'ok' | 'fail';
  ms?: number;
  reason: string;
}

interface Deps {
  fetch?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
  /** The model of the chat request; DeepSeek: the owner's choice or the default. */
  model?: string;
}

const MAX_MODELS = 200;
const MODEL_ID = /^[A-Za-z0-9._:/~-]{1,100}$/;

/** The model names out of an answer of "list models": plain names only, once each, sorted, at most 200. Nothing else is taken (no descriptions). */
export function sanitizeModelIds(body: unknown): string[] {
  const data = body !== null && typeof body === 'object' ? (body as { data?: unknown }).data : undefined;
  if (!Array.isArray(data)) return [];
  const ids = new Set<string>();
  for (const item of data) {
    const id = item !== null && typeof item === 'object' ? (item as { id?: unknown }).id : undefined;
    if (typeof id === 'string' && MODEL_ID.test(id)) ids.add(id);
  }
  return [...ids].sort().slice(0, MAX_MODELS);
}

/** The most of the answer "list models" that is read (2 MB); what is over is thrown away and the list counts as not had. */
const MAX_LIST_BYTES = 2 * 1024 * 1024;

/** Reads a JSON body with a size limit. Over the limit: the stream is cancelled and the result is undefined. */
async function readJsonLimited(res: Response, maxBytes: number): Promise<unknown> {
  const reader = res.body?.getReader();
  if (!reader) return undefined;
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return undefined;
      }
      chunks.push(value);
    }
  } catch {
    return undefined;
  }
  try {
    return JSON.parse(new TextDecoder().decode(Buffer.concat(chunks)));
  } catch {
    return undefined;
  }
}

/** A fixed text per status. The body of an answer is never shown: it can repeat a key. */
function statusReason(status: number): string {
  if (status === 401) return 'Ключ не принят (401)';
  if (status === 402) return 'Нет средств или исчерпан лимит ключа (402)';
  if (status === 403) return 'Доступ запрещён (403): ключ не принят или недоступен';
  if (status === 429) return 'Лимит запросов (429): связь есть, но лимит исчерпан';
  if (status === 400) return 'Запрос отклонён (400)';
  if (status >= 500 && status <= 599) return 'Сбой сервера провайдера (5xx)';
  return `Ответ ${status}`;
}

function errorReason(err: unknown): string {
  if (err instanceof HostGuardError) return 'Адрес провайдера не разрешён';
  const name = typeof err === 'object' && err !== null ? (err as { name?: string }).name : undefined;
  if (name === 'TimeoutError' || name === 'AbortError') return `Не ответил за ${SLOW_MS / 1000} с`;
  return 'Нет связи с провайдером';
}

/** Every request of a check goes through the host guard of its provider. */
function guardedFetch(target: ProviderProbeTarget, deps: Deps): { f: typeof fetch; base: string } {
  const preset = presetById(target)!;
  const f = createHostGuardFetch({ allowedHosts: [preset.host], ...(deps.fetch ? { baseFetch: deps.fetch } : {}) });
  return { f, base: preset.baseUrl };
}

const headersFor = (key: string, json: boolean): Record<string, string> => ({ authorization: `Bearer ${key}`, ...(json ? { 'content-type': 'application/json' } : {}) });

/** What OpenRouter is asked on every chat request: providers that do not collect data (same as in the model factory). */
const withDeny = (target: ProviderProbeTarget, body: Record<string, unknown>): Record<string, unknown> => (target === 'openrouter' ? { ...body, provider: { data_collection: 'deny' } } : body);

/**
 * The live check, started only by the owner's button. DeepSeek: one short chat request, then the list of models.
 * OpenRouter: the free call that checks the key (no tokens are spent), then the list. The answer holds a verdict, the time,
 * a fixed reason and the list of model names; never an address, a key or the body of an answer.
 */
export async function probeProvider(target: ProviderProbeTarget, key: string, deps: Deps = {}): Promise<ProbeResult> {
  const { f, base } = guardedFetch(target, deps);
  const now = deps.now ?? (() => performance.now());
  const timeout = deps.timeoutMs ?? SLOW_MS;
  const fail = (reason: string, ms?: number): ProbeResult => ({ target, verdict: 'fail', ...(ms !== undefined ? { ms } : {}), reason, viaProxy: false });

  const t0 = now();
  let res: Response;
  try {
    res =
      target === 'deepseek'
        ? await f(`${base}/chat/completions`, { method: 'POST', headers: headersFor(key, true), body: JSON.stringify({ model: deps.model ?? presetById('deepseek')!.defaultModel, messages: [{ role: 'user', content: 'ping' }], max_tokens: 16 }), signal: AbortSignal.timeout(timeout) })
        : await f(`${base}/key`, { method: 'GET', headers: headersFor(key, false), signal: AbortSignal.timeout(timeout) });
  } catch (err) {
    return fail(errorReason(err), Math.round(now() - t0));
  }
  const ms = Math.round(now() - t0);
  await res.body?.cancel().catch(() => undefined);
  if (!res.ok) return fail(statusReason(res.status), ms);
  const judged = judgeProbe({ status: res.status, ms });

  // the list of models, after a good answer only; a list that cannot be had does not spoil the check
  let models: string[] | undefined;
  try {
    const list = await f(`${base}/models`, { method: 'GET', headers: headersFor(key, false), signal: AbortSignal.timeout(timeout) });
    if (list.ok) {
      const ids = sanitizeModelIds(await readJsonLimited(list, MAX_LIST_BYTES));
      if (ids.length > 0) models = ids;
    } else {
      await list.body?.cancel().catch(() => undefined);
    }
  } catch {
    models = undefined;
  }
  return { target, ...judged, ms, viaProxy: false, ...(models ? { models } : { modelsNote: 'Список моделей недоступен: выберите из известных или повторите проверку' }) };
}

const LIST_DIR_TOOL = {
  type: 'function',
  function: { name: 'list_dir', description: 'List the files of a folder.', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } },
};

/**
 * One safe request: the model is offered a single tool, list_dir, and asked to use it. Only what it asks for is read; nothing is run
 * and nothing is sent back. Says whether this model can call a tool in a usable way.
 */
export async function probeToolCall(target: ProviderProbeTarget, key: string, model: string, deps: Deps = {}): Promise<ToolProbeResult> {
  const { f, base } = guardedFetch(target, deps);
  const now = deps.now ?? (() => performance.now());
  const t0 = now();
  const fail = (reason: string, ms?: number): ToolProbeResult => ({ target, verdict: 'fail', ...(ms !== undefined ? { ms } : {}), reason });
  let res: Response;
  try {
    res = await f(`${base}/chat/completions`, {
      method: 'POST',
      headers: headersFor(key, true),
      body: JSON.stringify(withDeny(target, { model, messages: [{ role: 'user', content: 'Покажи список файлов в папке: вызови инструмент list_dir с path ".".' }], tools: [LIST_DIR_TOOL], max_tokens: 64 })),
      signal: AbortSignal.timeout(deps.timeoutMs ?? SLOW_MS),
    });
  } catch (err) {
    return fail(errorReason(err), Math.round(now() - t0));
  }
  const ms = Math.round(now() - t0);
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    return fail(statusReason(res.status), ms);
  }
  const body = (await res.json().catch(() => undefined)) as { choices?: Array<{ message?: { tool_calls?: Array<{ function?: { name?: unknown; arguments?: unknown } }> } }> } | undefined;
  if (body === undefined || typeof body !== 'object' || body === null) return fail('Неожиданный ответ провайдера', ms);
  const call = body.choices?.[0]?.message?.tool_calls?.[0]?.function;
  if (!call || call.name !== 'list_dir') return fail('Модель не вызвала инструмент list_dir: инструменты с ней могут не работать', ms);
  let args: unknown;
  try {
    args = typeof call.arguments === 'string' ? JSON.parse(call.arguments) : undefined;
  } catch {
    args = undefined;
  }
  if (args === null || typeof args !== 'object' || typeof (args as { path?: unknown }).path !== 'string') return fail('Модель вернула неверные аргументы вызова инструмента', ms);
  return { target, verdict: 'ok', ms, reason: 'Модель вызвала инструмент list_dir с корректными аргументами' };
}
