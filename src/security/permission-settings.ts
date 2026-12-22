/**
 * The three switches the owner sees: Read, Write, Cloud.
 * The environment variables (MAGNUS_ALLOW_READ / MAGNUS_ALLOW_WRITE / MAGNUS_CLOUD) are a hard ceiling:
 * what they turn off cannot be turned on in the app, and the app shows that (a lock and the reason).
 */
import { isOff } from '../config/env-flags.js';

export const PERMISSION_KEYS = ['read', 'write', 'cloud'] as const;
export type PermissionKey = (typeof PERMISSION_KEYS)[number];

/** Safe defaults: Write stays off until the owner turns it on. */
export const PERMISSION_DEFAULTS: Readonly<Record<PermissionKey, boolean>> = { read: true, write: false, cloud: true };

const CEILING_VAR: Readonly<Record<PermissionKey, string>> = { read: 'MAGNUS_ALLOW_READ', write: 'MAGNUS_ALLOW_WRITE', cloud: 'MAGNUS_CLOUD' };

export interface PermissionView {
  value: boolean;
  locked: boolean;
  /** Why it is locked (shown next to the lock). */
  reason?: string;
}
export type PermissionsState = Record<PermissionKey, PermissionView>;

export function envCeiling(env: Record<string, string | undefined>): Record<PermissionKey, boolean> {
  return { read: !isOff(env[CEILING_VAR.read]), write: !isOff(env[CEILING_VAR.write]), cloud: !isOff(env[CEILING_VAR.cloud]) };
}

/**
 * The effective value of one switch.
 * Nothing stored: the default. A stored value that is not exactly "true" or "false" counts as OFF (the safe side).
 */
export function resolvePermission(key: PermissionKey, stored: string | undefined, ceilingOn: boolean): PermissionView {
  if (!ceilingOn) return { value: false, locked: true, reason: `Запрещено переменной окружения ${CEILING_VAR[key]}` };
  const value = stored === undefined ? PERMISSION_DEFAULTS[key] : stored === 'true';
  return { value, locked: false };
}
