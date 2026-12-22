export const MIN_STEPS = 15;
export const MAX_STEPS = 25;

export function assertStepLimit(n: number): void {
  if (!Number.isInteger(n) || n < MIN_STEPS || n > MAX_STEPS) {
    throw new Error(`Step limit must be an integer from ${MIN_STEPS} to ${MAX_STEPS}, got ${n}`);
  }
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const o = value as Record<string, unknown>;
    return `{${Object.keys(o)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable(o[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'undefined';
}

interface StepLike {
  toolCalls?: ReadonlyArray<{ toolName?: string; input?: unknown; args?: unknown }>;
  usage?: { totalTokens?: number };
}

/**
 * Stateless version of the repeat/token limits for the stopWhen option of Mastra, which only sees finished steps.
 * Step and time limits are handled by `maxSteps` and `modelSettings.timeout.totalMs`.
 */
export function stopReasonFromSteps(
  steps: ReadonlyArray<StepLike>,
  opts: { maxTokens: number; repeatLimit?: number },
): 'repeat' | 'max_tokens' | null {
  const repeatLimit = opts.repeatLimit ?? 3;
  const keys = steps.flatMap((s) => (s.toolCalls ?? []).map((c) => `${c.toolName}:${stable(c.input ?? c.args)}`));
  let run = 0;
  for (let i = 0; i < keys.length; i++) {
    run = i > 0 && keys[i] === keys[i - 1] ? run + 1 : 1;
    if (run >= repeatLimit) return 'repeat';
  }
  const tokens = steps.reduce((sum, s) => sum + (s.usage?.totalTokens ?? 0), 0);
  return tokens >= opts.maxTokens ? 'max_tokens' : null;
}

/** Stops the task after `limit` identical tool calls in a row (same tool, same args). */
export function createRepeatDetector(opts: { limit?: number } = {}) {
  const limit = opts.limit ?? 3;
  let lastKey: string | undefined;
  let count = 0;
  let stopped = false;
  return {
    record(tool: string, args: unknown): { stop: boolean } {
      const key = `${tool}:${stable(args)}`;
      count = key === lastKey ? count + 1 : 1;
      lastKey = key;
      if (count >= limit) stopped = true;
      return { stop: stopped };
    },
  };
}

export type LimitReason = 'max_steps' | 'max_tokens' | 'max_time';

export function createRunLimits(opts: { maxSteps: number; maxTokens: number; maxMs: number; now: () => number }) {
  assertStepLimit(opts.maxSteps);
  const started = opts.now();
  return {
    check(used: { steps: number; tokens: number }): { ok: true } | { ok: false; reason: LimitReason } {
      if (used.steps >= opts.maxSteps) return { ok: false, reason: 'max_steps' };
      if (used.tokens >= opts.maxTokens) return { ok: false, reason: 'max_tokens' };
      if (opts.now() - started >= opts.maxMs) return { ok: false, reason: 'max_time' };
      return { ok: true };
    },
  };
}
