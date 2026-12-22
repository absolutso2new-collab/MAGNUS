/**
 * The limits of one task: steps, tokens, total time and the model timeouts.
 * The ceiling is what ARCHITECTURE.md and the environment allow; the owner may only lower values.
 * Plain data and no Node imports: the app window (renderer) uses the types and the names too.
 */
import { assertStepLimit } from './loop-guard.js';

export const LIMIT_KEYS = ['steps', 'tokens', 'totalMs', 'cloudFirstChunkMs', 'cloudStepMs', 'localFirstChunkMs', 'localStepMs', 'pages', 'pageChars'] as const;
export type LimitKey = (typeof LIMIT_KEYS)[number];
export type Limits = Record<LimitKey, number>;

/** The values of ARCHITECTURE.md / the config before the owner lowers anything. */
export const DEFAULT_LIMITS: Readonly<Limits> = {
  steps: 20,
  tokens: 60_000,
  totalMs: 5 * 60_000,
  // the first local call may load the model into VRAM, so local timeouts are longer
  cloudFirstChunkMs: 15_000,
  cloudStepMs: 60_000,
  localFirstChunkMs: 60_000,
  localStepMs: 180_000,
  // the browser of Magnus: pages opened per request, and characters of one page handed to the model per call (about 3000 tokens)
  pages: 6,
  pageChars: 9_000,
};

/** One run inside a session of "Автомат": the session itself holds the budget (time, steps), set by the owner on its tab. */
export const AUTOMAT_RUN_CEILING: Readonly<Limits> = { ...DEFAULT_LIMITS, steps: 100_000, tokens: 200_000_000, totalMs: 24 * 3_600_000, pages: 500 };
export const automatRunLimits = (s: { minutes: number | null; steps: number | null }, base: Readonly<Limits>): Limits => ({
  ...base,
  steps: s.steps ?? AUTOMAT_RUN_CEILING.steps,
  tokens: AUTOMAT_RUN_CEILING.tokens,
  totalMs: s.minutes === null ? AUTOMAT_RUN_CEILING.totalMs : s.minutes * 60_000,
  pages: AUTOMAT_RUN_CEILING.pages,
});

export const LIMIT_FLOORS: Readonly<Limits> = {
  steps: 1,
  tokens: 1_000,
  totalMs: 10_000,
  cloudFirstChunkMs: 1_000,
  cloudStepMs: 1_000,
  localFirstChunkMs: 1_000,
  localStepMs: 1_000,
  pages: 1,
  pageChars: 1_500,
};

/** The display names (plain Russian, also used in the refusals of main); the keys of the settings stay as they are. */
export const LIMIT_NAME: Readonly<Record<LimitKey, string>> = {
  steps: 'Сколько действий можно сделать за запуск',
  tokens: 'Сколько текста можно потратить за запуск (токены)',
  totalMs: 'Сколько времени отвести на запуск',
  cloudFirstChunkMs: 'Облачная модель: сколько ждать начала ответа',
  cloudStepMs: 'Облачная модель: сколько ждать полного ответа',
  localFirstChunkMs: 'Локальная модель: сколько ждать начала ответа',
  localStepMs: 'Локальная модель: сколько ждать полного ответа',
  pages: 'Страниц из интернета за один запрос',
  pageChars: 'Максимальная длина страницы за один вызов (знаков)',
};

/** Keys whose value is a time in milliseconds (shown in seconds). */
export const isTimeLimit = (key: LimitKey): boolean => key !== 'steps' && key !== 'tokens' && key !== 'pages' && key !== 'pageChars';

/** Keys added after the first release: a saved set without them is not damaged, they take the ceiling. */
const ADDED_LATER: ReadonlySet<LimitKey> = new Set<LimitKey>(['pages', 'pageChars']);

const FIRST_AND_STEP: ReadonlyArray<readonly [LimitKey, LimitKey]> = [
  ['cloudFirstChunkMs', 'cloudStepMs'],
  ['localFirstChunkMs', 'localStepMs'],
];

/** Only MAGNUS_MAX_STEPS can move a ceiling (inside the 15..25 range of the architecture; anything else is an error). */
export function ceilingFromEnv(env: Record<string, string | undefined>): Limits {
  const steps = env['MAGNUS_MAX_STEPS'] === undefined ? DEFAULT_LIMITS.steps : Number(env['MAGNUS_MAX_STEPS']);
  assertStepLimit(steps);
  return { ...DEFAULT_LIMITS, steps };
}

const isWhole = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);
const rangeText = (key: LimitKey, ceiling: Limits) => {
  const show = (n: number) => (isTimeLimit(key) ? `${n / 1000} с` : String(n));
  return `${LIMIT_NAME[key]}: допустимо от ${show(LIMIT_FLOORS[key])} до ${show(ceiling[key])}`;
};

/** Checks the whole set that the owner wants to save. Strict: every key, no extra keys, whole numbers, floor..ceiling. */
export function validateLimits(candidate: unknown, ceiling: Limits): { ok: true; limits: Limits } | { ok: false; error: string } {
  if (candidate === null || typeof candidate !== 'object' || Array.isArray(candidate)) return { ok: false, error: 'Лимиты заданы неверно' };
  const obj = candidate as Record<string, unknown>;
  for (const k of Object.keys(obj)) if (!(LIMIT_KEYS as readonly string[]).includes(k)) return { ok: false, error: 'Лимиты заданы неверно' };
  const out = {} as Limits;
  for (const key of LIMIT_KEYS) {
    const v = obj[key];
    if (!isWhole(v) || v < LIMIT_FLOORS[key] || v > ceiling[key]) return { ok: false, error: rangeText(key, ceiling) };
    out[key] = v;
  }
  for (const [first, step] of FIRST_AND_STEP) {
    if (out[first] > out[step]) return { ok: false, error: `${LIMIT_NAME[first]} не может быть дольше, чем ${LIMIT_NAME[step].toLowerCase()}` };
  }
  return { ok: true, limits: out };
}

/** One field at a time: a saved value that is not valid becomes the ceiling for that field. */
function fieldOrCeiling(key: LimitKey, v: unknown, ceiling: Limits): { value: number; ok: boolean } {
  if (!isWhole(v)) return { value: ceiling[key], ok: false };
  if (v > ceiling[key]) return { value: ceiling[key], ok: true }; // the ceiling was lowered after saving: cut, not damaged
  if (v < LIMIT_FLOORS[key]) return { value: ceiling[key], ok: false };
  return { value: v, ok: true };
}

function fixOrder(l: Limits, ceiling: Limits): Limits {
  const out = { ...l };
  for (const [first, step] of FIRST_AND_STEP) if (out[first] > out[step]) out[first] = Math.min(out[step], ceiling[first]);
  return out;
}

/** What was saved earlier, checked again against the (possibly changed) ceiling. */
export function resolveStoredLimits(raw: string | undefined, ceiling: Limits): { limits: Limits; damaged: boolean } {
  if (raw === undefined) return { limits: { ...ceiling }, damaged: false };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { limits: { ...ceiling }, damaged: true };
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return { limits: { ...ceiling }, damaged: true };
  const obj = parsed as Record<string, unknown>;
  const out = {} as Limits;
  let damaged = false;
  for (const key of LIMIT_KEYS) {
    if (obj[key] === undefined && ADDED_LATER.has(key)) {
      out[key] = ceiling[key];
      continue;
    }
    const r = fieldOrCeiling(key, obj[key], ceiling);
    out[key] = r.value;
    if (!r.ok) damaged = true;
  }
  return { limits: fixOrder(out, ceiling), damaged };
}

/** The agent side: whatever main sent, the result is never above the ceiling and never below the floor. */
export function clampLimits(candidate: Partial<Record<LimitKey, unknown>> | undefined, ceiling: Limits): Limits {
  const out = {} as Limits;
  for (const key of LIMIT_KEYS) {
    const v = candidate?.[key];
    out[key] = !isWhole(v) ? ceiling[key] : Math.min(ceiling[key], Math.max(LIMIT_FLOORS[key], v));
  }
  return fixOrder(out, ceiling);
}
