import type { ModelCallInfo } from './app-log.js';
import { classifyError } from './error-classifier.js';
import type { ProviderRouter } from './router.js';

/** A short "limit reached" answer: wait the time the provider names and send the same request again. */
export interface WaitOnLimit {
  /** Longer waits are not waited for: the provider is paused and the next model answers. */
  maxWaitMs: number;
  /** How many repeats at most. */
  tries: number;
  /** Replaceable in tests; must end with an AbortError when the signal fires. */
  sleep?: (ms: number, signal?: AbortSignal | null) => Promise<void>;
}

export interface ObservedFetchOptions {
  providerId: string;
  model: string;
  fetchImpl?: typeof fetch;
  router: Pick<ProviderRouter, 'report' | 'reportSuccess'>;
  log: { modelCall(info: ModelCallInfo): void };
  now?: () => number;
  waitOnLimit?: WaitOnLimit;
}

/** A little more than the named time: the provider counts tokens in a sliding window. */
const WAIT_MARGIN_MS = 300;
const TRY_AGAIN_RE = /try again in\s+(?:(\d+(?:\.\d+)?)\s*(ms|s)\b|(?:(\d+)m)?(\d+(?:\.\d+)?)s)/i;

function defaultSleep(ms: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('aborted', 'AbortError'));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('aborted', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** The wait the provider asks for, in ms: the Retry-After header, else "try again in 4.8s" / "250ms" from the text. undefined = not named. */
export function limitWaitMs(retryAfterSeconds: number | undefined, message: string): number | undefined {
  if (retryAfterSeconds !== undefined && Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0) return retryAfterSeconds * 1000;
  const m = TRY_AGAIN_RE.exec(message);
  if (!m) return undefined;
  if (m[1] !== undefined) return m[2]!.toLowerCase() === 'ms' ? Number(m[1]) : Number(m[1]) * 1000;
  return (Number(m[3] ?? 0) * 60 + Number(m[4])) * 1000;
}

/** The body can be sent a second time only when it is plain data, not a stream. */
function isRepeatable(init: Parameters<typeof fetch>[1]): boolean {
  const body = init?.body;
  return body === undefined || body === null || typeof body === 'string' || body instanceof ArrayBuffer || ArrayBuffer.isView(body) || body instanceof URLSearchParams;
}

/**
 * Wraps fetch for one provider so the router and the log see the real HTTP status.
 * Mastra fallback hides status codes; this is where 400/403/429/5xx are noticed.
 * The caller always gets the original response (the body is only read from a clone).
 * With `waitOnLimit` a short 429 is waited out and repeated first; only the last answer is reported and logged.
 */
export function createObservedFetch(opts: ObservedFetchOptions): typeof fetch {
  const doFetch = opts.fetchImpl ?? fetch;
  const now = opts.now ?? (() => Date.now());
  const base = { provider: opts.providerId, model: opts.model };
  const sleep = opts.waitOnLimit?.sleep ?? defaultSleep;

  return (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const t0 = now();
    let repeats = 0;
    for (;;) {
      let res: Response;
      try {
        res = await doFetch(input, init);
      } catch (err) {
        opts.router.report(opts.providerId, err);
        opts.log.modelCall({ ...base, ms: now() - t0, fallbackReason: classifyError(err).kind });
        throw err;
      }
      const ms = now() - t0;
      if (res.ok) {
        opts.router.reportSuccess(opts.providerId);
        opts.log.modelCall({ ...base, status: res.status, ms });
        return res;
      }
      const message = await res
        .clone()
        .text()
        .then(
          (t) => t.slice(0, 500),
          () => '',
        );
      const retry = Number(res.headers.get('retry-after'));
      const retryAfter = Number.isFinite(retry) && retry > 0 ? retry : undefined;
      const info = { status: res.status, message, ...(retryAfter !== undefined ? { retryAfterSeconds: retryAfter } : {}) };

      const wait = opts.waitOnLimit !== undefined && res.status === 429 && repeats < opts.waitOnLimit.tries && isRepeatable(init) ? limitWaitMs(retryAfter, message) : undefined;
      if (wait !== undefined && opts.waitOnLimit !== undefined && wait <= opts.waitOnLimit.maxWaitMs) {
        repeats += 1;
        await sleep(Math.ceil(wait) + WAIT_MARGIN_MS, init?.signal);
        continue;
      }

      opts.router.report(opts.providerId, info);
      opts.log.modelCall({ ...base, status: res.status, ms, fallbackReason: classifyError(info).kind });
      return res;
    }
  }) as typeof fetch;
}
