import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAccessService } from '../src/app/main/access-service.js';
import { createApprovalService } from '../src/app/main/approval-service.js';
import { openApprovalStore, type ApprovalStore } from '../src/app/main/approval-store.js';
import { createPermissionService } from '../src/app/main/permission-service.js';
import type { ApprovalDecisionMessage } from '../src/app/shared/agent-protocol.js';
import type { ApprovalPreview } from '../src/app/shared/approval.js';
import { ENABLE_ARM_MS } from '../src/app/shared/access.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

// Audit 2, N2: turning a right off (or the access level down) must reach the agent and close the waiting requests
// even when the actions journal cannot be written (busy file, full disk). Real services; only the journal throws.

const brokenJournal = {
  append: () => {
    throw new Error('EBUSY: actions.jsonl is locked');
  },
};
const log = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() });

describe('permission service with a journal that throws', () => {
  async function build() {
    const sent: any[] = [];
    let revoked = 0;
    const stored = new Map<string, string>();
    let journalBroken = false;
    const svc = createPermissionService({
      store: { getRaw: async (k) => stored.get(k), setRaw: async (k, v) => void stored.set(k, v) },
      env: {},
      actionLog: { append: (e) => (journalBroken ? brokenJournal.append() : void e) },
      agent: { setPermissions: (p) => void sent.push(p) },
      revokeWrite: async () => ++revoked,
      onChange: vi.fn(),
      log: log(),
    });
    await svc.load();
    await svc.set('write', true, 'user');
    sent.length = 0;
    journalBroken = true;
    return { svc, sent, revoked: () => revoked };
  }

  it('switching Write off tells the agent and closes the waiting requests', async () => {
    const { svc, sent, revoked } = await build();
    await svc.set('write', false, 'user');
    expect(svc.state().write.value).toBe(false);
    expect(sent.at(-1)).toMatchObject({ writeFiles: false });
    expect(revoked()).toBe(1);
  });

  it('the kill switch path (forceOff) does the same', async () => {
    const { svc, sent, revoked } = await build();
    await svc.forceOff('write', 'kill');
    expect(sent.at(-1)).toMatchObject({ writeFiles: false });
    expect(revoked()).toBe(1);
  });
});

describe('approval service', () => {
  let store: ApprovalStore;
  let t: number;
  beforeEach(async () => {
    store = await openApprovalStore({ url: ':memory:' });
    t = 1_000_000;
  });
  afterEach(async () => store.close());

  function build(over: { journal?: { append: (e: unknown) => void }; toolAllowed?: (tool: string) => boolean } = {}) {
    const decisions: ApprovalDecisionMessage[] = [];
    let n = 0;
    const svc = createApprovalService({
      store,
      actionLog: (over.journal ?? { append: () => undefined }) as never,
      agent: { decideApproval: (m) => void decisions.push(m) },
      buildPreview: (tool, args): ApprovalPreview => ({ title: 'Записать файл', tool, path: `C:\sandbox\${String((args as any)?.path)}`, mode: 'create', bytes: 1, contentPreview: 'x', truncated: false, allowable: true }),
      ui: { update: vi.fn(), show: vi.fn(), notifyUser: vi.fn() },
      notice: () => undefined,
      now: () => t,
      newId: () => `id${++n}`,
      log: log(),
      ...(over.toolAllowed ? { toolAllowed: over.toolAllowed } : {}),
    });
    const req = (callId = 'c1') => svc.request({ runId: 'run1', private: false, toolCallId: callId, tool: 'write_file', args: { path: 'a.txt', content: 'x' } });
    return { svc, decisions, req };
  }

  it('Allow is refused when Write has been turned off since the request was made', async () => {
    let writeOn = true;
    const { svc, decisions, req } = build({ toolAllowed: () => writeOn });
    const view = await req();
    writeOn = false; // the owner switched Write off, but the request was not closed (for example the journal threw earlier)
    t += 2000;
    const r = await svc.decide(view.id, 'allow');
    expect(r.ok).toBe(false);
    expect(decisions.some((d) => d.decision === 'allow')).toBe(false);
    expect(decisions.map((d) => d.decision)).toEqual(['decline']);
    expect(svc.snapshot().views).toHaveLength(0);
  });

  it('a journal that throws does not stop the decision from reaching the agent', async () => {
    const { svc, decisions, req } = build({ journal: brokenJournal });
    const view = await req();
    t += 2000;
    expect((await svc.decide(view.id, 'decline')).ok).toBe(true);
    expect(decisions.map((d) => d.decision)).toEqual(['decline']);
  });

  it('killAll closes every request even if the journal throws on each one', async () => {
    const { svc, req } = build({ journal: brokenJournal });
    await req('c1');
    await req('c2');
    expect(await svc.killAll(() => undefined)).toBe(2);
    expect(svc.snapshot().views).toHaveLength(0);
  });
});

describe('access service with a journal that throws', () => {
  let p: TmpProject;
  beforeEach(() => void (p = makeTmpProject()));
  afterEach(() => p.cleanup());

  it('lowering the level still tells the agent and the pending writes (levelChanged runs before the journal)', async () => {
    mkdirSync(join(p.root, 'profile', 'user'), { recursive: true });
    let broken = false;
    let wall = 1_000_000;
    const changes: Array<[number, number, string]> = [];
    const svc = createAccessService({
      store: { getRaw: async () => undefined, setRaw: async () => undefined },
      actionLog: { append: () => (broken ? brokenJournal.append() : undefined) },
      zones: () => ({ sandbox: p.sandbox, protectedPaths: [join(p.root, 'data'), join(p.root, 'logs'), join(p.root, 'src')], systemDirs: [join(p.root, 'fakewin')] }),
      profileDir: join(p.root, 'profile', 'user'),
      isStopped: () => false,
      now: () => wall,
      monoNow: () => wall,
      onChange: () => undefined,
      onLevelChange: (a: number, b: number, s: string) => void changes.push([a, b, s]),
      onExpiring: () => undefined,
      log: log(),
    } as never);
    await svc.load();
    await svc.requestEnable(3);
    wall += ENABLE_ARM_MS;
    await svc.confirmEnable(3);
    changes.length = 0;
    broken = true;
    await svc.stop('button');
    expect(svc.state().level).toBe(1);
    expect(changes).toEqual([[3, 1, 'button']]);
  });

  async function build(over: { broken: () => boolean }) {
    mkdirSync(join(p.root, 'profile', 'user'), { recursive: true });
    let wall = 1_000_000;
    const changes: Array<[number, number, string]> = [];
    const svc = createAccessService({
      store: { getRaw: async () => undefined, setRaw: async () => undefined },
      actionLog: { append: () => (over.broken() ? brokenJournal.append() : undefined) },
      zones: () => ({ sandbox: p.sandbox, protectedPaths: [join(p.root, 'data'), join(p.root, 'logs'), join(p.root, 'src')], systemDirs: [join(p.root, 'fakewin')] }),
      profileDir: join(p.root, 'profile', 'user'),
      isStopped: () => false,
      now: () => wall,
      monoNow: () => wall,
      onChange: () => undefined,
      onLevelChange: (a: number, b: number, s: string) => void changes.push([a, b, s]),
      onExpiring: () => undefined,
      log: log(),
    } as never);
    await svc.load();
    return { svc, changes, arm: () => void (wall += ENABLE_ARM_MS) };
  }

  it('fail-closed: when the journal cannot record turning level 3 on, the level stays 1 and the owner is told', async () => {
    let broken = false;
    const { svc, changes, arm } = await build({ broken: () => broken });
    await svc.requestEnable(3);
    arm();
    broken = true;
    const r = await svc.confirmEnable(3);
    expect(r).toEqual({ ok: false, reason: 'journal_failed' });
    expect(svc.state().level).toBe(1);
    expect(svc.runAccess()).toEqual({ level: 1, folders: [] });
    expect(changes.filter(([, to]) => to === 3)).toEqual([]);
  });

  it('fail-closed on a renewal: a level 3 that cannot be renewed in the journal drops to 1', async () => {
    let broken = false;
    const { svc, changes, arm } = await build({ broken: () => broken });
    await svc.requestEnable(3);
    arm();
    await svc.confirmEnable(3);
    expect(svc.state().level).toBe(3);
    await svc.requestEnable(3);
    arm();
    changes.length = 0;
    broken = true;
    expect(await svc.confirmEnable(3)).toEqual({ ok: false, reason: 'journal_failed' });
    expect(svc.state().level).toBe(1);
    expect(changes).toEqual([[3, 1, 'system']]); // the agent and the waiting writes learn that level 3 is gone
  });
});
