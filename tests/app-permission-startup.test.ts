import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPermissionService } from '../src/app/main/permission-service.js';

// After a start Write is always OFF, whatever the database says. Only the owner turns it on, in the window.

let stored: Map<string, string>;
let failSave: boolean;
let sent: any[];
let journal: any[];

const make = () =>
  createPermissionService({
    store: {
      getRaw: async (k) => stored.get(k),
      setRaw: async (k, v) => {
        if (failSave) throw new Error('SQLITE_BUSY');
        stored.set(k, v);
      },
    },
    env: {},
    actionLog: { append: (e) => void journal.push(e) },
    agent: { setPermissions: (p) => void sent.push(p) },
    revokeWrite: async () => 0,
    onChange: vi.fn(),
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  });

beforeEach(() => {
  stored = new Map();
  failSave = false;
  sent = [];
  journal = [];
});

describe('Write after a start', () => {
  it('a saved "true" is ignored: Write is off in the app and for the agent', async () => {
    stored.set('perm_write', 'true');
    const svc = make();
    await svc.load();
    expect(svc.state().write).toMatchObject({ value: false, locked: false });
    expect(svc.agentFlags().writeFiles).toBe(false);
  });

  it('the saved value is put back to "false" and the journal says why', async () => {
    stored.set('perm_write', 'true');
    await make().load();
    expect(stored.get('perm_write')).toBe('false');
    expect(journal).toContainEqual(expect.objectContaining({ tool: 'setting:permission:write', args: { value: false, source: 'start' } }));
  });

  it('a database that cannot be written does not turn Write on', async () => {
    stored.set('perm_write', 'true');
    failSave = true;
    const svc = make();
    await svc.load();
    expect(svc.agentFlags().writeFiles).toBe(false);
  });

  it('a damaged or missing value is off as before', async () => {
    stored.set('perm_write', '???');
    const svc = make();
    await svc.load();
    expect(svc.agentFlags().writeFiles).toBe(false);
    expect(journal).toEqual([]); // nothing to report: it was not "true"
  });

  it('Read and Cloud keep what the owner saved', async () => {
    stored.set('perm_read', 'false');
    stored.set('perm_cloud', 'false');
    stored.set('perm_write', 'true');
    const svc = make();
    await svc.load();
    expect(svc.state().read.value).toBe(false);
    expect(svc.state().cloud.value).toBe(false);
  });

  it('the owner can turn Write on in the window after the start, and then it is on', async () => {
    stored.set('perm_write', 'true');
    const svc = make();
    await svc.load();
    await svc.set('write', true, 'user');
    expect(svc.agentFlags().writeFiles).toBe(true);
    expect(stored.get('perm_write')).toBe('true');
  });

  it('this holds on every start: Write turned on and then a restart is off again', async () => {
    const a = make();
    await a.load();
    await a.set('write', true, 'user');
    const b = make();
    await b.load();
    expect(b.agentFlags().writeFiles).toBe(false);
  });
});
