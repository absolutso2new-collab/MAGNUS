import type { ActionLog } from '../../security/action-log.js';
import { envCeiling, PERMISSION_KEYS, resolvePermission, type PermissionKey, type PermissionsState } from '../../security/permission-settings.js';
import type { AgentPermissions } from '../shared/agent-protocol.js';
import type { Logger } from './agent-client.js';

/** Who changed a switch (goes to the actions journal). */
export type PermissionSource = 'user' | 'kill' | 'system' | 'start';

/** The owner tried to turn on something the environment (or a lock) forbids. The message is safe to show. */
export class PermissionLockedError extends Error {
  readonly key: PermissionKey;
  constructor(key: PermissionKey, reason: string) {
    super(reason);
    this.name = 'PermissionLockedError';
    this.key = key;
  }
}

export interface PermissionServiceDeps {
  store: { getRaw(key: string): Promise<string | undefined>; setRaw(key: string, value: string): Promise<void> };
  env: Record<string, string | undefined>;
  actionLog: Pick<ActionLog, 'append'>;
  agent: { setPermissions(permissions: AgentPermissions): void };
  /** Closes every waiting write request as "permission revoked". Called after the agent knows the flag is off. */
  revokeWrite: () => Promise<number>;
  onChange: (state: PermissionsState) => void;
  log: Logger;
}

const STORE_KEY: Readonly<Record<PermissionKey, string>> = { read: 'perm_read', write: 'perm_write', cloud: 'perm_cloud' };

/**
 * Read / Write / Cloud: saved values, the environment ceiling, locks put on from outside (the kill switch),
 * the journal and the message to the agent. Knows nothing about Electron.
 *
 * `base` is what the owner chose (and the environment allows). A lock hides it without erasing it: when the lock
 * is lifted the owner's choice is back, unless a kill saved "off" in the meantime.
 */
export function createPermissionService(deps: PermissionServiceDeps) {
  const ceiling = envCeiling(deps.env);
  let base: PermissionsState = {
    read: resolvePermission('read', 'false', ceiling.read),
    write: resolvePermission('write', 'false', ceiling.write),
    cloud: resolvePermission('cloud', 'false', ceiling.cloud),
  };
  const locks: Partial<Record<PermissionKey, string>> = {};
  /** Switched off in memory but "off" is not saved yet (the store failed). Such a permission stays locked. */
  const unsaved = new Set<PermissionKey>();
  const UNSAVED_REASON = 'Выключение не удалось сохранить, включить нельзя, пока оно не сохранено';
  const MAX_SAVE_TRIES = 3;

  /** What the app really uses and shows. The environment reason wins over a lock reason. */
  const effective = (): PermissionsState => {
    const out = { ...base };
    for (const key of PERMISSION_KEYS) {
      const reason = locks[key] ?? (unsaved.has(key) ? UNSAVED_REASON : undefined);
      if (reason !== undefined && !base[key].locked) out[key] = { value: false, locked: true, reason };
    }
    return out;
  };
  const flagsOf = (s: PermissionsState): AgentPermissions => ({ readFiles: s.read.value, writeFiles: s.write.value, cloud: s.cloud.value });
  const flags = (): AgentPermissions => flagsOf(effective());
  const notifyUi = () => {
    try {
      deps.onChange(effective());
    } catch (e) {
      deps.log.warn('permissions: the window could not be updated', { error: e instanceof Error ? e.message : String(e) });
    }
  };
  /** The journal never blocks a safety step: a failed write is only logged (audit N2). */
  const journal = (entry: Parameters<PermissionServiceDeps['actionLog']['append']>[0]) => {
    try {
      deps.actionLog.append(entry);
    } catch (e) {
      deps.log.error('permissions: the journal could not be written', { error: e instanceof Error ? e.message : String(e) });
    }
  };
  const sameFlags = (a: AgentPermissions, b: AgentPermissions) => a.readFiles === b.readFiles && a.writeFiles === b.writeFiles && a.cloud === b.cloud;

  /** Tells the agent first (from then on the tool itself refuses), then closes the waiting write requests. */
  async function pushToAgent(before: AgentPermissions): Promise<void> {
    const after = flags();
    if (sameFlags(before, after)) return;
    deps.agent.setPermissions(after);
    if (before.writeFiles && !after.writeFiles) {
      try {
        await deps.revokeWrite();
      } catch (e) {
        deps.log.error('permissions: waiting write requests could not be closed', { error: e instanceof Error ? e.message : String(e) });
      }
    }
  }

  async function save(key: PermissionKey, value: boolean): Promise<void> {
    let last: unknown;
    for (let i = 0; i < MAX_SAVE_TRIES; i++) {
      try {
        await deps.store.setRaw(STORE_KEY[key], value ? 'true' : 'false');
        return;
      } catch (e) {
        last = e;
      }
    }
    throw last;
  }

  /** Tries to save the "off" values that failed before. Returns true when nothing is left unsaved. */
  async function flushPending(): Promise<boolean> {
    for (const key of [...unsaved]) {
      try {
        await save(key, base[key].value);
        unsaved.delete(key);
      } catch (e) {
        deps.log.error('permissions: the "off" value still cannot be saved', { key, error: e instanceof Error ? e.message : String(e) });
      }
    }
    return unsaved.size === 0;
  }

  async function apply(key: PermissionKey, value: boolean, source: PermissionSource): Promise<void> {
    if (base[key].value === value) return;
    const before = flags();
    if (value) {
      // Turning on: the saved value comes first, a failed save leaves everything off.
      await save(key, true);
      base = { ...base, [key]: resolvePermission(key, 'true', ceiling[key]) };
      journal({ tool: `setting:permission:${key}`, args: { value, source }, decision: 'auto', result: 'changed' });
      await pushToAgent(before);
      notifyUi();
      return;
    }
    // Turning off: the app and the agent learn it first; a failed save must not leave "on" anywhere.
    base = { ...base, [key]: resolvePermission(key, 'false', ceiling[key]) };
    unsaved.add(key);
    journal({ tool: `setting:permission:${key}`, args: { value, source }, decision: 'auto', result: 'changed' });
    await pushToAgent(before);
    notifyUi();
    try {
      await save(key, false);
      unsaved.delete(key);
      notifyUi();
    } catch (e) {
      deps.log.error('permissions: "off" is in force but could not be saved', { key, error: e instanceof Error ? e.message : String(e) });
      throw e;
    }
  }

  return {
    /**
     * Reads the saved values. Any trouble reading means everything is OFF.
     * Write is the exception to "what the owner saved": after a start it is ALWAYS off, whatever the database says;
     * only the owner turns it on, in the window.
     */
    async load(): Promise<void> {
      try {
        const next = {} as PermissionsState;
        let writeWasSavedOn = false;
        for (const key of PERMISSION_KEYS) {
          const raw = await deps.store.getRaw(STORE_KEY[key]);
          if (key === 'write') {
            writeWasSavedOn = raw === 'true';
            next[key] = resolvePermission(key, 'false', ceiling[key]);
          } else {
            next[key] = resolvePermission(key, raw, ceiling[key]);
          }
        }
        base = next;
        if (writeWasSavedOn) {
          // best effort: if this fails the next start turns it off again anyway
          try {
            await deps.store.setRaw(STORE_KEY.write, 'false');
          } catch (e) {
            deps.log.warn('permissions: the saved "Write on" could not be reset', { error: e instanceof Error ? e.message : String(e) });
          }
          journal({ tool: 'setting:permission:write', args: { value: false, source: 'start' }, decision: 'auto', result: 'off after start' });
        }
      } catch (e) {
        deps.log.error('permissions: the saved values could not be read, everything is OFF', { error: e instanceof Error ? e.message : String(e) });
      }
      notifyUi();
    },

    state: (): PermissionsState => effective(),
    agentFlags: flags,
    /** For the approval service: is a request for this tool still allowed? */
    toolAllowed: (tool: string): boolean => (tool === 'write_file' ? effective().write.value : tool === 'read_file' ? effective().read.value : false),

    async set(key: PermissionKey, value: boolean, source: PermissionSource): Promise<PermissionsState> {
      if (!(PERMISSION_KEYS as readonly string[]).includes(key)) throw new Error('Unknown permission');
      if (typeof value !== 'boolean') throw new Error('A permission must be a boolean');
      const now = effective()[key];
      if (value && now.locked && !(unsaved.has(key) && now.reason === UNSAVED_REASON)) {
        const reason = now.reason ?? 'Запрещено окружением';
        journal({ tool: `setting:permission:${key}`, args: { value, source }, decision: 'denied', result: 'locked' });
        throw new PermissionLockedError(key, reason);
      }
      if (value && unsaved.has(key) && !(await flushPending())) {
        journal({ tool: `setting:permission:${key}`, args: { value, source }, decision: 'denied', result: 'locked' });
        throw new PermissionLockedError(key, UNSAVED_REASON);
      }
      await apply(key, value, source);
      return effective();
    },

    /** Saves "off" values that could not be saved before. */
    flushPending,

    /** The kill switch turns things off whatever the owner could do. Same path as a normal switch-off, with its own source. */
    async forceOff(key: PermissionKey, source: PermissionSource): Promise<void> {
      await apply(key, false, source);
    },

    /**
     * A lock from outside: while it is on the permission is off and cannot be turned on; the saved choice is kept.
     * `undefined` lifts it.
     */
    async setLock(key: PermissionKey, reason: string | undefined): Promise<void> {
      if (locks[key] === reason) return;
      const before = flags();
      if (reason === undefined) delete locks[key];
      else locks[key] = reason;
      await pushToAgent(before);
      notifyUi();
    },
  };
}

export type PermissionService = ReturnType<typeof createPermissionService>;
