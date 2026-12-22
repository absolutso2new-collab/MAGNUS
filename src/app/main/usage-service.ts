import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { CLOUD_PROVIDER_IDS } from '../../config/provider-presets.js';
import type { ActionEntry } from '../../security/action-log.js';
import type { ModelCallEvent } from '../shared/agent-protocol.js';
import { USAGE_MAX_LIMIT, USAGE_MIN_LIMIT, type UsagePanel, type UsageRow } from '../shared/usage.js';
import { UserFacingError } from './ipc-guard.js';
import type { SettingsStore } from './settings-store.js';

const LIMITS_KEY = 'usage_limits';
const PROVIDER_ID = /^[a-z][a-z0-9_]{1,20}$/;

const dayOf = (ms: number): string => {
  const d = new Date(ms);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
};

const isFailedCall = (c: ModelCallEvent) => c.fallbackReason !== undefined || (c.status !== undefined && c.status >= 400);

/**
 * The counter of calls and tokens per provider and day, and the daily token cap per cloud provider.
 * Only numbers are stored (no text of a request or an answer). Tokens are the totals our code counts from the stream.
 * Money is not counted: prices change and differ per model.
 */
export async function createUsageService(deps: {
  url: string;
  settings: Pick<SettingsStore, 'getRaw' | 'setRaw'>;
  actionLog: { append(entry: ActionEntry): void };
  now?: () => number;
}) {
  if (deps.url.startsWith('file:')) mkdirSync(path.dirname(decodeURI(deps.url.slice(5))), { recursive: true });
  const db = createClient({ url: deps.url });
  const now = deps.now ?? (() => Date.now());
  await db.execute(`CREATE TABLE IF NOT EXISTS usage (
    day TEXT NOT NULL,
    provider TEXT NOT NULL,
    calls INTEGER NOT NULL DEFAULT 0,
    errors INTEGER NOT NULL DEFAULT 0,
    tokens INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (day, provider)
  )`);

  const bump = async (provider: string, calls: number, errors: number, tokens: number) => {
    if (!PROVIDER_ID.test(provider)) return;
    await db.execute({
      sql: `INSERT INTO usage (day, provider, calls, errors, tokens) VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(day, provider) DO UPDATE SET calls = calls + excluded.calls, errors = errors + excluded.errors, tokens = tokens + excluded.tokens`,
      args: [dayOf(now()), provider, calls, errors, tokens],
    });
  };

  /** A damaged value, or a damaged entry in it, means "no cap" for that provider. */
  const readLimits = async (): Promise<Record<string, number>> => {
    const raw = await deps.settings.getRaw(LIMITS_KEY);
    if (raw === undefined) return {};
    try {
      const v = JSON.parse(raw) as unknown;
      if (v === null || typeof v !== 'object' || Array.isArray(v)) return {};
      const out: Record<string, number> = {};
      for (const id of CLOUD_PROVIDER_IDS) {
        const n = Object.hasOwn(v, id) ? (v as Record<string, unknown>)[id] : undefined;
        if (typeof n === 'number' && Number.isInteger(n) && n >= USAGE_MIN_LIMIT && n <= USAGE_MAX_LIMIT) out[id] = n;
      }
      return out;
    } catch {
      return {};
    }
  };

  const today = async (): Promise<UsageRow[]> => {
    const res = await db.execute({ sql: 'SELECT provider, calls, errors, tokens FROM usage WHERE day = ? ORDER BY provider', args: [dayOf(now())] });
    return res.rows.map((r) => ({ provider: String(r['provider']), calls: Number(r['calls']), errors: Number(r['errors']), tokens: Number(r['tokens']) }));
  };

  const panel = async (): Promise<UsagePanel> => ({ day: dayOf(now()), today: await today(), limits: await readLimits() });

  return {
    async recordCall(call: ModelCallEvent): Promise<void> {
      await bump(call.provider, 1, isFailedCall(call) ? 1 : 0, 0);
    },

    async addTokens(provider: string, tokens: number): Promise<void> {
      if (!Number.isSafeInteger(tokens) || tokens <= 0) return;
      await bump(provider, 0, 0, tokens);
    },

    panel,

    async setLimit(provider: string, tokens: number | null): Promise<UsagePanel> {
      if (!CLOUD_PROVIDER_IDS.includes(provider)) throw new UserFacingError('Неизвестный провайдер');
      if (tokens !== null && (typeof tokens !== 'number' || !Number.isInteger(tokens))) throw new UserFacingError('Лимит должен быть целым числом токенов');
      if (tokens !== null && tokens < USAGE_MIN_LIMIT) throw new UserFacingError(`Лимит не меньше ${USAGE_MIN_LIMIT} токенов`);
      if (tokens !== null && tokens > USAGE_MAX_LIMIT) throw new UserFacingError(`Лимит не больше ${USAGE_MAX_LIMIT} токенов`);
      const limits = await readLimits();
      if (tokens === null) delete limits[provider];
      else limits[provider] = tokens;
      await deps.settings.setRaw(LIMITS_KEY, JSON.stringify(limits));
      deps.actionLog.append({ tool: `setting:usage_limit_${provider}`, args: { tokens }, decision: 'auto', result: 'changed' });
      return panel();
    },

    /** The providers whose tokens today have reached their cap. */
    async exhausted(): Promise<string[]> {
      const limits = await readLimits();
      if (Object.keys(limits).length === 0) return [];
      const rows = await today();
      return Object.entries(limits)
        .filter(([id, cap]) => (rows.find((r) => r.provider === id)?.tokens ?? 0) >= cap)
        .map(([id]) => id);
    },

    async close(): Promise<void> {
      db.close();
    },
  };
}

export type UsageService = Awaited<ReturnType<typeof createUsageService>>;
