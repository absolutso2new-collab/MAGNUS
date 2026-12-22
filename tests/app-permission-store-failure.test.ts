import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPermissionService, PermissionLockedError } from '../src/app/main/permission-service.js';

// Audit H2: switching Write off must take effect even when the database cannot be written (busy, full, closed).
// These tests use the real permission service; only the store fails.

let stored: Map<string, string>;
let failures: number; // how many next setRaw calls fail (Infinity = always)
let sent: any[];
let revoked: number;

function setup() {
  const svc = createPermissionService({
    store: {
      getRaw: async (k) => stored.get(k),
      setRaw: async (k, v) => {
        if (failures > 0) {
          failures -= 1;
          throw new Error('SQLITE_BUSY: database is locked');
        }
        stored.set(k, v);
      },
    },
    env: {},
    actionLog: { append: vi.fn() },
    agent: { setPermissions: (p) => void sent.push(p) },
    revokeWrite: async () => {
      revoked += 1;
      return 1;
    },
    onChange: vi.fn(),
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  });
  return svc;
}

beforeEach(() => {
  stored = new Map();
  failures = 0;
  sent = [];
  revoked = 0;
});

async function withWriteOn() {
  const svc = setup();
  await svc.load();
  await svc.set('write', true, 'user');
  sent.length = 0;
  return svc;
}

describe('switching Write off when the store cannot save', () => {
  it('forceOff: the app and the agent are told "off" even though saving failed, and the error is still reported', async () => {
    const svc = await withWriteOn();
    failures = Infinity;
    await expect(svc.forceOff('write', 'kill')).rejects.toThrow('SQLITE_BUSY');
    expect(svc.state().write.value).toBe(false);
    expect(svc.agentFlags().writeFiles).toBe(false); // what a restarted agent process would get
    expect(sent.at(-1)).toMatchObject({ writeFiles: false });
    expect(revoked).toBe(1);
  });

  it('the owner switching Write off behaves the same', async () => {
    const svc = await withWriteOn();
    failures = Infinity;
    await expect(svc.set('write', false, 'user')).rejects.toThrow();
    expect(svc.agentFlags().writeFiles).toBe(false);
    expect(sent.at(-1)).toMatchObject({ writeFiles: false });
  });

  it('a short trouble is retried and nothing is reported', async () => {
    const svc = await withWriteOn();
    failures = 2;
    await svc.forceOff('write', 'kill');
    expect(stored.get('perm_write')).toBe('false');
    expect(svc.state().write.locked).toBe(false);
  });

  it('while "off" is not saved, Write cannot be turned back on', async () => {
    const svc = await withWriteOn();
    failures = Infinity;
    await svc.forceOff('write', 'kill').catch(() => undefined);
    await expect(svc.set('write', true, 'user')).rejects.toBeInstanceOf(PermissionLockedError);
    expect(svc.agentFlags().writeFiles).toBe(false);
    expect(svc.state().write).toMatchObject({ value: false, locked: true });
  });

  it('once the store works again, "off" is saved first and Write can be turned on again', async () => {
    const svc = await withWriteOn();
    failures = Infinity;
    await svc.forceOff('write', 'kill').catch(() => undefined);
    failures = 0;
    await svc.set('write', true, 'user');
    expect(svc.agentFlags().writeFiles).toBe(true);
    expect(stored.get('perm_write')).toBe('true');
  });

  it('the saved "true" is not what a restart gets after a successful retry later: off is flushed', async () => {
    const svc = await withWriteOn();
    failures = Infinity;
    await svc.forceOff('write', 'kill').catch(() => undefined);
    failures = 0;
    await svc.flushPending();
    expect(stored.get('perm_write')).toBe('false');
    expect(svc.state().write.locked).toBe(false);
  });
});

describe('switching on still needs a saved value', () => {
  it('if the save fails, Write stays off and the agent is not told "on"', async () => {
    const svc = setup();
    await svc.load();
    failures = Infinity;
    await expect(svc.set('write', true, 'user')).rejects.toThrow('SQLITE_BUSY');
    expect(svc.agentFlags().writeFiles).toBe(false);
    expect(sent).toEqual([]);
  });
});
