/**
 * The list of approved calls, kept in the memory of the agent process.
 * An approval is one-time and bound to the call id and to the hash of the exact arguments the owner saw.
 * It is deleted when it is used (or fails to match), when it expires, and when the process ends.
 */
export interface ApprovalGate {
  grant(toolCallId: string, argsHash: string): void;
  /** True only for a live grant of this call with this exact hash. The grant is gone afterwards, success or not. */
  consume(toolCallId: string, argsHash: string): boolean;
  revoke(toolCallId: string): void;
  clear(): void;
  size(): number;
}

const HASH_RE = /^[0-9a-f]{64}$/;

export function createApprovalGate(opts: { now?: () => number; ttlMs?: number } = {}): ApprovalGate {
  const now = opts.now ?? (() => Date.now());
  const ttlMs = opts.ttlMs ?? 60_000;
  const grants = new Map<string, { hash: string; expiresAt: number }>();

  return {
    grant(toolCallId, argsHash) {
      if (typeof toolCallId !== 'string' || toolCallId === '' || !HASH_RE.test(argsHash)) throw new Error('Invalid approval grant');
      grants.set(toolCallId, { hash: argsHash, expiresAt: now() + ttlMs }); // a repeated grant replaces, it never adds a second use
    },
    consume(toolCallId, argsHash) {
      const g = grants.get(toolCallId);
      if (!g) return false;
      grants.delete(toolCallId); // one time: gone whether it matches or not
      return g.hash === argsHash && now() < g.expiresAt;
    },
    revoke(toolCallId) {
      grants.delete(toolCallId);
    },
    clear() {
      grants.clear();
    },
    size: () => grants.size,
  };
}
