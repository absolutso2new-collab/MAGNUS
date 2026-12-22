import { LEVEL_ONE, taintKey, type RunAccess } from '../../security/access-policy.js';
import type { RunAccessMessage } from '../shared/agent-protocol.js';

/**
 * The access of one run, decided in the agent process from what main sent and from the providers this run will really get.
 * "Local only" is never taken from the message: it is true only when every provider of this run is local.
 * A missing message means level 1.
 */
export function resolveRunAccess(
  msg: RunAccessMessage | undefined,
  run: { private: boolean },
  router: { available(req?: { private?: boolean }): readonly { kind?: string }[] },
): RunAccess {
  const providers = router.available({ private: run.private });
  const localOnly = providers.length > 0 && providers.every((p) => p.kind === 'local');
  const level = msg?.level ?? 1;
  return { level, folders: level === 2 ? [...(msg?.folders ?? [])] : [], localOnly, ...level3Extras(level, msg) };
}

/** Level 3 only: the deadline or "no limit", and the tick for system folders. Nothing of it exists at the other levels. */
function level3Extras(level: number, msg: { until?: number | undefined; unlimited?: boolean | undefined; systemWrite?: boolean | undefined; cloudFiles?: boolean | undefined; automat?: boolean | undefined } | undefined) {
  if (level !== 3 || msg === undefined) return {};
  return { ...(msg.until !== undefined ? { until: msg.until } : msg.unlimited === true ? { unlimited: true } : {}), ...(msg.systemWrite === true ? { systemWrite: true } : {}), ...(msg.cloudFiles === true ? { cloudFiles: true } : {}), ...(msg.automat === true ? { automat: true } : {}) };
}

/** The access of the run that works now. Level 1 whenever no run is working. */
export function createAccessHolder() {
  let current: RunAccess = LEVEL_ONE;
  /** Marked files (see `taintKey`). The list from main replaces it at the start of a run; marks made during a run are added at once. */
  let tainted = new Set<string>();
  const withTaint = (a: RunAccess): RunAccess => {
    const { tainted: _old, ...rest } = a;
    return tainted.size > 0 ? { ...rest, tainted: [...tainted] } : rest;
  };
  return {
    get: (): RunAccess => current,
    begin(msg: RunAccessMessage | undefined, run: { private: boolean }, router: Parameters<typeof resolveRunAccess>[2], markedByMain?: readonly string[]): void {
      if (markedByMain !== undefined) tainted = new Set(markedByMain.map(taintKey));
      current = withTaint(resolveRunAccess(msg, run, router));
    },
    /** A file written in a run that had read personal data: refused to cloud runs from now on. */
    addTainted(realPath: string): void {
      tainted.add(taintKey(realPath));
      current = withTaint(current);
    },
    /** A change while the run works: level and folders are replaced at once, local-only stays as the run started. */
    update(msg: { level: 1 | 2 | 3; folders: readonly string[]; until?: number | undefined; unlimited?: boolean | undefined; systemWrite?: boolean | undefined; cloudFiles?: boolean | undefined; automat?: boolean | undefined }): void {
      const { until: _old, unlimited: _unl, systemWrite: _sw, cloudFiles: _cf, automat: _au, ...rest } = current;
      current = { ...rest, level: msg.level, folders: msg.level === 2 ? [...msg.folders] : [], ...level3Extras(msg.level, msg) };
    },
    end(): void {
      current = LEVEL_ONE;
    },
  };
}
