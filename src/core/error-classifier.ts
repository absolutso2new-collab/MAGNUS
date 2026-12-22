/**
 * Maps a provider/transport error to a routing decision.
 * Shared by the router (cooldowns) and the connectivity script (error column).
 * Pure function: no I/O, no clock.
 */

export const COOLDOWN = {
  /** 400 location / 403 / 401: provider is unavailable for us, do not retry soon. */
  unavailableMs: 6 * 60 * 60_000,
  /** 429 without a Retry-After header. */
  rateLimitDefaultMs: 60_000,
  /** Upper bound for a 429 wait (e.g. daily quota would say "wait 20 hours"). */
  rateLimitMaxMs: 60 * 60_000,
  /** 5xx / timeout / network: short pause before trying this provider again. */
  transientMs: 30_000,
  /** 402: no money or the key limit is spent (OpenRouter, DeepSeek). Checked again after this. */
  paymentMs: 30 * 60_000,
} as const;

export type ErrorKind =
  | 'location'
  | 'forbidden'
  | 'auth'
  | 'payment'
  | 'bad_request'
  | 'rate_limit'
  | 'server_error'
  | 'timeout'
  | 'network'
  | 'unknown';

export type RouteAction = 'cooldown' | 'wait_reset' | 'next_model';

export interface ErrorDecision {
  kind: ErrorKind;
  action: RouteAction;
  cooldownMs?: number;
}

export interface ErrorLike {
  status?: number;
  statusCode?: number;
  code?: string;
  name?: string;
  message?: string;
  retryAfterSeconds?: number;
  timedOut?: boolean;
  cause?: unknown;
}

const LOCATION_RE = /location is not supported|not available in your (country|region)|unsupported (country|region)/i;
const TOO_LARGE_RE = /request too large|tokens per minute|\(TPM\)/i;
const TIMEOUT_CODES = new Set(['ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT']);
const NETWORK_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'EPIPE']);

function statusOf(e: ErrorLike): number | undefined {
  return e.status ?? e.statusCode;
}

/** Walks `cause` so wrapped errors (fetch failed -> ECONNREFUSED) are still recognised. */
function flatten(err: unknown, depth = 0): ErrorLike[] {
  if (typeof err !== 'object' || err === null || depth > 4) return [];
  const e = err as ErrorLike;
  return [e, ...flatten(e.cause, depth + 1)];
}

export function classifyError(err: unknown): ErrorDecision {
  const chain = flatten(err);

  const status = chain.map(statusOf).find((s) => s !== undefined);
  const message = chain.map((e) => e.message ?? '').join(' | ');

  if (status !== undefined) {
    if (status === 400) {
      return LOCATION_RE.test(message)
        ? { kind: 'location', action: 'cooldown', cooldownMs: COOLDOWN.unavailableMs }
        : { kind: 'bad_request', action: 'next_model' };
    }
    if (status === 413) return { kind: 'rate_limit', action: 'next_model', cooldownMs: COOLDOWN.rateLimitDefaultMs };
    if (status === 403) return { kind: 'forbidden', action: 'cooldown', cooldownMs: COOLDOWN.unavailableMs };
    if (status === 401) return { kind: 'auth', action: 'cooldown', cooldownMs: COOLDOWN.unavailableMs };
    if (status === 402) {
      const retry = chain.map((e) => e.retryAfterSeconds).find((s) => typeof s === 'number');
      return { kind: 'payment', action: 'cooldown', cooldownMs: retry === undefined ? COOLDOWN.paymentMs : Math.min(retry * 1000, COOLDOWN.rateLimitMaxMs) };
    }
    if (status === 429) {
      const retry = chain.map((e) => e.retryAfterSeconds).find((s) => typeof s === 'number');
      const ms = retry === undefined ? COOLDOWN.rateLimitDefaultMs : Math.min(retry * 1000, COOLDOWN.rateLimitMaxMs);
      return { kind: 'rate_limit', action: 'wait_reset', cooldownMs: ms };
    }
    if (status >= 500 && status <= 599) {
      return { kind: 'server_error', action: 'next_model', cooldownMs: COOLDOWN.transientMs };
    }
  }

  if (TOO_LARGE_RE.test(message)) return { kind: 'rate_limit', action: 'next_model', cooldownMs: COOLDOWN.rateLimitDefaultMs };

  const isTimeout = chain.some(
    (e) => e.timedOut === true || e.name === 'TimeoutError' || e.name === 'MastraTimeoutError' || (e.code !== undefined && TIMEOUT_CODES.has(e.code)),
  );
  if (isTimeout) return { kind: 'timeout', action: 'next_model', cooldownMs: COOLDOWN.transientMs };

  if (chain.some((e) => e.code !== undefined && NETWORK_CODES.has(e.code))) {
    return { kind: 'network', action: 'next_model', cooldownMs: COOLDOWN.transientMs };
  }

  return { kind: 'unknown', action: 'next_model' };
}
