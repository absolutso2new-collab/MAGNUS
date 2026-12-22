import { z } from 'zod';

/** The daily token cap of a provider: a whole number between these (set by the owner, lowers what a provider may spend per day). */
export const USAGE_MIN_LIMIT = 1_000;
export const USAGE_MAX_LIMIT = 100_000_000;

export interface UsageRow {
  provider: string;
  calls: number;
  /** Calls that failed (an error status or a switch to the next provider). */
  errors: number;
  tokens: number;
}

export interface UsagePanel {
  /** Today in local time, YYYY-MM-DD. */
  day: string;
  today: UsageRow[];
  /** Daily caps in tokens per cloud provider; a provider without an entry has none. */
  limits: Record<string, number>;
}

/** Strict: a provider id and a whole number or null (remove the cap). The ranges are checked in main. */
export const usageLimitSetSchema = z.strictObject({ provider: z.string().max(32), tokens: z.number().int().nullable() });
