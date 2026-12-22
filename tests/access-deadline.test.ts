import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAccessHolder, resolveRunAccess } from '../src/app/agent/run-access.js';
import { createAccessService } from '../src/app/main/access-service.js';
import { createChatService } from '../src/app/main/chat-service.js';
import { openHistoryStore, type HistoryStore } from '../src/app/main/history-store.js';
import { LEVEL3_DURATION_MS, level3DurationFromEnv } from '../src/app/shared/access.js';
import { fromAgentSchema, runAccessSchema, toAgentSchema, type AgentEvent, type AgentRunRequest } from '../src/app/shared/agent-protocol.js';
import { AccessDeniedError, applyDeadline } from '../src/security/access-policy.js';
import { readFileOp, writeFileOp, type FileOpsContext } from '../src/security/file-ops.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

/**
 * The agent gets the wall-clock deadline of level 3 together with the level and refuses tool calls after it, even if
 * main is late with the "back to level 1" message. The deadline can only SHORTEN access.
 */

let p: TmpProject;
const j = (...parts: string[]) => join(p.root, ...parts);
const NOW = new Date('2026-10-28T10:00:00Z').getTime();

beforeEach(() => {
  p = makeTmpProject();
  mkdirSync(j('elsewhere'));
  writeFileSync(j('elsewhere', 'a.txt'), 'plain');
});
afterEach(() => {
  try {
    p.cleanup();
  } catch {
    // libsql keeps file handles on Windows
  }
});

describe('applyDeadline (pure)', () => {
  const l3 = { level: 3 as const, folders: [], localOnly: true };
  it('level 3 before its deadline is unchanged', () => {
    expect(applyDeadline({ ...l3, until: NOW + 1 }, NOW)).toEqual({ ...l3, until: NOW + 1 });
  });
  it('level 3 AT the deadline and after it is level 1', () => {
    for (const t of [NOW, NOW + 1, NOW + 10 * LEVEL3_DURATION_MS]) {
      expect(applyDeadline({ ...l3, until: NOW }, t)).toMatchObject({ level: 1, folders: [] });
    }
  });
  it('a deadline that is not a finite number means "already over"', () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 'soon' as never]) {
      expect(applyDeadline({ ...l3, until: bad }, NOW).level, String(bad)).toBe(1);
    }
  });
  it('no deadline sent: level 3 counts as level 1 (closed by default; main always sends a deadline)', () => {
    expect(applyDeadline(l3, NOW)).toEqual({ ...l3, level: 1, folders: [] });
    expect(applyDeadline({ ...l3, until: undefined }, NOW).level).toBe(1);
  });
  it('it only shortens: a deadline never raises a level, and levels 1 and 2 are not touched by it', () => {
    expect(applyDeadline({ level: 1, folders: [], localOnly: true, until: NOW + 999_999 }, NOW).level).toBe(1);
    const two = { level: 2 as const, folders: ['C:\\a'], localOnly: true, until: NOW - 5 };
    expect(applyDeadline(two, NOW)).toEqual(two);
  });
});

describe('file operations after the deadline', () => {
  let ctx: FileOpsContext;
  let clock = NOW;
  let access: () => { level: 1 | 2 | 3; folders: string[]; localOnly: boolean; until?: number };
  beforeEach(() => {
    clock = NOW;
    access = () => ({ level: 3, folders: [], localOnly: true, until: NOW + 60_000 });
    ctx = {
      readRoots: [p.sandbox, p.docs],
      writeRoot: p.sandbox,
      backupDir: p.backups,
      flags: { readFiles: true, writeFiles: true },
      now: () => new Date(clock),
      zones: { sandbox: p.sandbox, protectedPaths: [j('data')], systemDirs: [] },
      access: () => access(),
    };
  });

  it('works until the deadline and is refused from that moment, with no message from main in between', async () => {
    expect((await readFileOp(ctx, { path: j('elsewhere', 'a.txt') })).content).toBe('plain');
    clock = NOW + 59_999;
    await readFileOp(ctx, { path: j('elsewhere', 'a.txt') });
    clock = NOW + 60_000; // main still says level 3: nobody told the agent it ended
    await expect(readFileOp(ctx, { path: j('elsewhere', 'a.txt') })).rejects.toBeInstanceOf(AccessDeniedError);
    await expect(readFileOp(ctx, { path: j('elsewhere', 'a.txt') })).rejects.toMatchObject({ category: 'outside_level' });
  });

  it('a write is refused after the deadline too, even with a matching approval', async () => {
    clock = NOW + 61_000;
    const target = j('elsewhere', 'late.txt');
    await expect(writeFileOp(ctx, { path: target, content: 'x' }, target)).rejects.toBeInstanceOf(AccessDeniedError);
  });

  it('the sandbox stays available after the deadline (level 1 behaviour)', async () => {
    clock = NOW + 61_000;
    writeFileSync(join(p.sandbox, 's.txt'), 's');
    expect((await readFileOp(ctx, { path: 's.txt' })).content).toBe('s');
  });
});

describe('the protocol carries the deadline', () => {
  const base = { type: 'run', runId: 'r1', messages: [{ role: 'user', content: 'hi' }], private: false };
  it('a run and an access message accept an integer deadline', () => {
    expect(toAgentSchema.safeParse({ ...base, access: { level: 3, folders: [], until: NOW } }).success).toBe(true);
    expect(toAgentSchema.safeParse({ type: 'access', level: 3, folders: [], until: NOW }).success).toBe(true);
    expect(toAgentSchema.safeParse({ ...base, access: { level: 3, folders: [] } }).success).toBe(true);
  });
  it('refuses a deadline that is not a positive integer number', () => {
    for (const bad of ['soon', -1, 0, 1.5, null, Number.NaN, {}]) {
      expect(runAccessSchema.safeParse({ level: 3, folders: [], until: bad }).success, String(bad)).toBe(false);
      expect(toAgentSchema.safeParse({ type: 'access', level: 3, folders: [], until: bad }).success, String(bad)).toBe(false);
    }
  });
  it('still refuses unknown fields (the agent decides localOnly, not the message)', () => {
    expect(runAccessSchema.safeParse({ level: 3, folders: [], until: NOW, localOnly: true }).success).toBe(false);
  });
  void fromAgentSchema;
});

describe('the agent side keeps the deadline of the run', () => {
  const local = { available: () => [{ kind: 'local' }] };
  it('resolveRunAccess passes it at level 3 and drops it at the other levels', () => {
    expect(resolveRunAccess({ level: 3, folders: [], until: NOW }, { private: true }, local)).toEqual({ level: 3, folders: [], localOnly: true, until: NOW });
    expect(resolveRunAccess({ level: 2, folders: ['C:\\a'], until: NOW }, { private: true }, local)).not.toHaveProperty('until');
    expect(resolveRunAccess({ level: 1, folders: [] }, { private: true }, local)).not.toHaveProperty('until');
  });
  it('the holder follows a mid-run message and a message without a deadline clears the old one', () => {
    const h = createAccessHolder();
    h.begin({ level: 3, folders: [], until: NOW }, { private: true }, local);
    expect(h.get().until).toBe(NOW);
    h.update({ level: 3, folders: [], until: NOW + 5 });
    expect(h.get().until).toBe(NOW + 5);
    h.update({ level: 1, folders: [] });
    expect(h.get()).not.toHaveProperty('until');
    h.begin({ level: 3, folders: [], until: NOW }, { private: true }, local);
    h.end();
    expect(h.get()).toEqual({ level: 1, folders: [], localOnly: false });
  });
});

describe('main sends the deadline', () => {
  it('the access service gives the EARLIER end as a wall-clock time, and none below level 3', async () => {
    let wall = 1_000_000;
    let mono = 5_000;
    const svc = createAccessService({
      store: { getRaw: async () => undefined, setRaw: async () => undefined },
      actionLog: { append: vi.fn() },
      zones: () => ({ sandbox: p.sandbox, protectedPaths: [], systemDirs: [] }),
      profileDir: p.root,
      isStopped: () => false,
      now: () => wall,
      monoNow: () => mono,
      onChange: () => undefined,
      log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });
    await svc.load();
    expect(svc.runAccess()).not.toHaveProperty('until');
    await svc.requestEnable(3);
    wall += 2000;
    mono += 2000;
    await svc.confirmEnable(3);
    expect(svc.runAccess()).toEqual({ level: 3, folders: [], cloudFiles: true, until: wall + LEVEL3_DURATION_MS });
    mono += 20 * 60_000; // the monotonic clock says 20 minutes are gone, the wall clock does not
    expect(svc.runAccess().until).toBe(wall + LEVEL3_DURATION_MS - 20 * 60_000);
    await svc.stop('button');
    expect(svc.runAccess()).toEqual({ level: 1, folders: [] });
  });

  describe('chat service', () => {
    let store: HistoryStore;
    beforeEach(async () => {
      store = await openHistoryStore({ url: `file:${join(p.root, 'state.db').replace(/\\/g, '/')}`, secrets: () => [] });
    });
    afterEach(async () => store.close());

    it('puts the deadline into the run request, and leaves the key out when there is none', async () => {
      const runs: AgentRunRequest[] = [];
      const agent = { run: vi.fn((req: AgentRunRequest, _on: (e: AgentEvent) => void) => (runs.push(req), new Promise<void>(() => undefined))), abort: vi.fn(), decideApproval: vi.fn() };
      const make = (access: () => { level: 1 | 2 | 3; folders: string[]; until?: number }) => {
        let n = 0;
        return createChatService({ store, agent: agent as never, emit: () => undefined, setState: () => undefined, newRunId: () => `run${++n}`, log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }, access });
      };
      await make(() => ({ level: 3, folders: [], until: NOW })).send({ text: 'раз', private: true });
      expect(runs[0]!.access).toEqual({ level: 3, folders: [], until: NOW });
      await make(() => ({ level: 1, folders: [] })).send({ text: 'два', private: true });
      expect(runs[1]!.access).toEqual({ level: 1, folders: [] });
      expect(runs[1]!.access).not.toHaveProperty('until');
    });
  });
});

describe('MAGNUS_ACCESS_L3_MINUTES', () => {
  it('a whole number of minutes from 1 to 60 shortens the hour', () => {
    expect(level3DurationFromEnv({ MAGNUS_ACCESS_L3_MINUTES: '1' })).toBe(60_000);
    expect(level3DurationFromEnv({ MAGNUS_ACCESS_L3_MINUTES: '6' })).toBe(360_000);
    expect(level3DurationFromEnv({ MAGNUS_ACCESS_L3_MINUTES: '59' })).toBe(59 * 60_000);
    expect(level3DurationFromEnv({ MAGNUS_ACCESS_L3_MINUTES: '60' })).toBe(LEVEL3_DURATION_MS);
  });
  it('anything else is ignored and the full hour stays: it can never lengthen', () => {
    for (const bad of [undefined, '', ' ', '0', '-5', '61', '120', '1000000', '1.5', '5.0', 'abc', '5 min', ' 5', '5 ', '1e1', '0x10', '+5', '05x', 'Infinity', 'NaN', '٥', '001', '060', '00']) {
      expect(level3DurationFromEnv({ MAGNUS_ACCESS_L3_MINUTES: bad }), String(bad)).toBe(LEVEL3_DURATION_MS);
    }
    expect(level3DurationFromEnv({})).toBe(LEVEL3_DURATION_MS);
  });
  it('the service uses it for the end, the deadline and the journal, and never goes above one hour', async () => {
    const journal: any[] = [];
    let wall = 1_000_000;
    let mono = 1_000_000;
    const make = (level3Ms: number) =>
      createAccessService({
        store: { getRaw: async () => undefined, setRaw: async () => undefined },
        actionLog: { append: (e) => void journal.push(e) },
        zones: () => ({ sandbox: p.sandbox, protectedPaths: [], systemDirs: [] }),
        profileDir: p.root,
        isStopped: () => false,
        now: () => wall,
        monoNow: () => mono,
        level3Ms,
        onChange: () => undefined,
        log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      });
    const short = make(120_000);
    await short.load();
    await short.requestEnable(3);
    wall += 2000;
    mono += 2000;
    await short.confirmEnable(3);
    expect(short.state().until).toBe(wall + 120_000);
    expect(short.runAccess().until).toBe(wall + 120_000);
    expect(journal.at(-1)).toMatchObject({ args: { to: 3, durationMs: 120_000 } });
    wall += 120_000; // only the wall clock moved: the shortened hour is over by it as well
    expect(short.state().level).toBe(1);
    mono += 120_000;

    const long = make(5 * LEVEL3_DURATION_MS); // a value above the ceiling is cut to it
    await long.load();
    await long.requestEnable(3);
    wall += 2000;
    mono += 2000;
    await long.confirmEnable(3);
    expect(long.state().until).toBe(wall + LEVEL3_DURATION_MS);
    for (const bad of [0, -1, Number.NaN]) {
      const m = make(bad);
      await m.load();
      await m.requestEnable(3);
      wall += 2000;
      mono += 2000;
      await m.confirmEnable(3);
      expect(m.state().until, String(bad)).toBe(wall + LEVEL3_DURATION_MS);
    }
  });
  it('main reads the variable from the process environment', async () => {
    const { readFileSync } = await import('node:fs');
    const main = readFileSync('src/app/main/index.ts', 'utf8');
    expect(main).toMatch(/level3Ms:\s*level3DurationFromEnv\(process\.env\)/);
  });
});
