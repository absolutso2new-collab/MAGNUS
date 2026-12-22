import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPermissionService, PermissionLockedError } from '../src/app/main/permission-service.js';

let order: string[];
let stored: Map<string, string>;
let journal: any[];

function setup(env: Record<string, string | undefined> = {}) {
  const sent: any[] = [];
  const changes: any[] = [];
  const svc = createPermissionService({
    store: {
      getRaw: async (k) => stored.get(k),
      setRaw: async (k, v) => void (order.push(`store:${k}=${v}`), stored.set(k, v)),
    },
    env,
    actionLog: { append: (e) => void (order.push(`journal:${e.tool}`), journal.push(e)) },
    agent: { setPermissions: (p) => void (order.push('agent'), sent.push(p)) },
    revokeWrite: async () => {
      order.push('revoke');
      return 2;
    },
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

describe('state', () => {
  it('first start: Read on, Write off, Cloud on, nothing locked', async () => {
    const { svc } = setup();
    await svc.load();
    expect(svc.state()).toEqual({ read: { value: true, locked: false }, write: { value: false, locked: false }, cloud: { value: true, locked: false } });
    expect(svc.agentFlags()).toEqual({ readFiles: true, writeFiles: false, cloud: true });
  });

  it('what the owner saved survives a restart (Read, Cloud); Write is always off after a start', async () => {
    const a = setup();
    await a.svc.load();
    await a.svc.set('read', false, 'user');
    await a.svc.set('cloud', false, 'user');
    await a.svc.set('write', true, 'user');
    const b = setup();
    await b.svc.load();
    expect(b.svc.state().read.value).toBe(false);
    expect(b.svc.state().cloud.value).toBe(false);
    expect(b.svc.state().write.value).toBe(false);
  });

  it('the environment ceiling wins over the saved value and the UI shows a lock and the reason', async () => {
    stored.set('perm_write', 'true');
    const { svc } = setup({ MAGNUS_ALLOW_WRITE: 'off' });
    await svc.load();
    expect(svc.state().write).toMatchObject({ value: false, locked: true });
    expect(svc.state().write.reason).toContain('MAGNUS_ALLOW_WRITE');
    expect(svc.agentFlags().writeFiles).toBe(false);
  });

  it('a damaged saved value is OFF', async () => {
    stored.set('perm_read', '???');
    const { svc } = setup();
    await svc.load();
    expect(svc.state().read.value).toBe(false);
  });

  it('if the store cannot be read, everything is OFF', async () => {
    const svc = createPermissionService({
      store: {
        getRaw: async () => {
          throw new Error('db closed');
        },
        setRaw: async () => undefined,
      },
      env: {},
      actionLog: { append: () => undefined },
      agent: { setPermissions: () => undefined },
      revokeWrite: async () => 0,
      onChange: () => undefined,
      log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });
    await svc.load();
    expect(svc.agentFlags()).toEqual({ readFiles: false, writeFiles: false, cloud: false });
  });
});

describe('switching', () => {
  it('cannot be turned on above the environment ceiling: refused, nothing saved, nothing sent, the attempt is journaled', async () => {
    const { svc, sent } = setup({ MAGNUS_CLOUD: 'off' });
    await svc.load();
    await expect(svc.set('cloud', true, 'user')).rejects.toBeInstanceOf(PermissionLockedError);
    expect(stored.has('perm_cloud')).toBe(false);
    expect(sent).toHaveLength(0);
    expect(svc.state().cloud.value).toBe(false);
    expect(journal.at(-1)).toMatchObject({ tool: 'setting:permission:cloud', decision: 'denied' });
  });

  it('turning something OFF under a locked ceiling is harmless and allowed', async () => {
    const { svc } = setup({ MAGNUS_ALLOW_READ: 'off' });
    await svc.load();
    await expect(svc.set('read', false, 'user')).resolves.toBeDefined();
  });

  it('every change is saved, sent to the agent (the toolset is rebuilt there), journaled with the source, and pushed to the UI', async () => {
    const { svc, sent, changes } = setup();
    await svc.load();
    await svc.set('write', true, 'user');
    expect(stored.get('perm_write')).toBe('true');
    expect(sent.at(-1)).toEqual({ readFiles: true, writeFiles: true, cloud: true });
    expect(journal.at(-1)).toMatchObject({ tool: 'setting:permission:write', args: { value: true, source: 'user' }, decision: 'auto' });
    expect(changes.at(-1).write.value).toBe(true);
  });

  it('an unchanged value is not journaled and not sent again', async () => {
    const { svc, sent } = setup();
    await svc.load();
    await svc.set('read', true, 'user');
    expect(journal).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });

  it('only real booleans and known keys are accepted', async () => {
    const { svc } = setup();
    await svc.load();
    await expect(svc.set('write', 'true' as never, 'user')).rejects.toThrow();
    await expect(svc.set('root' as never, true, 'user')).rejects.toThrow();
    expect(svc.state().write.value).toBe(false);
  });

  it('turning Write OFF: the agent learns FIRST, then the waiting write requests are revoked', async () => {
    const { svc } = setup();
    await svc.load();
    await svc.set('write', true, 'user');
    order = [];
    await svc.set('write', false, 'user');
    expect(order.indexOf('agent')).toBeGreaterThanOrEqual(0);
    expect(order.indexOf('revoke')).toBeGreaterThan(order.indexOf('agent'));
  });

  it('turning Read or Cloud off does not revoke approval requests; turning Write ON does not either', async () => {
    const { svc } = setup();
    await svc.load();
    await svc.set('read', false, 'user');
    await svc.set('cloud', false, 'user');
    await svc.set('write', true, 'user');
    expect(order).not.toContain('revoke');
  });

  it('forceOff (used by the kill switch) turns it off even if the user could not, and is journaled with its source', async () => {
    const { svc, sent } = setup();
    await svc.load();
    await svc.set('write', true, 'user');
    await svc.forceOff('write', 'kill');
    expect(svc.state().write.value).toBe(false);
    expect(sent.at(-1).writeFiles).toBe(false);
    expect(journal.at(-1)).toMatchObject({ args: { value: false, source: 'kill' } });
    expect(order).toContain('revoke');
  });
});
