import { describe, expect, it } from 'vitest';
import { envCeiling, PERMISSION_DEFAULTS, PERMISSION_KEYS, resolvePermission } from '../src/security/permission-settings.js';

describe('defaults', () => {
  it('Read on, Write OFF until the owner turns it on, Cloud on', () => {
    expect(PERMISSION_DEFAULTS).toEqual({ read: true, write: false, cloud: true });
    expect(PERMISSION_KEYS).toEqual(['read', 'write', 'cloud']);
  });
});

describe('the environment is a hard ceiling', () => {
  it('nothing set in the environment: all three are allowed up to the owner', () => {
    expect(envCeiling({})).toEqual({ read: true, write: true, cloud: true });
  });
  it.each(['off', '0', 'false', 'no', 'OFF'])('%s turns the ceiling off', (v) => {
    expect(envCeiling({ MAGNUS_ALLOW_READ: v })).toMatchObject({ read: false });
    expect(envCeiling({ MAGNUS_ALLOW_WRITE: v })).toMatchObject({ write: false });
    expect(envCeiling({ MAGNUS_CLOUD: v })).toMatchObject({ cloud: false });
  });
  it('other values do not turn it off', () => {
    expect(envCeiling({ MAGNUS_ALLOW_WRITE: 'on', MAGNUS_ALLOW_READ: '1', MAGNUS_CLOUD: 'yes' })).toEqual({ read: true, write: true, cloud: true });
  });
});

describe('resolvePermission', () => {
  it('nothing stored: the default', () => {
    expect(resolvePermission('read', undefined, true)).toEqual({ value: true, locked: false });
    expect(resolvePermission('write', undefined, true)).toEqual({ value: false, locked: false });
    expect(resolvePermission('cloud', undefined, true)).toEqual({ value: true, locked: false });
  });
  it('stored "true" / "false" are honoured below the ceiling', () => {
    expect(resolvePermission('write', 'true', true).value).toBe(true);
    expect(resolvePermission('read', 'false', true).value).toBe(false);
    expect(resolvePermission('cloud', 'false', true).value).toBe(false);
  });
  it('a damaged stored value means OFF (the safe side), even for permissions that are on by default', () => {
    for (const bad of ['maybe', '', 'True', '1', 'null']) {
      expect(resolvePermission('read', bad, true).value, bad).toBe(false);
      expect(resolvePermission('cloud', bad, true).value, bad).toBe(false);
      expect(resolvePermission('write', bad, true).value, bad).toBe(false);
    }
  });
  it('below the ceiling the permission is NOT locked', () => {
    expect(resolvePermission('write', 'true', true).locked).toBe(false);
  });
  it('ceiling off: value is false, locked, with a visible reason naming the variable, whatever is stored', () => {
    for (const key of PERMISSION_KEYS) {
      const r = resolvePermission(key, 'true', false);
      expect(r.value).toBe(false);
      expect(r.locked).toBe(true);
      expect(r.reason).toMatch(/MAGNUS_/);
    }
    expect(resolvePermission('write', 'true', false).reason).toContain('MAGNUS_ALLOW_WRITE');
    expect(resolvePermission('read', undefined, false).reason).toContain('MAGNUS_ALLOW_READ');
    expect(resolvePermission('cloud', undefined, false).reason).toContain('MAGNUS_CLOUD');
  });
});
