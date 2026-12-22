import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, parse } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccessError, AccessFolderError, createAccessService, type AccessServiceDeps } from '../src/app/main/access-service.js';
import { ENABLE_ARM_MS, ENABLE_REQUEST_MS, MAX_ACCESS_FOLDERS } from '../src/app/shared/access.js';
import type { ZoneConfig } from '../src/security/zones.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

let p: TmpProject;
let stored: Map<string, string>;
let journal: Array<{ tool: string; args: any; decision: string; result: any }>;
let clock: number;
let stopped: boolean;
let changes: any[];

beforeEach(() => {
  p = makeTmpProject();
  stored = new Map();
  journal = [];
  clock = 1_000_000;
  stopped = false;
  changes = [];
});
afterEach(() => p.cleanup());

const j = (...parts: string[]) => join(p.root, ...parts);
const dir = (...parts: string[]) => {
  mkdirSync(j(...parts), { recursive: true });
  return j(...parts);
};
const zones = (): ZoneConfig => ({ sandbox: p.sandbox, protectedPaths: [j('data'), j('logs'), j('src')], systemDirs: [j('fakewin')] });

function make(over: Partial<AccessServiceDeps> = {}) {
  mkdirSync(j('profile', 'user'), { recursive: true });
  const svc = createAccessService({
    store: { getRaw: async (k) => stored.get(k), setRaw: async (k, v) => void stored.set(k, v) },
    actionLog: { append: (e) => void journal.push(e as never) },
    zones: zones,
    profileDir: j('profile', 'user'),
    isStopped: () => stopped,
    now: () => clock,
    onChange: (s) => void changes.push(s),
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    ...over,
  });
  return svc;
}
const folderReason = async (fn: () => Promise<unknown>) => {
  try {
    await fn();
  } catch (e) {
    expect(e).toBeInstanceOf(AccessFolderError);
    return (e as AccessFolderError).reason;
  }
  return expect.unreachable('expected an AccessFolderError');
};
const savedFolders = (): string[] => JSON.parse(stored.get('access_folders') ?? '[]');

describe('state at the start', () => {
  it('level 1, no folders, nothing open', async () => {
    const svc = make();
    await svc.load();
    expect(svc.state()).toEqual({ level: 1, folders: [], pending: null, until: null, now: clock, maxFolders: MAX_ACCESS_FOLDERS, durationMinutes: 60, unlimited: false, systemWrite: false });
    expect(svc.roots()).toEqual([]);
  });

  it('the chosen folders come back after a restart, the level never does (always 1)', async () => {
    const a = make();
    await a.load();
    const folder = dir('work');
    await a.addFolder(folder, 'user');
    await a.requestEnable(2);
    clock += ENABLE_ARM_MS;
    expect((await a.confirmEnable(2)).ok).toBe(true);
    expect(a.state().level).toBe(2);
    const b = make();
    await b.load();
    expect(b.state().level).toBe(1);
    expect(b.state().folders).toEqual([folder]);
    expect(b.roots()).toEqual([]);
  });

  it('the level is never written to the store, and a planted "access_level" in it is ignored', async () => {
    stored.set('access_level', '2');
    const svc = make();
    await svc.load();
    expect(svc.state().level).toBe(1);
    await svc.addFolder(dir('work'), 'user');
    await svc.requestEnable(2);
    clock += ENABLE_ARM_MS;
    await svc.confirmEnable(2);
    expect([...stored.keys()].filter((k) => k !== 'access_level')).toEqual(['access_folders']);
    expect(stored.get('access_level')).toBe('2'); // untouched planted value: nobody reads it
  });

  it('a saved folder that is no longer allowed is dropped, journaled and removed from the store', async () => {
    const good = dir('good');
    stored.set('access_folders', JSON.stringify([good, j('gone'), dir('data', 'inside')]));
    const svc = make();
    await svc.load();
    expect(svc.state().folders).toEqual([good]);
    expect(savedFolders()).toEqual([good]);
    expect(journal.filter((e) => e.tool === 'access:folder_rejected').map((e) => e.args.reason).sort()).toEqual(['forbidden', 'not_found']);
  });

  it('the same folder saved twice (even in another letter case) is kept once', async () => {
    const folder = dir('work');
    stored.set('access_folders', JSON.stringify([folder, folder, ...(process.platform === 'win32' ? [folder.toUpperCase()] : [])]));
    const svc = make();
    await svc.load();
    expect(svc.state().folders).toEqual([folder]);
  });

  it('damaged saved data means no folders, not a crash', async () => {
    for (const bad of ['{not json', '"text"', '{"a":1}', '[1,2,{}]']) {
      stored.set('access_folders', bad);
      const svc = make();
      await svc.load();
      expect(svc.state().folders, bad).toEqual([]);
    }
  });
});

describe('addFolder: what may be chosen', () => {
  it('a normal folder: saved by its real path, journaled, the window is told', async () => {
    const svc = make();
    await svc.load();
    const folder = dir('work');
    const added = await svc.addFolder(folder, 'user');
    expect(added).toBe(folder);
    expect(svc.state().folders).toEqual([folder]);
    expect(savedFolders()).toEqual([folder]);
    expect(journal.at(-1)).toMatchObject({ tool: 'setting:access_folders', args: { action: 'add', path: folder, source: 'user' } });
    expect(changes.at(-1).folders).toEqual([folder]);
  });

  it('a junction is stored as the real folder it leads to', async () => {
    const svc = make();
    await svc.load();
    const target = dir('target');
    symlinkSync(target, j('shortcut'), 'junction');
    expect(await svc.addFolder(j('shortcut'), 'user')).toBe(target);
  });

  it('a folder inside an already chosen one is allowed', async () => {
    const svc = make();
    await svc.load();
    await svc.addFolder(dir('work'), 'user');
    await expect(svc.addFolder(dir('work', 'deeper'), 'user')).resolves.toBeTruthy();
  });

  it('the same folder twice (also in another letter case on Windows) is refused as a duplicate', async () => {
    const svc = make();
    await svc.load();
    const folder = dir('work');
    await svc.addFolder(folder, 'user');
    expect(await folderReason(() => svc.addFolder(folder, 'user'))).toBe('duplicate');
    if (process.platform === 'win32') expect(await folderReason(() => svc.addFolder(folder.toUpperCase(), 'user'))).toBe('duplicate');
  });

  it(`at most ${MAX_ACCESS_FOLDERS} folders`, async () => {
    const svc = make();
    await svc.load();
    for (let i = 0; i < MAX_ACCESS_FOLDERS; i++) await svc.addFolder(dir(`f${i}`), 'user');
    expect(await folderReason(() => svc.addFolder(dir('one-more'), 'user'))).toBe('too_many');
  });

  const cases: Array<[string, () => string, string]> = [
    ['relative path', () => 'work', 'not_absolute'],
    ['does not exist', () => j('nowhere'), 'not_found'],
    ['a file, not a folder', () => (writeFileSync(j('f.txt'), 'x'), j('f.txt')), 'not_folder'],
    ['the root of a disk', () => parse(p.root).root, 'drive_root'],
    ['the profile folder itself', () => dir('profile', 'user'), 'profile'],
    ['a folder above the profile (C:\\Users)', () => dir('profile'), 'profile'],
    ['the project folder (the code and the data lie inside)', () => p.root, 'contains_protected'],
    ['a protected folder', () => dir('data'), 'forbidden'],
    ['inside a protected folder', () => dir('data', 'sub'), 'forbidden'],
    ['a system folder', () => dir('fakewin'), 'forbidden'],
    ['.ssh itself', () => dir('home', '.ssh'), 'forbidden'],
    ['.git itself', () => dir('proj', '.git'), 'forbidden'],
    ['alternate stream syntax', () => `${dir('work')}:stream`, 'invalid'],
    ['device name', () => j('work', 'CON'), 'invalid'],
    ['a ".." segment', () => `${dir('work')}\\..\\work`, 'invalid'],
    ['contains .ssh', () => (dir('home2', 'x', '.ssh'), j('home2')), 'contains_forbidden'],
    ['contains .git deep inside', () => (dir('home3', 'a', 'b', 'c', '.git'), j('home3')), 'contains_forbidden'],
    ['contains an .env file', () => (dir('home4'), writeFileSync(j('home4', '.env'), 'K=1'), j('home4')), 'contains_forbidden'],
    ['contains a key file', () => (dir('home5', 'k'), writeFileSync(j('home5', 'k', 'id_rsa'), 'k'), j('home5')), 'contains_forbidden'],
    ['contains a password database', () => (dir('home6'), writeFileSync(j('home6', 'my.kdbx'), 'k'), j('home6')), 'contains_forbidden'],
    ['contains the Windows credential store', () => (dir('home7', 'Microsoft', 'Credentials'), j('home7')), 'contains_forbidden'],
  ];
  it.each(cases)('refused: %s', async (_name, build, reason) => {
    const svc = make();
    await svc.load();
    const input = build();
    expect(await folderReason(() => svc.addFolder(input, 'user'))).toBe(reason);
    expect(svc.state().folders).toEqual([]);
    expect(stored.has('access_folders')).toBe(false);
    expect(journal.at(-1)).toMatchObject({ tool: 'access:folder_rejected', decision: 'denied', args: { reason } });
  });

  it('a system folder lying inside the chosen one makes it unacceptable', async () => {
    const svc = make({ zones: () => ({ ...zones(), systemDirs: [j('holder', 'sys')] }) });
    await svc.load();
    dir('holder', 'sys');
    expect(await folderReason(() => svc.addFolder(j('holder'), 'user'))).toBe('contains_protected');
  });

  it('a folder the scan cannot finish (too many entries) is refused, not trusted', async () => {
    const svc = make({ scanLimit: 5 });
    await svc.load();
    dir('big');
    for (let i = 0; i < 10; i++) writeFileSync(j('big', `f${i}.txt`), 'x');
    expect(await folderReason(() => svc.addFolder(j('big'), 'user'))).toBe('too_big');
  });

  it('the scan does not follow links (a junction to a forbidden folder inside is judged later, at use time)', async () => {
    const svc = make();
    await svc.load();
    dir('elsewhere', '.ssh');
    dir('linky');
    symlinkSync(j('elsewhere', '.ssh'), j('linky', 'innocent'), 'junction');
    await expect(svc.addFolder(j('linky'), 'user')).resolves.toBeTruthy(); // documented limit: not followed
  });

  it('an error never carries the secret-looking path text in a way that breaks: it has a short message', async () => {
    const svc = make();
    await svc.load();
    try {
      await svc.addFolder(parse(p.root).root, 'user');
      expect.unreachable();
    } catch (e) {
      expect((e as AccessFolderError).message.length).toBeGreaterThan(5);
      expect((e as AccessFolderError).message).not.toContain(p.root);
    }
  });
});

describe('removeFolder', () => {
  it('removes and saves; an unknown path changes nothing', async () => {
    const svc = make();
    await svc.load();
    const a = await svc.addFolder(dir('a'), 'user');
    const b = await svc.addFolder(dir('b'), 'user');
    await svc.removeFolder(a, 'user');
    expect(svc.state().folders).toEqual([b]);
    expect(savedFolders()).toEqual([b]);
    const before = journal.length;
    await svc.removeFolder(j('never-added'), 'user');
    expect(journal.length).toBe(before);
    expect(journal.find((e) => e.args?.action === 'remove')).toMatchObject({ tool: 'setting:access_folders', args: { action: 'remove', path: a } });
  });

  it('removing the last folder at level 2 returns the level to 1 (nothing left to open)', async () => {
    const svc = make();
    await svc.load();
    const a = await svc.addFolder(dir('a'), 'user');
    await svc.requestEnable(2);
    clock += ENABLE_ARM_MS;
    await svc.confirmEnable(2);
    await svc.removeFolder(a, 'user');
    expect(svc.state().level).toBe(1);
    expect(svc.roots()).toEqual([]);
  });

  it('removing one of several folders at level 2 keeps the level and shrinks the roots', async () => {
    const svc = make();
    await svc.load();
    const a = await svc.addFolder(dir('a'), 'user');
    const b = await svc.addFolder(dir('b'), 'user');
    await svc.requestEnable(2);
    clock += ENABLE_ARM_MS;
    await svc.confirmEnable(2);
    await svc.removeFolder(a, 'user');
    expect(svc.state().level).toBe(2);
    expect(svc.roots()).toEqual([b]);
  });
});

describe('turning level 2 on', () => {
  async function ready() {
    const svc = make();
    await svc.load();
    const folder = await svc.addFolder(dir('work'), 'user');
    return { svc, folder };
  }

  it('without a chosen folder there is nothing to open: the request is refused', async () => {
    const svc = make();
    await svc.load();
    await expect(svc.requestEnable(2)).rejects.toMatchObject({ name: 'AccessError', reason: 'no_folders' });
  });

  it('only levels 2 and 3 can be requested (level 3 is covered in app-access-level3.test.ts)', async () => {
    const { svc } = await ready();
    await expect(svc.requestEnable(4 as never)).rejects.toBeInstanceOf(AccessError);
    await expect(svc.requestEnable(1 as never)).rejects.toBeInstanceOf(AccessError);
  });

  it('a request does not turn anything on; it starts the timer', async () => {
    const { svc } = await ready();
    await svc.requestEnable(2);
    expect(svc.state().level).toBe(1);
    expect(svc.roots()).toEqual([]);
    expect(svc.state().pending).toEqual({ level: 2, armedAt: clock + ENABLE_ARM_MS, expiresAt: clock + ENABLE_REQUEST_MS });
  });

  it('a confirmation with no request is refused', async () => {
    const { svc } = await ready();
    expect(await svc.confirmEnable(2)).toEqual({ ok: false, reason: 'no_request' });
    expect(svc.state().level).toBe(1);
  });

  it('a click before 1.5 s is refused and the request stays; the same click later works', async () => {
    const { svc } = await ready();
    await svc.requestEnable(2);
    clock += ENABLE_ARM_MS - 1;
    expect(await svc.confirmEnable(2)).toEqual({ ok: false, reason: 'too_early' });
    expect(svc.state().level).toBe(1);
    expect(svc.state().pending).not.toBeNull();
    clock += 1;
    expect(await svc.confirmEnable(2)).toEqual({ ok: true });
    expect(svc.state().level).toBe(2);
  });

  it('a request that waited too long is dead', async () => {
    const { svc } = await ready();
    await svc.requestEnable(2);
    clock += ENABLE_REQUEST_MS + 1;
    expect(await svc.confirmEnable(2)).toEqual({ ok: false, reason: 'expired' });
    expect(svc.state().level).toBe(1);
    expect(svc.state().pending).toBeNull();
    expect(await svc.confirmEnable(2)).toEqual({ ok: false, reason: 'no_request' });
  });

  it('a confirmation works once; a second one is "no request"', async () => {
    const { svc } = await ready();
    await svc.requestEnable(2);
    clock += ENABLE_ARM_MS;
    expect(await svc.confirmEnable(2)).toEqual({ ok: true });
    expect(await svc.confirmEnable(2)).toEqual({ ok: false, reason: 'no_request' });
  });

  it('success: level 2, the folders become roots, the journal says who and what', async () => {
    const { svc, folder } = await ready();
    await svc.requestEnable(2);
    clock += ENABLE_ARM_MS;
    await svc.confirmEnable(2);
    expect(svc.state()).toMatchObject({ level: 2, pending: null });
    expect(svc.roots()).toEqual([folder]);
    expect(journal.at(-1)).toMatchObject({ tool: 'setting:access_level', decision: 'approved', args: { from: 1, to: 2, source: 'user', folders: 1 } });
  });

  it('the app being stopped by the kill switch blocks both the request and the confirmation', async () => {
    const { svc } = await ready();
    stopped = true;
    await expect(svc.requestEnable(2)).rejects.toMatchObject({ reason: 'stopped' });
    stopped = false;
    await svc.requestEnable(2);
    clock += ENABLE_ARM_MS;
    stopped = true;
    expect(await svc.confirmEnable(2)).toEqual({ ok: false, reason: 'stopped' });
    expect(svc.state().level).toBe(1);
  });

  it('adding a folder while a request waits cancels the request (the text the owner saw is out of date)', async () => {
    const { svc } = await ready();
    await svc.requestEnable(2);
    await svc.addFolder(dir('other'), 'user');
    expect(svc.state().pending).toBeNull();
    clock += ENABLE_ARM_MS;
    expect(await svc.confirmEnable(2)).toEqual({ ok: false, reason: 'no_request' });
  });

  it('adding a folder at level 2 returns the level to 1: the new folder needs its own confirmation', async () => {
    const { svc } = await ready();
    await svc.requestEnable(2);
    clock += ENABLE_ARM_MS;
    await svc.confirmEnable(2);
    await svc.addFolder(dir('other'), 'user');
    expect(svc.state().level).toBe(1);
    expect(svc.roots()).toEqual([]);
    expect(journal.filter((e) => e.tool === 'setting:access_level').at(-1)).toMatchObject({ args: { from: 2, to: 1, source: 'folders_changed' } });
  });

  it('asking for level 2 when it is already on changes nothing (no new request)', async () => {
    const { svc } = await ready();
    await svc.requestEnable(2);
    clock += ENABLE_ARM_MS;
    await svc.confirmEnable(2);
    await svc.requestEnable(2);
    expect(svc.state()).toMatchObject({ level: 2, pending: null });
  });

  it('cancelEnable drops the request', async () => {
    const { svc } = await ready();
    await svc.requestEnable(2);
    await svc.cancelEnable();
    expect(svc.state().pending).toBeNull();
  });

  it('a new request restarts the timer', async () => {
    const { svc } = await ready();
    await svc.requestEnable(2);
    clock += 30_000;
    await svc.requestEnable(2);
    expect(svc.state().pending?.armedAt).toBe(clock + ENABLE_ARM_MS);
  });
});

describe('going back to level 1', () => {
  async function atLevel2() {
    const svc = make();
    await svc.load();
    await svc.addFolder(dir('work'), 'user');
    await svc.requestEnable(2);
    clock += ENABLE_ARM_MS;
    await svc.confirmEnable(2);
    journal.length = 0;
    return svc;
  }

  it('disable: level 1, roots empty, the folders stay chosen, journaled with the source', async () => {
    const svc = await atLevel2();
    await svc.disable('user');
    expect(svc.state().level).toBe(1);
    expect(svc.roots()).toEqual([]);
    expect(svc.state().folders).toHaveLength(1);
    expect(journal).toMatchObject([{ tool: 'setting:access_level', args: { from: 2, to: 1, source: 'user' } }]);
  });

  it.each(['kill', 'stop', 'system'] as const)('reset by %s drops the level and any waiting request', async (source) => {
    const svc = await atLevel2();
    await svc.disable('user');
    await svc.requestEnable(2);
    await svc.reset(source);
    expect(svc.state()).toMatchObject({ level: 1, pending: null });
  });

  it('reset at level 2 is journaled with its source; at level 1 nothing is written', async () => {
    const svc = await atLevel2();
    await svc.reset('kill');
    expect(journal).toMatchObject([{ tool: 'setting:access_level', args: { from: 2, to: 1, source: 'kill' } }]);
    journal.length = 0;
    await svc.reset('kill');
    expect(journal).toEqual([]);
  });

  it('after a reset a confirmation of the old request does nothing', async () => {
    const svc = make();
    await svc.load();
    await svc.addFolder(dir('work'), 'user');
    await svc.requestEnable(2);
    await svc.reset('kill');
    clock += ENABLE_ARM_MS;
    expect(await svc.confirmEnable(2)).toEqual({ ok: false, reason: 'no_request' });
  });

  it('the window is told about every change', async () => {
    const svc = await atLevel2();
    changes.length = 0;
    await svc.reset('kill');
    expect(changes).toHaveLength(1);
    expect(changes[0].level).toBe(1);
  });

  it('a window that throws does not break the service', async () => {
    const svc = make({
      onChange: () => {
        throw new Error('window destroyed');
      },
    });
    await svc.load();
    await expect(svc.addFolder(dir('work'), 'user')).resolves.toBeTruthy();
  });
});
