import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPermissionService, PermissionLockedError } from '../src/app/main/permission-service.js';

let order: string[];
let stored: Map<string, string>;
let journal: any[];
const REASON = 'Горячая клавиша аварийной остановки не зарегистрирована';

function setup(env: Record<string, string | undefined> = {}) {
  const sent: any[] = [];
  const changes: any[] = [];
  const svc = createPermissionService({
    store: { getRaw: async (k) => stored.get(k), setRaw: async (k, v) => void stored.set(k, v) },
    env,
    actionLog: { append: (e) => void journal.push(e) },
    agent: { setPermissions: (p) => void (order.push('agent'), sent.push(p)) },
    revokeWrite: async () => (order.push('revoke'), 1),
    onChange: (s) => void changes.push(s),
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  });
  return { svc, sent, changes };
}
beforeEach(() => {
  order = [];
  stored = new Map();
  journal = [];
});

describe('a lock put on Write from outside (the kill switch hotkey is not registered)', () => {
  it('the saved "on" value is not shown or used while locked: value false, locked, with the reason', async () => {
    stored.set('perm_write', 'true');
    const { svc } = setup();
    await svc.load();
    await svc.setLock('write', REASON);
    expect(svc.state().write).toEqual({ value: false, locked: true, reason: REASON });
    expect(svc.agentFlags().writeFiles).toBe(false);
  });

  it('turning Write on is refused while locked, with the reason, and nothing is saved', async () => {
    const { svc } = setup();
    await svc.load();
    await svc.setLock('write', REASON);
    await expect(svc.set('write', true, 'user')).rejects.toBeInstanceOf(PermissionLockedError);
    await expect(svc.set('write', true, 'user')).rejects.toThrow(REASON);
    expect(stored.has('perm_write')).toBe(false);
  });

  it('putting the lock on while Write was on: the agent is told at once and waiting write requests are revoked (agent first)', async () => {
    stored.set('perm_write', 'true');
    const { svc, sent } = setup();
    await svc.load();
    await svc.set('write', true, 'user'); // after a start Write is off: the owner turns it on
    order = [];
    await svc.setLock('write', REASON);
    expect(sent.at(-1).writeFiles).toBe(false);
    expect(order.indexOf('agent')).toBeLessThan(order.indexOf('revoke'));
  });

  it('lifting the lock gives back exactly what the owner had chosen (the saved choice was not erased)', async () => {
    stored.set('perm_write', 'true');
    const { svc, sent } = setup();
    await svc.load();
    await svc.set('write', true, 'user'); // after a start Write is off: the owner turns it on
    await svc.setLock('write', REASON);
    await svc.setLock('write', undefined);
    expect(svc.state().write).toEqual({ value: true, locked: false });
    expect(sent.at(-1).writeFiles).toBe(true);
  });

  it('a lock does not erase an "off" choice either: lifting it keeps Write off', async () => {
    const { svc } = setup();
    await svc.load();
    await svc.setLock('write', REASON);
    await svc.setLock('write', undefined);
    expect(svc.state().write.value).toBe(false);
  });

  it('after a kill (forceOff saved "false") lifting the lock does NOT bring Write back', async () => {
    stored.set('perm_write', 'true');
    const { svc } = setup();
    await svc.load();
    await svc.forceOff('write', 'kill');
    await svc.setLock('write', REASON);
    await svc.setLock('write', undefined);
    expect(svc.state().write.value).toBe(false);
    expect(stored.get('perm_write')).toBe('false');
  });

  it('turning Write OFF while locked is harmless and allowed', async () => {
    const { svc } = setup();
    await svc.load();
    await svc.setLock('write', REASON);
    await expect(svc.set('write', false, 'user')).resolves.toBeDefined();
  });

  it('the environment ceiling and the lock together: the environment reason is the one shown', async () => {
    const { svc } = setup({ MAGNUS_ALLOW_WRITE: 'off' });
    await svc.load();
    await svc.setLock('write', REASON);
    expect(svc.state().write.reason).toContain('MAGNUS_ALLOW_WRITE');
  });

  it('the screen is updated when a lock is put on or lifted; an unchanged lock does not spam', async () => {
    const { svc, changes } = setup();
    await svc.load();
    const n = changes.length;
    await svc.setLock('write', REASON);
    expect(changes.length).toBe(n + 1);
    await svc.setLock('write', REASON);
    expect(changes.length).toBe(n + 1);
    await svc.setLock('write', undefined);
    expect(changes.length).toBe(n + 2);
  });

  it('the approval service sees a locked write as not allowed', async () => {
    stored.set('perm_write', 'true');
    const { svc } = setup();
    await svc.load();
    await svc.set('write', true, 'user'); // after a start Write is off: the owner turns it on
    expect(svc.toolAllowed('write_file')).toBe(true);
    await svc.setLock('write', REASON);
    expect(svc.toolAllowed('write_file')).toBe(false);
  });
});
