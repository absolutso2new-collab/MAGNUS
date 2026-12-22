import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAccessService, type AccessServiceDeps } from '../src/app/main/access-service.js';
import { ENABLE_ARM_MS, LEVEL3_DURATION_MS, LEVEL3_MINUTES_DEFAULT } from '../src/app/shared/access.js';
import type { ZoneConfig } from '../src/security/zones.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

/**
 * Settings of level 3: how long it lasts (saved, 60 minutes by default, "no limit" possible) and the tick
 * "write to system folders" (off by default, gone when the level drops).
 */

let p: TmpProject;
let stored: Map<string, string>;
let journal: Array<{ tool: string; args: any; decision: string }>;
let wall: number;
let mono: number;
let changes: any[];
let levelChanges: Array<[number, number, string]>;
let warnings: number[];

beforeEach(() => {
  p = makeTmpProject();
  stored = new Map();
  journal = [];
  wall = 1_000_000;
  mono = 5_000;
  changes = [];
  levelChanges = [];
  warnings = [];
});
afterEach(() => p.cleanup());

const j = (...parts: string[]) => join(p.root, ...parts);
const zones = (): ZoneConfig => ({ sandbox: p.sandbox, protectedPaths: [j('src')], systemDirs: [j('fakewin')] });
const pass = (ms: number) => {
  wall += ms;
  mono += ms;
};

function make(over: Partial<AccessServiceDeps> = {}) {
  mkdirSync(j('profile', 'user'), { recursive: true });
  return createAccessService({
    store: { getRaw: async (k) => stored.get(k), setRaw: async (k, v) => void stored.set(k, v) },
    actionLog: { append: (e) => void journal.push(e as never) },
    zones,
    profileDir: j('profile', 'user'),
    isStopped: () => false,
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
async function ready(over: Partial<AccessServiceDeps> = {}) {
  const svc = make(over);
  await svc.load();
  return svc;
}
async function turnOn3(svc: Svc) {
  await svc.requestEnable(3);
  pass(ENABLE_ARM_MS);
  return svc.confirmEnable(3);
}

describe('how long level 3 lasts', () => {
  it('60 minutes by default', async () => {
    const svc = await ready();
    expect(LEVEL3_MINUTES_DEFAULT).toBe(60);
    expect(svc.state().durationMinutes).toBe(60);
    await turnOn3(svc);
    expect(svc.state().until).toBe(wall + LEVEL3_DURATION_MS);
  });

  it('a chosen number of minutes is saved, journaled and used for the next turning on', async () => {
    const svc = await ready();
    await svc.setDuration(30, 'user');
    expect(stored.get('access_l3_minutes')).toBe('30');
    expect(journal.some((e) => e.tool === 'setting:access_l3_duration' && e.args.minutes === 30)).toBe(true);
    await turnOn3(svc);
    expect(svc.state().until).toBe(wall + 30 * 60_000);
    expect(svc.runAccess()).toEqual({ level: 3, folders: [], cloudFiles: true, until: wall + 30 * 60_000 });
  });

  it('the saved value survives a restart', async () => {
    const first = await ready();
    await first.setDuration(120, 'user');
    const second = await ready();
    expect(second.state().durationMinutes).toBe(120);
  });

  it('nonsense is refused and the old value stays', async () => {
    const svc = await ready();
    for (const bad of [0, 1, 4, 1441, -5, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '60' as never]) {
      await expect(svc.setDuration(bad as never, 'user')).rejects.toThrow();
    }
    expect(svc.state().durationMinutes).toBe(60);
  });

  it('a damaged saved value means 60 minutes', async () => {
    stored.set('access_l3_minutes', 'forever');
    const svc = await ready();
    expect(svc.state().durationMinutes).toBe(60);
    stored.set('access_l3_minutes', '99999');
    expect((await ready()).state().durationMinutes).toBe(60);
  });

  it('changing the duration while level 3 runs does not move the current end', async () => {
    const svc = await ready();
    await turnOn3(svc);
    const until = svc.state().until;
    await svc.setDuration(240, 'user');
    expect(svc.state().until).toBe(until);
  });

  it('the level ends at the chosen time and the notice comes 5 minutes before', async () => {
    const svc = await ready();
    await svc.setDuration(15, 'user');
    await turnOn3(svc);
    pass(10 * 60_000 + 1000);
    svc.tick();
    expect(warnings).toHaveLength(1);
    pass(5 * 60_000);
    svc.tick();
    expect(svc.state().level).toBe(1);
    expect(levelChanges.at(-1)).toEqual([3, 1, 'timer']);
  });

  it('"no limit": no end, no notice, no deadline for the agent, and the flag is journaled', async () => {
    const svc = await ready();
    await svc.setDuration('unlimited', 'user');
    expect(svc.state().durationMinutes).toBeNull();
    await turnOn3(svc);
    expect(svc.state()).toMatchObject({ level: 3, until: null, unlimited: true });
    expect(svc.runAccess()).toEqual({ level: 3, folders: [], cloudFiles: true, unlimited: true });
    pass(48 * 3_600_000);
    svc.tick();
    expect(svc.state().level).toBe(3);
    expect(warnings).toHaveLength(0);
    expect(journal.some((e) => e.tool === 'setting:access_level' && e.args.to === 3 && e.args.unlimited === true)).toBe(true);
  });

  it('"no limit" still ends with the Stop button, "turn off", the kill switch and a restart', async () => {
    const svc = await ready();
    await svc.setDuration('unlimited', 'user');
    await turnOn3(svc);
    await svc.stop('button');
    expect(svc.state().level).toBe(1);
    await turnOn3(svc);
    await svc.reset('kill');
    expect(svc.state().level).toBe(1);
    await turnOn3(svc);
    expect((await ready()).state().level).toBe(1);
  });

  it('the live-check override from the environment still wins and is never above the hour', async () => {
    const svc = await ready({ level3Ms: 2 * 60_000 });
    await svc.setDuration('unlimited', 'user');
    await turnOn3(svc);
    expect(svc.state().until).toBe(wall + 2 * 60_000);
  });
});

describe('the tick "write to system folders"', () => {
  it('is off by default and cannot be turned on below level 3', async () => {
    const svc = await ready();
    expect(svc.state().systemWrite).toBe(false);
    await expect(svc.setSystemWrite(true, 'user')).rejects.toThrow();
    expect(svc.state().systemWrite).toBe(false);
  });

  it('turned on at level 3 it reaches the agent; the journal has it', async () => {
    const svc = await ready();
    await turnOn3(svc);
    const before = changes.length;
    await svc.setSystemWrite(true, 'user');
    expect(svc.state().systemWrite).toBe(true);
    expect(svc.runAccess()).toMatchObject({ level: 3, systemWrite: true });
    expect(changes.length).toBeGreaterThan(before);
    expect(journal.some((e) => e.tool === 'setting:access_system_write' && e.args.value === true)).toBe(true);
  });

  it('is gone when the level drops: by timer, Stop, turn-off, kill and a renewal does not keep it either', async () => {
    for (const drop of [
      async (s: Svc) => {
        pass(LEVEL3_DURATION_MS + 1);
        s.tick();
      },
      async (s: Svc) => void (await s.stop('button')),
      async (s: Svc) => void (await s.disable('user')),
      async (s: Svc) => s.reset('kill'),
    ]) {
      const svc = await ready();
      await turnOn3(svc);
      await svc.setSystemWrite(true, 'user');
      await drop(svc);
      expect(svc.state()).toMatchObject({ level: 1, systemWrite: false });
      expect(svc.runAccess()).toEqual({ level: 1, folders: [] });
      await turnOn3(svc);
      expect(svc.state().systemWrite).toBe(false);
    }
  });

  it('is refused while the app is stopped', async () => {
    let stopped = false;
    const svc = await ready({ isStopped: () => stopped });
    await turnOn3(svc);
    stopped = true;
    await expect(svc.setSystemWrite(true, 'user')).rejects.toThrow();
  });

  it('turning it off needs no click and is allowed at any time', async () => {
    const svc = await ready();
    await turnOn3(svc);
    await svc.setSystemWrite(true, 'user');
    await svc.setSystemWrite(false, 'user');
    expect(svc.runAccess()).toEqual({ level: 3, folders: [], cloudFiles: true, until: wall + LEVEL3_DURATION_MS });
  });
});

describe('the consent texts', () => {
  it('level 3 consent says what the owner agreed to, in plain words', async () => {
    const { LEVEL3_CONSENT_TEXT, LEVEL3_CONFIRM_LABEL, LEVEL3_CANCEL_LABEL, LEVEL3_UNLIMITED_WARNING, SYSTEM_WRITE_WARNING } = await import('../src/app/shared/access.js');
    expect(LEVEL3_CONSENT_TEXT).toMatch(/доступ ко всем дискам и папкам/);
    expect(LEVEL3_CONSENT_TEXT).toMatch(/прочитать, изменить или удалить любые ваши файлы/);
    expect(LEVEL3_CONSENT_TEXT).toMatch(/облачным моделям/);
    expect(LEVEL3_CONSENT_TEXT).toMatch(/Включайте на свой страх и риск/);
    expect(LEVEL3_CONFIRM_LABEL).toBe('Включить на свой риск');
    expect(LEVEL3_CANCEL_LABEL).toBe('Отмена');
    expect(LEVEL3_UNLIMITED_WARNING).toMatch(/без лимита/i);
    expect(SYSTEM_WRITE_WARNING).toMatch(/Windows/);
  });
});
