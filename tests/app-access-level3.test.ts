import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccessError, createAccessService, type AccessServiceDeps } from '../src/app/main/access-service.js';
import { ENABLE_ARM_MS, ENABLE_REQUEST_MS, LEVEL3_DURATION_MS, LEVEL3_WARN_MS } from '../src/app/shared/access.js';
import type { ZoneConfig } from '../src/security/zones.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

/**
 * Level 3: the whole disk except the forbidden list, for one hour, only after a mouse click in the access window.
 * The service keeps two clocks (wall and monotonic); the EARLIER end counts.
 */

let p: TmpProject;
let stored: Map<string, string>;
let journal: Array<{ tool: string; args: any; decision: string; result: any }>;
let wall: number;
let mono: number;
let stopped: boolean;
let changes: any[];
let levelChanges: Array<[number, number, string]>;
let warnings: number[];

beforeEach(() => {
  p = makeTmpProject();
  stored = new Map();
  journal = [];
  wall = 1_000_000;
  mono = 5_000;
  stopped = false;
  changes = [];
  levelChanges = [];
  warnings = [];
});
afterEach(() => p.cleanup());

const j = (...parts: string[]) => join(p.root, ...parts);
const zones = (): ZoneConfig => ({ sandbox: p.sandbox, protectedPaths: [j('data'), j('logs'), j('src')], systemDirs: [j('fakewin')] });
/** Both clocks move together (normal time). */
const pass = (ms: number) => {
  wall += ms;
  mono += ms;
};
const levelJournal = () => journal.filter((e) => e.tool === 'setting:access_level');

function make(over: Partial<AccessServiceDeps> = {}) {
  mkdirSync(j('profile', 'user'), { recursive: true });
  return createAccessService({
    store: { getRaw: async (k) => stored.get(k), setRaw: async (k, v) => void stored.set(k, v) },
    actionLog: { append: (e) => void journal.push(e as never) },
    zones,
    profileDir: j('profile', 'user'),
    isStopped: () => stopped,
    now: () => wall,
    monoNow: () => mono,
    onChange: (s) => void changes.push(s),
    onLevelChange: (from, to, source) => void levelChanges.push([from, to, source]),
    onExpiring: (msLeft) => void warnings.push(msLeft),
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    ...over,
  });
}
type Svc = ReturnType<typeof make>;

async function ready() {
  const svc = make();
  await svc.load();
  return svc;
}
async function turnOn3(svc: Svc) {
  await svc.requestEnable(3);
  pass(ENABLE_ARM_MS);
  return svc.confirmEnable(3);
}

describe('turning level 3 on', () => {
  it('needs no chosen folder (the whole disk), and a request alone opens nothing', async () => {
    const svc = await ready();
    await svc.requestEnable(3);
    expect(svc.state().level).toBe(1);
    expect(svc.runAccess()).toEqual({ level: 1, folders: [] });
    expect(svc.state().pending).toEqual({ level: 3, armedAt: wall + ENABLE_ARM_MS, expiresAt: wall + ENABLE_REQUEST_MS });
    expect(svc.state().until).toBeNull();
  });

  it('a click before 1.5 s is refused (the request stays); after it the level is 3 for one hour', async () => {
    const svc = await ready();
    await svc.requestEnable(3);
    pass(ENABLE_ARM_MS - 1);
    expect(await svc.confirmEnable(3)).toEqual({ ok: false, reason: 'too_early' });
    expect(svc.state().level).toBe(1);
    pass(1);
    expect(await svc.confirmEnable(3)).toEqual({ ok: true });
    expect(svc.state()).toMatchObject({ level: 3, pending: null, until: wall + LEVEL3_DURATION_MS });
    expect(LEVEL3_DURATION_MS).toBe(3_600_000);
  });

  it('a request that waited more than 60 s is dead', async () => {
    const svc = await ready();
    await svc.requestEnable(3);
    pass(ENABLE_REQUEST_MS + 1);
    expect(await svc.confirmEnable(3)).toEqual({ ok: false, reason: 'expired' });
    expect(svc.state()).toMatchObject({ level: 1, pending: null });
  });

  it('a confirmation without a request, a second confirmation and a confirmation of the OTHER level are all refused', async () => {
    const svc = await ready();
    expect(await svc.confirmEnable(3)).toEqual({ ok: false, reason: 'no_request' });
    await svc.requestEnable(3);
    pass(ENABLE_ARM_MS);
    expect(await svc.confirmEnable(2)).toEqual({ ok: false, reason: 'no_request' }); // asked for 3, confirmed 2
    expect(svc.state().level).toBe(1);
    expect(await svc.confirmEnable(3)).toEqual({ ok: true });
    expect(await svc.confirmEnable(3)).toEqual({ ok: false, reason: 'no_request' });
  });

  it('a request for 2 cannot be confirmed as 3', async () => {
    const svc = await ready();
    await svc.addFolder((mkdirSync(j('work')), j('work')), 'user');
    await svc.requestEnable(2);
    pass(ENABLE_ARM_MS);
    expect(await svc.confirmEnable(3)).toEqual({ ok: false, reason: 'no_request' });
    expect(svc.state().level).toBe(1);
  });

  it('cancel drops the request', async () => {
    const svc = await ready();
    await svc.requestEnable(3);
    await svc.cancelEnable();
    pass(ENABLE_ARM_MS);
    expect(await svc.confirmEnable(3)).toEqual({ ok: false, reason: 'no_request' });
  });

  it('the stopped app (kill switch) can neither request nor confirm level 3 until "Continue"', async () => {
    const svc = await ready();
    stopped = true;
    await expect(svc.requestEnable(3)).rejects.toMatchObject({ name: 'AccessError', reason: 'stopped' });
    stopped = false;
    await svc.requestEnable(3);
    pass(ENABLE_ARM_MS);
    stopped = true;
    expect(await svc.confirmEnable(3)).toEqual({ ok: false, reason: 'stopped' });
    expect(svc.state().level).toBe(1);
    stopped = false; // "Continue"
    expect(await svc.confirmEnable(3)).toEqual({ ok: true });
  });

  it('only 2 and 3 can be asked for', async () => {
    const svc = await ready();
    for (const bad of [1, 4, 0, '3', undefined]) await expect(svc.requestEnable(bad as never)).rejects.toBeInstanceOf(AccessError);
    expect(await svc.confirmEnable(4 as never)).toEqual({ ok: false, reason: 'no_request' });
  });

  it('success is journaled: who, from/to, when it ends; the run gets level 3 with no folders; main is told', async () => {
    const svc = await ready();
    await turnOn3(svc);
    expect(levelJournal().at(-1)).toMatchObject({
      decision: 'approved',
      args: { from: 1, to: 3, source: 'user', durationMs: LEVEL3_DURATION_MS, expiresAt: wall + LEVEL3_DURATION_MS },
    });
    expect(svc.runAccess()).toEqual({ level: 3, folders: [], cloudFiles: true, until: wall + LEVEL3_DURATION_MS });
    expect(svc.roots()).toEqual([]);
    expect(levelChanges).toEqual([[1, 3, 'user']]);
    expect(changes.at(-1)).toMatchObject({ level: 3 });
  });

  it('level 3 does not touch the chosen folders or write them anywhere; the level itself is never saved', async () => {
    const svc = await ready();
    const folder = (mkdirSync(j('work')), j('work'));
    await svc.addFolder(folder, 'user');
    await turnOn3(svc);
    expect(svc.state().folders).toEqual([folder]);
    expect([...stored.keys()]).toEqual(['access_folders', 'access_l3_ever']); // F2: the mark that level 3 was on once (the level itself is not saved)
    // the run gets no folder list at level 3: the whole disk is judged by the forbidden list, not by the chosen folders
    expect(svc.runAccess()).toEqual({ level: 3, folders: [], cloudFiles: true, until: wall + LEVEL3_DURATION_MS });
    expect(svc.roots()).toEqual([]);
  });
});

describe('the timer (main process, two clocks, the earlier end counts)', () => {
  it('ends after one hour by both clocks: level 1, source "timer", journaled, main told', async () => {
    const svc = await ready();
    await turnOn3(svc);
    pass(LEVEL3_DURATION_MS - 1);
    svc.tick();
    expect(svc.state().level).toBe(3);
    pass(1);
    svc.tick();
    expect(svc.state()).toMatchObject({ level: 1, until: null });
    expect(levelChanges.at(-1)).toEqual([3, 1, 'timer']);
    expect(levelJournal().at(-1)).toMatchObject({ args: { from: 3, to: 1, source: 'timer' } });
    expect(svc.runAccess()).toEqual({ level: 1, folders: [] });
  });

  it('the wall clock jumps forward (PC slept, time moved): the level ends although the monotonic clock did not move', async () => {
    const svc = await ready();
    await turnOn3(svc);
    wall += LEVEL3_DURATION_MS;
    svc.tick();
    expect(svc.state().level).toBe(1);
    expect(levelChanges.at(-1)).toEqual([3, 1, 'timer']);
  });

  it('the monotonic clock runs ahead while the wall clock was set back: the level still ends', async () => {
    const svc = await ready();
    await turnOn3(svc);
    mono += LEVEL3_DURATION_MS;
    wall -= 2 * LEVEL3_DURATION_MS; // the owner (or malware) turned the clock back
    svc.tick();
    expect(svc.state().level).toBe(1);
  });

  it('a wall clock turned BACK does not extend the level: the monotonic end holds', async () => {
    const svc = await ready();
    await turnOn3(svc);
    wall -= 10 * LEVEL3_DURATION_MS;
    mono += LEVEL3_DURATION_MS;
    svc.tick();
    expect(svc.state().level).toBe(1);
  });

  it('"until" shows the EARLIER of the two ends', async () => {
    const svc = await ready();
    await turnOn3(svc);
    mono += 20 * 60_000; // 20 min gone by the monotonic clock only
    expect(svc.state().until).toBe(wall + LEVEL3_DURATION_MS - 20 * 60_000);
    mono -= 20 * 60_000;
    wall += 30 * 60_000; // 30 min gone by the wall clock only
    expect(svc.state().until).toBe(wall + LEVEL3_DURATION_MS - 30 * 60_000);
  });

  it('applies at once even if nobody called tick(): state() and runAccess() check the time themselves', async () => {
    const svc = await ready();
    await turnOn3(svc);
    pass(LEVEL3_DURATION_MS);
    expect(svc.runAccess()).toEqual({ level: 1, folders: [] });
    expect(svc.state().level).toBe(1);
    expect(levelChanges.at(-1)).toEqual([3, 1, 'timer']);
    expect(levelJournal().filter((e) => e.args.source === 'timer')).toHaveLength(1); // once, not on every look
  });

  it('looking at state() alone is enough: it never shows level 3 after its hour', async () => {
    const svc = await ready();
    await turnOn3(svc);
    pass(LEVEL3_DURATION_MS);
    expect(svc.state()).toMatchObject({ level: 1, until: null });
    expect(levelChanges.at(-1)).toEqual([3, 1, 'timer']);
  });

  it('a notification 5 minutes before the end, once, not earlier', async () => {
    const svc = await ready();
    await turnOn3(svc);
    pass(LEVEL3_DURATION_MS - LEVEL3_WARN_MS - 1);
    svc.tick();
    expect(warnings).toEqual([]);
    pass(1);
    svc.tick();
    svc.tick();
    pass(60_000);
    svc.tick();
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toBeLessThanOrEqual(LEVEL3_WARN_MS);
    expect(LEVEL3_WARN_MS).toBe(300_000);
  });

  it('no notification for level 2, and none after the level has ended', async () => {
    const svc = await ready();
    await svc.addFolder((mkdirSync(j('w')), j('w')), 'user');
    await svc.requestEnable(2);
    pass(ENABLE_ARM_MS);
    await svc.confirmEnable(2);
    pass(10 * LEVEL3_DURATION_MS);
    svc.tick();
    expect(warnings).toEqual([]);
    expect(svc.state().level).toBe(2);
  });

  it('a failing notification does not break the timer', async () => {
    const svc = make({
      onExpiring: () => {
        throw new Error('no toast');
      },
    });
    await svc.load();
    await turnOn3(svc);
    pass(LEVEL3_DURATION_MS - 1000);
    expect(() => svc.tick()).not.toThrow();
    pass(1000);
    svc.tick();
    expect(svc.state().level).toBe(1);
  });
});

describe('no automatic renewal: only a new confirmation extends', () => {
  it('without a new confirmation the end does not move however long the app is used', async () => {
    const svc = await ready();
    await turnOn3(svc);
    const end = svc.state().until;
    for (let i = 0; i < 30; i++) {
      pass(60_000);
      svc.tick();
      svc.runAccess();
    }
    expect(svc.state().until).toBe(end); // the absolute end never moved
    pass(30 * 60_000);
    svc.tick();
    expect(svc.state().level).toBe(1);
  });

  it('a fresh request and click (mouse, 1.5 s) restart the full hour; the journal says it was an extension', async () => {
    const svc = await ready();
    await turnOn3(svc);
    pass(55 * 60_000);
    await svc.requestEnable(3);
    expect(svc.state().level).toBe(3); // the request alone changes nothing
    expect(svc.state().until).toBe(wall + 5 * 60_000);
    expect(await svc.confirmEnable(3)).toEqual({ ok: false, reason: 'too_early' });
    pass(ENABLE_ARM_MS);
    expect(await svc.confirmEnable(3)).toEqual({ ok: true });
    expect(svc.state().until).toBe(wall + LEVEL3_DURATION_MS);
    expect(levelJournal().at(-1)).toMatchObject({ decision: 'approved', args: { from: 3, to: 3, source: 'user', extend: true } });
    expect(levelChanges).toEqual([[1, 3, 'user']]); // an extension is not a level change: waiting approvals stay
  });

  it('after an extension the 5-minute notice can come again', async () => {
    const svc = await ready();
    await turnOn3(svc);
    pass(LEVEL3_DURATION_MS - 4 * 60_000);
    svc.tick();
    expect(warnings).toHaveLength(1);
    await svc.requestEnable(3);
    pass(ENABLE_ARM_MS);
    await svc.confirmEnable(3);
    pass(LEVEL3_DURATION_MS - 4 * 60_000);
    svc.tick();
    expect(warnings).toHaveLength(2);
  });

  it('a request that is not confirmed does not move the end, even after it expires', async () => {
    const svc = await ready();
    await turnOn3(svc);
    const before = svc.state().until;
    await svc.requestEnable(3);
    pass(ENABLE_REQUEST_MS + 1);
    expect(await svc.confirmEnable(3)).toEqual({ ok: false, reason: 'expired' });
    expect(svc.state().until).toBe(before); // the absolute end is still the old one
  });
});

describe('going back to level 1 (and the neighbouring level 2)', () => {
  it('the Stop button: level 1, source "button", journaled, main told', async () => {
    const svc = await ready();
    await turnOn3(svc);
    await svc.stop('button');
    expect(svc.state()).toMatchObject({ level: 1, until: null });
    expect(levelChanges.at(-1)).toEqual([3, 1, 'button']);
    expect(levelJournal().at(-1)).toMatchObject({ args: { from: 3, to: 1, source: 'button' } });
  });

  it('Stop also drops a request that waits; Stop at level 1 changes nothing and writes nothing', async () => {
    const svc = await ready();
    await svc.requestEnable(3);
    const before = journal.length;
    await svc.stop('button');
    expect(svc.state().pending).toBeNull();
    expect(journal.length).toBe(before);
  });

  it('the kill switch: level 1, source "kill"', async () => {
    const svc = await ready();
    await turnOn3(svc);
    await svc.reset('kill');
    expect(svc.runAccess()).toEqual({ level: 1, folders: [] });
    expect(levelChanges.at(-1)).toEqual([3, 1, 'kill']);
    expect(levelJournal().at(-1)).toMatchObject({ args: { source: 'kill' } });
  });

  it('after a kill the old hour is gone: a later tick does nothing, and a new level 3 gets a new full hour', async () => {
    const svc = await ready();
    await turnOn3(svc);
    await svc.reset('kill');
    pass(LEVEL3_DURATION_MS);
    svc.tick();
    expect(levelJournal().filter((e) => e.args.source === 'timer')).toHaveLength(0);
    await turnOn3(svc);
    expect(svc.state().until).toBe(wall + LEVEL3_DURATION_MS);
  });

  it('the window\'s own "turn off" is source "user"', async () => {
    const svc = await ready();
    await turnOn3(svc);
    await svc.disable('user');
    expect(levelChanges.at(-1)).toEqual([3, 1, 'user']);
  });

  it('a restart is always level 1: the level and the timer are not stored, and a planted value is ignored', async () => {
    const a = await ready();
    await turnOn3(a);
    stored.set('access_level', '3');
    stored.set('access_level3_until', String(wall + LEVEL3_DURATION_MS));
    const b = await ready();
    expect(b.state()).toMatchObject({ level: 1, until: null });
    expect(b.runAccess()).toEqual({ level: 1, folders: [] });
    expect([...stored.keys()].filter((k) => !['access_level', 'access_level3_until', 'access_l3_ever'].includes(k))).toEqual([]);
  });

  it('the start is journaled with source "start"', async () => {
    await ready();
    expect(levelJournal().at(-1)).toMatchObject({ args: { to: 1, source: 'start' } });
  });

  it('from 3 to 2 (a new confirmation of level 2) the hour no longer applies', async () => {
    const svc = await ready();
    await svc.addFolder((mkdirSync(j('w')), j('w')), 'user');
    await turnOn3(svc);
    await svc.requestEnable(2);
    pass(ENABLE_ARM_MS);
    expect(await svc.confirmEnable(2)).toEqual({ ok: true });
    expect(svc.state()).toMatchObject({ level: 2, until: null });
    expect(levelChanges.at(-1)).toEqual([3, 2, 'user']);
    expect(svc.runAccess().folders).toHaveLength(1);
    pass(2 * LEVEL3_DURATION_MS);
    svc.tick();
    expect(svc.state().level).toBe(2); // nothing from the old timer
  });
});
