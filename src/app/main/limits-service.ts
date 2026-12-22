import { isOff } from '../../config/env-flags.js';
import type { ActionLog } from '../../security/action-log.js';
import { effectiveCloudRows, LOCAL_ID, resolveStoredOrder, runOrderOf, validateOrderInput, type StoredOrder } from '../../security/provider-order.js';
import { ceilingFromEnv, LIMIT_KEYS, resolveStoredLimits, validateLimits, type LimitKey, type Limits } from '../../security/limits.js';
import type { ProviderStatus } from '../shared/agent-protocol.js';
import type { LimitsPanel, ProviderRow } from '../shared/chat.js';
import type { Logger } from './agent-client.js';

export type LimitsSource = 'user' | 'system';

/** The owner asked for values that are not allowed. The message is safe to show. */
export class LimitsInvalidError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LimitsInvalidError';
  }
}

export interface LimitsServiceDeps {
  store: { getRaw(key: string): Promise<string | undefined>; setRaw(key: string, value: string): Promise<void> };
  env: Record<string, string | undefined>;
  actionLog: Pick<ActionLog, 'append'>;
  onChange: (panel: LimitsPanel) => void;
  now: () => number;
  log: Logger;
}

const STORE_KEY = 'limits';
const ORDER_KEY = 'provider_order';
const CLOUD_OFF_REASON = 'закрыто окружением (MAGNUS_CLOUD=off)';

/** A provider the owner cannot use or choose, and why (no key, not allowed by MAGNUS_PROVIDER_ORDER). */
export interface UnusableProvider {
  id: string;
  reason: string;
}
export interface ProviderListExtra {
  unusable?: UnusableProvider[];
  /** Per provider: a warning that does not block it (Gemini without a proxy). */
  warnings?: Record<string, string>;
}

/**
 * The limits of a task (lowered by the owner, never above the ceiling), the order of the model providers and the view of
 * the providers with their cooldown. Knows nothing about Electron. Limits and order apply to the next request: the chat
 * service reads `current()` and `runOrder()` when it sends one, and a request already running keeps what it started with.
 */
export function createLimitsService(deps: LimitsServiceDeps) {
  const ceiling = ceilingFromEnv(deps.env);
  const cloudLock: string | undefined = isOff(deps.env['MAGNUS_CLOUD']) ? CLOUD_OFF_REASON : undefined;
  let current: Limits = { ...ceiling };
  let providers: Array<{ id: string; kind: 'cloud' | 'local'; model: string }> = [];
  let unusable: UnusableProvider[] = [];
  let warnings: Record<string, string> = {};
  let rawOrder: string | undefined;
  let warnedDamagedOrder = false;
  let reported: { at: number; byId: Map<string, ProviderStatus> } = { at: 0, byId: new Map() };

  /** Cloud providers the owner may put in the order: have a key, are allowed by the environment, and the cloud is not shut by it. */
  const usable = (): string[] => (cloudLock ? [] : providers.filter((p) => p.kind === 'cloud').map((p) => p.id));
  const storedOrder = (): StoredOrder | undefined => resolveStoredOrder(rawOrder, usable()).stored;
  const checkStoredOrder = (): void => {
    if (rawOrder === undefined || warnedDamagedOrder || providers.length === 0) return;
    if (resolveStoredOrder(rawOrder, usable()).damaged) {
      warnedDamagedOrder = true;
      deps.log.warn('limits: the saved provider order was damaged, the default order is used');
    }
  };
  const describeOrder = (stored: StoredOrder | undefined): StoredOrder => {
    const rows = effectiveCloudRows(stored, usable());
    return { order: [...rows.map((r) => r.id), LOCAL_ID], disabled: rows.filter((r) => !r.enabled).map((r) => r.id).sort() };
  };

  const cooldownOf = (p: { id: string }): Pick<ProviderRow, 'available' | 'cooldownKind' | 'retryInMs'> => {
    const s = reported.byId.get(p.id);
    const left = s && !s.available && s.retryInMs !== undefined ? s.retryInMs - (deps.now() - reported.at) : undefined;
    if (!s || s.available || left === undefined || left <= 0) return { available: true };
    return { available: false, ...(s.kind ? { cooldownKind: s.kind } : {}), retryInMs: left };
  };

  const panel = (): LimitsPanel => {
    const byId = new Map(providers.map((p) => [p.id, p]));
    const rows: ProviderRow[] = [];
    // usable cloud providers first, in the owner's order
    for (const r of effectiveCloudRows(storedOrder(), usable())) {
      const p = byId.get(r.id)!;
      rows.push({ ...p, ...cooldownOf(p), enabled: r.enabled, ...(warnings[p.id] ? { warning: warnings[p.id]! } : {}) });
    }
    // then the cloud providers that cannot be used (grey, with the reason)
    for (const p of providers.filter((x) => x.kind === 'cloud' && cloudLock)) rows.push({ ...p, available: true, blocked: CLOUD_OFF_REASON });
    for (const u of unusable) rows.push({ id: u.id, kind: 'cloud', model: '', available: true, blocked: u.reason });
    // Ollama is always last
    for (const p of providers.filter((x) => x.kind === 'local')) rows.push({ ...p, ...cooldownOf(p), enabled: true });
    return { ceiling: { ...ceiling }, current: { ...current }, providers: rows };
  };
  const notify = () => {
    try {
      deps.onChange(panel());
    } catch (e) {
      deps.log.warn('limits: the window could not be updated', { error: e instanceof Error ? e.message : String(e) });
    }
  };

  return {
    async load(): Promise<void> {
      try {
        const r = resolveStoredLimits(await deps.store.getRaw(STORE_KEY), ceiling);
        current = r.limits;
        if (r.damaged) deps.log.warn('limits: the saved limits were damaged or incomplete, the ceiling is used for the broken fields');
      } catch (e) {
        current = { ...ceiling };
        deps.log.error('limits: the saved limits could not be read, the ceiling is used', { error: e instanceof Error ? e.message : String(e) });
      }
      try {
        rawOrder = await deps.store.getRaw(ORDER_KEY);
      } catch (e) {
        rawOrder = undefined;
        deps.log.error('limits: the saved provider order could not be read, the default order is used', { error: e instanceof Error ? e.message : String(e) });
      }
      checkStoredOrder();
      notify();
    },

    current: (): Limits => ({ ...current }),
    panel,

    /** The enabled cloud providers in the owner's order, for the next request. undefined = nothing saved (the environment order stays). */
    runOrder(): string[] | undefined {
      if (cloudLock) return [];
      return runOrderOf(storedOrder(), usable());
    },

    async setProviderOrder(candidate: unknown, source: LimitsSource): Promise<LimitsPanel> {
      const refuse = (message: string): never => {
        deps.actionLog.append({ tool: 'setting:provider_order', args: { source }, decision: 'denied', result: message });
        throw new LimitsInvalidError(message);
      };
      if (cloudLock) refuse(`Облако ${CLOUD_OFF_REASON}: порядок облачных моделей менять нельзя`);
      const checked = validateOrderInput(candidate, usable());
      if (!checked.ok) return refuse(checked.error);
      const after: StoredOrder = { order: checked.value.order, disabled: [...checked.value.disabled].sort() };
      const before = describeOrder(storedOrder());
      // only a repeat of what is already saved is a no-op: the first explicit save is remembered even if it equals the default
      if (storedOrder() !== undefined && JSON.stringify(before) === JSON.stringify(after)) return panel();
      const text = JSON.stringify(after);
      await deps.store.setRaw(ORDER_KEY, text);
      rawOrder = text;
      warnedDamagedOrder = false;
      deps.actionLog.append({ tool: 'setting:provider_order', args: { source, before, after }, decision: 'auto', result: 'changed' });
      notify();
      return panel();
    },

    async set(candidate: unknown, source: LimitsSource): Promise<LimitsPanel> {
      const checked = validateLimits(candidate, ceiling);
      if (!checked.ok) {
        deps.actionLog.append({ tool: 'setting:limits', args: { source }, decision: 'denied', result: checked.error });
        throw new LimitsInvalidError(checked.error);
      }
      const changed = LIMIT_KEYS.filter((k: LimitKey) => checked.limits[k] !== current[k]);
      if (changed.length === 0) return panel();
      const before = Object.fromEntries(changed.map((k) => [k, current[k]]));
      const after = Object.fromEntries(changed.map((k) => [k, checked.limits[k]]));
      await deps.store.setRaw(STORE_KEY, JSON.stringify(checked.limits));
      current = checked.limits;
      deps.actionLog.append({ tool: 'setting:limits', args: { source, before, after }, decision: 'auto', result: 'changed' });
      notify();
      return panel();
    },

    /** The providers the config can use (set by main from the config), and the ones it cannot with the reason. */
    setProviderList(list: Array<{ id: string; kind: 'cloud' | 'local'; model: string }>, extra: ProviderListExtra = {}): void {
      providers = list;
      unusable = extra.unusable ?? [];
      warnings = extra.warnings ?? {};
      checkStoredOrder();
      notify();
    },
    /** The report of the agent: the only way the cooldown state gets here. */
    reportProviders(list: ProviderStatus[]): void {
      reported = { at: deps.now(), byId: new Map(list.filter((s) => providers.some((p) => p.id === s.id)).map((s) => [s.id, s])) };
      notify();
    },
  };
}

export type LimitsService = ReturnType<typeof createLimitsService>;
