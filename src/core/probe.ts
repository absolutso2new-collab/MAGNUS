import { classifyError, type ErrorKind } from './error-classifier.js';
import { redact } from './redact.js';

export interface ProbeRow {
  provider: string;
  status: string;
  ms: string;
  result: string;
}

const LABEL: Record<ErrorKind, string> = {
  location: '400 локация',
  forbidden: '403 недоступен',
  auth: '401 ключ',
  payment: '402 нет средств',
  bad_request: '400 запрос',
  rate_limit: '429 лимит',
  server_error: '5xx сервер',
  timeout: 'таймаут',
  network: 'сеть',
  unknown: 'неизвестно',
};

function hasProxyCode(err: unknown, depth = 0): boolean {
  if (typeof err !== 'object' || err === null || depth > 4) return false;
  const e = err as { code?: unknown; cause?: unknown };
  return (typeof e.code === 'string' && e.code.startsWith('UND_ERR_PROXY')) || hasProxyCode(e.cause, depth + 1);
}

/** Short label for a thrown error. A failure on the way to the proxy is reported as "прокси". */
export function classifyProbeFailure(err: unknown, viaProxy: boolean): string {
  const kind = classifyError(err).kind;
  if (kind === 'timeout') return LABEL.timeout;
  if (hasProxyCode(err) || (viaProxy && kind === 'network')) return 'прокси';
  return LABEL[kind];
}

/** One request, one table row. Secrets are scrubbed from every piece of text that reaches the row. */
export async function probe(opts: {
  provider: string;
  secrets: readonly (string | undefined)[];
  viaProxy?: boolean;
  run: () => Promise<Response>;
  now?: () => number;
}): Promise<ProbeRow> {
  const now = opts.now ?? (() => performance.now());
  const t0 = now();
  try {
    const res = await opts.run();
    const ms = String(Math.round(now() - t0));
    const body = await res.text();
    if (res.ok) {
      const remaining = res.headers.get('x-ratelimit-remaining-tokens');
      return { provider: opts.provider, status: String(res.status), ms, result: remaining ? `OK (токенов осталось/мин: ${remaining})` : 'OK' };
    }
    const retry = Number(res.headers.get('retry-after'));
    const d = classifyError({ status: res.status, message: body.slice(0, 500), retryAfterSeconds: Number.isFinite(retry) && retry > 0 ? retry : undefined });
    // the response body is only used for classification, never shown
    return { provider: opts.provider, status: String(res.status), ms, result: LABEL[d.kind] };
  } catch (err) {
    const ms = String(Math.round(now() - t0));
    const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
    const label = classifyProbeFailure(timedOut ? { name: 'TimeoutError' } : err, opts.viaProxy === true);
    const detail = err instanceof Error ? redact(err.message, opts.secrets).slice(0, 80) : '';
    return { provider: opts.provider, status: '-', ms, result: detail ? `${label} (${detail})` : label };
  }
}
