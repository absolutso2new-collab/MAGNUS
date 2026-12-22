import { classifyError, type ErrorKind } from '../../core/error-classifier.js';
import { makeProxyFetch } from '../../core/proxy-fetch.js';
import { classifyProbeFailure } from '../../core/probe.js';
import { PROXY_KEY_NAME } from '../../core/proxy.js';
import type { ProbeResult, ProbeTarget, ProbeVerdict } from '../shared/connections.js';

/** Up to this is "работает", up to SLOW_MS is "медленно", more (or no answer) is "не работает". */
export const OK_MS = 4000;
export const SLOW_MS = 10_000;

const GEMINI_URL = (model: string) => `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';
const GEMINI_MODEL = 'gemini-flash-lite-latest';
const GROQ_MODEL = 'openai/gpt-oss-120b';

/** Verdict of a successful answer by its time. */
export function judgeProbe(input: { status: number; ms: number }): { verdict: ProbeVerdict; reason: string } {
  if (input.status < 200 || input.status >= 300) return { verdict: 'fail', reason: `Ответ ${input.status}` };
  if (input.ms < OK_MS) return { verdict: 'ok', reason: 'Ответ получен' };
  if (input.ms < SLOW_MS) return { verdict: 'slow', reason: 'Ответ получен, но медленно' };
  return { verdict: 'fail', reason: `Ответ пришёл дольше ${SLOW_MS / 1000} с` };
}

const REASON_BY_KIND: Partial<Record<ErrorKind, string>> = {
  location: 'Google не поддерживает регион выхода (400, локация): смените прокси',
  auth: 'Ключ не принят (401)',
  payment: 'Нет средств или исчерпан лимит ключа (402)',
  forbidden: 'Доступ запрещён (403): ключ не принят или регион не поддерживается',
  rate_limit: 'Лимит запросов (429): связь есть, но лимит ключа исчерпан',
  server_error: 'Сбой сервера провайдера (5xx)',
  bad_request: 'Запрос отклонён (400)',
};

/** True when the error (or a cause) talks about HTTP 407 from the proxy. */
function mentions407(err: unknown, depth = 0): boolean {
  if (typeof err !== 'object' || err === null || depth > 4) return false;
  const e = err as { message?: unknown; cause?: unknown };
  return (typeof e.message === 'string' && /\b407\b/.test(e.message)) || mentions407(e.cause, depth + 1);
}

/** A reason for a thrown error. Only fixed texts: the raw message can carry the proxy address or a key. */
function reasonForError(err: unknown, viaProxy: boolean): string {
  const timedOut = typeof err === 'object' && err !== null && ['TimeoutError', 'AbortError'].includes((err as { name?: string }).name ?? '');
  if (timedOut) return `Не ответил за ${SLOW_MS / 1000} с`;
  if (viaProxy && mentions407(err)) return 'Прокси требует логин и пароль или они неверны (407)';
  const label = classifyProbeFailure(err, viaProxy);
  if (label === 'прокси') return 'Прокси недоступен или не отвечает';
  if (label === 'таймаут') return `Не ответил за ${SLOW_MS / 1000} с`;
  if (label === 'сеть') return 'Нет связи с провайдером';
  return 'Ошибка соединения';
}

export interface ProbeRunnerDeps {
  /** The fetch for a target. Default: Gemini through the proxy (when one is set), everything else direct. */
  fetchFor?: (target: ProbeTarget, viaProxy: boolean, proxyUrl: string | undefined) => typeof fetch;
  now?: () => number;
  timeoutMs?: number;
}

/**
 * One live request, started only by the owner's button. Gemini goes through the proxy (if one is set), Groq directly.
 * The answer holds a verdict, the time and a fixed reason text: no address, login, password or key, and no country lookup.
 */
export async function runConnectionProbe(target: ProbeTarget, secrets: Readonly<Record<string, string>>, deps: ProbeRunnerDeps = {}, model?: string): Promise<ProbeResult> {
  const now = deps.now ?? (() => performance.now());
  const timeoutMs = deps.timeoutMs ?? SLOW_MS;
  const proxyUrl = target === 'gemini' ? secrets[PROXY_KEY_NAME] : undefined;
  const viaProxy = proxyUrl !== undefined;
  const fail = (reason: string, ms?: number): ProbeResult => ({ target, verdict: 'fail', ...(ms !== undefined ? { ms } : {}), reason, viaProxy });

  let doFetch: typeof fetch;
  try {
    doFetch = deps.fetchFor ? deps.fetchFor(target, viaProxy, proxyUrl) : viaProxy ? makeProxyFetch(proxyUrl) : fetch;
  } catch {
    return fail('Адрес прокси не принят');
  }

  const request: Parameters<typeof fetch> =
    target === 'gemini'
      ? [
          GEMINI_URL(model ?? GEMINI_MODEL),
          {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-goog-api-key': secrets.GEMINI_API_KEY ?? '' },
            body: JSON.stringify({ contents: [{ parts: [{ text: 'ping' }] }], generationConfig: { maxOutputTokens: 8 } }),
            signal: AbortSignal.timeout(timeoutMs),
          },
        ]
      : [
          GROQ_URL,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json', authorization: `Bearer ${secrets.GROQ_API_KEY ?? ''}` },
            body: JSON.stringify({ model: model ?? GROQ_MODEL, messages: [{ role: 'user', content: 'ping' }], max_tokens: 16 }),
            signal: AbortSignal.timeout(timeoutMs),
          },
        ];

  const t0 = now();
  let res: Response;
  try {
    res = await doFetch(...request);
  } catch (err) {
    return fail(reasonForError(err, viaProxy), Math.round(now() - t0));
  }
  const ms = Math.round(now() - t0);
  if (res.ok) {
    await res.body?.cancel().catch(() => undefined);
    return { target, ...judgeProbe({ status: res.status, ms }), ms, viaProxy };
  }
  // the body is only used to tell "location" from other 400s; it is never shown
  let body = '';
  try {
    body = (await res.text()).slice(0, 500);
  } catch {
    body = '';
  }
  if (res.status === 407) return fail('Прокси требует логин и пароль или они неверны (407)', ms);
  const kind = classifyError({ status: res.status, message: body }).kind;
  return fail(REASON_BY_KIND[kind] ?? `Ответ ${res.status}`, ms);
}
