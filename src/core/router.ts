import { classifyError, type ErrorKind } from './error-classifier.js';

export interface ProviderEntry {
  id: string;
  kind: 'cloud' | 'local';
}

export interface ProviderStatus {
  id: string;
  available: boolean;
  kind?: ErrorKind;
  retryInMs?: number;
}

/**
 * Decides which providers a request may use right now.
 * Mastra has no cooldown between calls, so we keep it here and build the fallback list per request.
 * The order comes from the config; the router only filters.
 */
export function createProviderRouter<T extends ProviderEntry>(opts: { providers: readonly T[]; cloudEnabled: boolean; now: () => number }) {
  const byId = new Map(opts.providers.map((p) => [p.id, p]));
  let cloudEnabled = opts.cloudEnabled;
  /** The owner's choice of models for the next request: false = the local model does not join the list (never for a private request). */
  let localAllowed = true;
  /** The owner's order of the cloud providers (enabled ones only). undefined = the config order. */
  let order: readonly string[] | undefined;
  const blocked = new Map<string, { until: number; kind: ErrorKind }>();

  const isBlocked = (id: string) => {
    const b = blocked.get(id);
    return b !== undefined && b.until > opts.now();
  };

  return {
    /**
     * Providers usable right now: the cloud ones in the owner's order (or the config order), the local one always,
     * and always last. `private` requests never get a cloud provider, whatever the order.
     */
    available(req: { private?: boolean } = {}): T[] {
      const usable = (p: T) => p.kind === 'local' || (cloudEnabled && req.private !== true && !isBlocked(p.id));
      const chosen =
        order === undefined
          ? opts.providers.filter((p) => p.kind === 'cloud')
          : order.map((id) => byId.get(id)).filter((p): p is T => p !== undefined && p.kind === 'cloud');
      // always last, wherever the config list puts it; a private request always has it, whatever the choice of models says
      const local = opts.providers.filter((p) => p.kind === 'local' && (localAllowed || req.private === true));
      return [...chosen, ...local].filter(usable);
    },

    /** The owner's order for the next requests (ids of cloud providers). undefined = back to the config order. */
    setOrder(ids: readonly string[] | undefined): void {
      order = ids === undefined ? undefined : [...new Set(ids)];
    },

    /** The choice of models of a request: may the local model answer. Set again for every request. */
    setLocalAllowed(value: boolean): void {
      localAllowed = value;
    },

    /** The Cloud switch of the app. Cooldowns are kept; the change applies to the next request. */
    setCloudEnabled(value: boolean): void {
      cloudEnabled = value;
    },
    cloudEnabled: (): boolean => cloudEnabled,

    report(id: string, err: unknown): void {
      const provider = byId.get(id);
      if (provider === undefined) throw new Error(`Unknown provider "${id}"`);
      if (provider.kind === 'local') return; // the local model is the last resort: never taken out of the list
      const d = classifyError(err);
      if (d.cooldownMs !== undefined) blocked.set(id, { until: opts.now() + d.cooldownMs, kind: d.kind });
    },

    reportSuccess(id: string): void {
      blocked.delete(id);
    },

    status(): ProviderStatus[] {
      return opts.providers.map((p) => {
        const b = blocked.get(p.id);
        if (b === undefined || b.until <= opts.now()) return { id: p.id, available: true };
        return { id: p.id, available: false, kind: b.kind, retryInMs: b.until - opts.now() };
      });
    },
  };
}

export type ProviderRouter<T extends ProviderEntry = ProviderEntry> = ReturnType<typeof createProviderRouter<T>>;
