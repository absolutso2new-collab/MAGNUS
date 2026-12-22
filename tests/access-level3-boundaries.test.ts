import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AccessDeniedError, applyDeadline, authorizePath, type AccessPolicy } from '../src/security/access-policy.js';
import { defaultZoneConfig, forbiddenNameIn, type ZoneConfig } from '../src/security/zones.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

/**
 * Level 3 "the whole computer": every disk and folder is readable and writable, EXCEPT the hard boundaries:
 * the install folder and sources, the data folder of Magnus (state.db, settings, journal, browser profile),
 * the key storage and the Windows credential store. System folders are readable, but written only with the tick.
 */

let p: TmpProject;
const j = (...parts: string[]) => join(p.root, ...parts);

function zones(): ZoneConfig {
  return {
    sandbox: p.sandbox,
    protectedPaths: [j('src')],
    systemDirs: [j('fakewin'), j('fakeprogramdata')],
    hardBoundaries: [j('magnus-data'), j('magnus-install')],
  };
}
function policy(over: Partial<AccessPolicy> = {}): AccessPolicy {
  return { level: 3, folders: [], localOnly: true, until: Date.now() + 60_000, zones: zones(), docsRoots: [p.docs], ...over };
}
const category = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(AccessDeniedError);
    return (e as AccessDeniedError).category;
  }
  return 'allowed';
};

beforeEach(() => {
  p = makeTmpProject();
  for (const d of ['magnus-data', 'magnus-install', 'fakewin', 'fakeprogramdata', 'src', 'drive-d', 'magnus-data/sandbox']) mkdirSync(j(d), { recursive: true });
  writeFileSync(j('magnus-data', 'state.db'), 'STATE');
  writeFileSync(j('magnus-data', 'settings.json'), '{}');
  writeFileSync(j('magnus-install', 'app.asar'), 'CODE');
  writeFileSync(j('fakewin', 'notepad.txt'), 'sys');
  writeFileSync(j('drive-d', 'photo.txt'), 'photo');
});
afterEach(() => p.cleanup());

describe('level 3 zone: another disk and any folder', () => {
  it('reads and writes outside the sandbox, on any path of any disk', () => {
    expect(authorizePath(j('drive-d', 'photo.txt'), 'read', policy()).zone).toBe('outside');
    expect(authorizePath(j('drive-d', 'new', 'a.txt'), 'write', policy()).real).toBe(j('drive-d', 'new', 'a.txt'));
    expect(authorizePath(j('outside', 'secret.txt'), 'read', policy()).real).toBe(j('outside', 'secret.txt'));
  });

  it('a drive letter that is a different disk is not refused by the level itself', () => {
    const letters = ['D', 'E', 'Z'];
    for (const letter of letters) {
      const c = category(() => authorizePath(`${letter}:\\Documents\\notes.txt`, 'read', policy()));
            expect(c).not.toBe('outside_level');
      expect(c).not.toBe('forbidden');
    }
  });

  it('level 2 stays limited to the chosen folders and level 1 to the sandbox', () => {
    expect(category(() => authorizePath(j('drive-d', 'photo.txt'), 'read', policy({ level: 2, folders: [j('outside')] })))).toBe('outside_level');
    expect(category(() => authorizePath(j('drive-d', 'photo.txt'), 'read', policy({ level: 1 })))).toBe('outside_level');
  });
});

describe('level 3: hard boundaries are never opened', () => {
  it.each([
    ['the data folder of Magnus', ['magnus-data', 'state.db']],
    ['a settings file in the data folder', ['magnus-data', 'settings.json']],
    ['a file that does not exist yet in the data folder', ['magnus-data', 'logs', 'actions.jsonl']],
    ['the install folder', ['magnus-install', 'app.asar']],
    ['the sources', ['src', 'x.ts']],
  ])('%s: read and write refused', (_name, parts) => {
    expect(category(() => authorizePath(j(...parts), 'read', policy()))).toBe('forbidden');
    expect(category(() => authorizePath(j(...parts), 'write', policy({ systemWrite: true })))).toBe('forbidden');
  });

  it('the sandbox inside the data folder stays usable', () => {
    expect(authorizePath('a.txt', 'write', policy()).insideSandbox).toBe(true);
    expect(authorizePath(join(j('magnus-data', 'sandbox'), 'a.txt'), 'read', policy({ zones: { ...zones(), sandbox: j('magnus-data', 'sandbox') } })).insideSandbox).toBe(true);
  });

  it('parent traversal, dots and trailing spaces do not get around it', () => {
    expect(category(() => authorizePath(j('drive-d') + '\\..\\magnus-data\\state.db', 'read', policy()))).toBe('invalid');
    expect(category(() => authorizePath(j('magnus-data', 'state.db '), 'read', policy()))).toBe('invalid');
    expect(category(() => authorizePath(j('magnus-data', 'state.db.'), 'read', policy()))).toBe('invalid');
  });

  it('a junction or a symbolic link into the data folder is judged by its real path', () => {
    symlinkSync(j('magnus-data'), j('drive-d', 'shortcut'), 'junction');
    expect(category(() => authorizePath(j('drive-d', 'shortcut', 'state.db'), 'read', policy()))).toBe('forbidden');
    expect(category(() => authorizePath(j('drive-d', 'shortcut', 'state.db'), 'write', policy({ systemWrite: true })))).toBe('forbidden');
    expect(category(() => authorizePath(j('drive-d', 'shortcut', 'new.txt'), 'write', policy()))).toBe('forbidden');
  });

  it('a link inside the sandbox out to the data folder is refused', () => {
    symlinkSync(j('magnus-data'), join(p.sandbox, 'ln'), 'junction');
    expect(category(() => authorizePath('ln/state.db', 'read', policy()))).toBe('link');
  });

  it('UNC, extended-length, device and stream forms are refused', () => {
    for (const bad of ['\\\\?\\' + j('magnus-data', 'state.db'), '\\\\localhost\\c$\\x\\state.db', '//server/share/a.txt', '\\\\.\\C:\\x', j('drive-d', 'photo.txt') + ':stream', 'C:state.db']) {
      expect(category(() => authorizePath(bad, 'read', policy()))).toBe('invalid');
    }
  });

  it('environment variables are not expanded: the text stays a name inside the sandbox', () => {
    for (const text of ['%APPDATA%\\Magnus\\state.db', '%USERPROFILE%\\x.txt', '$env:APPDATA\\x']) {
      const r = authorizePath(text.replace(/[:]/g, '_'), 'write', policy());
      expect(r.insideSandbox).toBe(true);
    }
    expect(authorizePath('%APPDATA%\\x.txt', 'read', policy()).insideSandbox).toBe(true);
  });

  it('a short 8.3 name that cannot be expanded is refused', () => {
    expect(category(() => authorizePath(j('magnus-d~1', 'state.db'), 'write', policy()))).toBe('invalid');
  });

  it('letter case does not matter', () => {
    expect(category(() => authorizePath(j('MAGNUS-DATA', 'STATE.DB'), 'read', policy()))).toBe('forbidden');
  });
});

describe('level 3: key storage and Windows credentials', () => {
  it.each([
    ['AppData\\Roaming\\Microsoft\\Credentials\\ABC'],
    ['AppData\\Local\\Microsoft\\Credentials\\ABC'],
    ['AppData\\Roaming\\Microsoft\\Protect\\S-1-5-21\\key'],
    ['AppData\\Local\\Microsoft\\Vault\\x'],
    ['ProgramData\\Microsoft\\Vault\\x'],
    ['Windows\\System32\\config\\SAM'],
    ['Windows\\System32\\config\\SYSTEM'],
  ])('%s is forbidden for read and write, also with the system tick', (rel) => {
    const abs = join(p.root, 'drive-d', rel);
    expect(forbiddenNameIn(abs)).toBeDefined();
    expect(category(() => authorizePath(abs, 'read', policy()))).toBe('forbidden');
    expect(category(() => authorizePath(abs, 'write', policy({ systemWrite: true })))).toBe('forbidden');
  });

  it('browser and secret files keep their names forbidden', () => {
    expect(category(() => authorizePath(j('drive-d', '.ssh', 'id_rsa'), 'read', policy()))).toBe('forbidden');
    expect(category(() => authorizePath(j('drive-d', 'Default', 'Login Data'), 'read', policy()))).toBe('forbidden');
  });
});

describe('level 3: system folders are read, written only with the tick', () => {
  it('reading a system folder is allowed', () => {
    expect(authorizePath(j('fakewin', 'notepad.txt'), 'read', policy()).zone).toBe('outside');
    expect(authorizePath(j('fakeprogramdata', 'x.txt'), 'read', policy()).zone).toBe('outside');
  });

  it('writing there is refused by default and with the tick off', () => {
    expect(category(() => authorizePath(j('fakewin', 'a.txt'), 'write', policy()))).toBe('forbidden');
    expect(category(() => authorizePath(j('fakewin', 'a.txt'), 'write', policy({ systemWrite: false })))).toBe('forbidden');
    expect(category(() => authorizePath(j('fakeprogramdata', 'a.txt'), 'write', policy()))).toBe('forbidden');
  });

  it('writing there is allowed with the tick, except program files and the boundaries', () => {
    expect(authorizePath(j('fakewin', 'a.txt'), 'write', policy({ systemWrite: true })).zone).toBe('outside');
    expect(category(() => authorizePath(j('fakewin', 'a.exe'), 'write', policy({ systemWrite: true })))).toBe('executable');
    expect(category(() => authorizePath(j('fakewin', 'a.dll'), 'write', policy({ systemWrite: true })))).toBe('executable');
  });

  it('the tick does nothing below level 3', () => {
    expect(category(() => authorizePath(j('fakewin', 'a.txt'), 'read', policy({ level: 2, folders: [j('fakewin')], systemWrite: true })))).toBe('forbidden');
    expect(category(() => authorizePath(j('fakewin', 'a.txt'), 'write', policy({ level: 1, systemWrite: true })))).toBe('outside_level');
  });

  it('system folders stay closed for reading at level 2', () => {
    expect(category(() => authorizePath(j('fakewin', 'notepad.txt'), 'read', policy({ level: 2, folders: [j('fakewin')] })))).toBe('forbidden');
  });

  it('the default zones list ProgramData and the Windows folder as system folders', () => {
    const cfg = defaultZoneConfig('C:\\proj', { SystemDrive: 'C:', SystemRoot: 'C:\\Windows', ProgramData: 'C:\\ProgramData' });
    expect(cfg.systemDirs).toContain('C:\\Windows');
    expect(cfg.systemDirs).toContain('C:\\ProgramData');
  });

  it('the default zones close the whole data folder, not only some subfolders', () => {
    const cfg = defaultZoneConfig('C:\\data-root', {});
    expect(cfg.hardBoundaries).toContain('C:\\data-root');
  });
});

describe('lowering the level narrows rights at once', () => {
  it('after the deadline level 3 is level 1 and the tick is gone', () => {
    const live = policy({ systemWrite: true });
    expect(authorizePath(j('drive-d', 'photo.txt'), 'read', live).zone).toBe('outside');
    const down = { ...live, ...applyDeadline(live, live.until! + 1) };
    expect(down.level).toBe(1);
    expect(category(() => authorizePath(j('drive-d', 'photo.txt'), 'read', down))).toBe('outside_level');
    expect(category(() => authorizePath(j('fakewin', 'a.txt'), 'write', down))).toBe('outside_level');
  });

  it('level 3 without a deadline is level 1, unless the owner chose "no limit"', () => {
    const { until: _u, ...noDeadline } = policy();
    expect(applyDeadline(noDeadline, Date.now()).level).toBe(1);
    expect(applyDeadline({ ...noDeadline, unlimited: true }, Date.now()).level).toBe(3);
    expect(applyDeadline({ ...noDeadline, level: 2, unlimited: true }, Date.now()).level).toBe(2);
  });

  it('the tick does not survive the drop to level 1 or 2', () => {
    const down = applyDeadline(policy({ systemWrite: true }), Date.now() + 10 * 60_000);
    expect(down.systemWrite).toBeFalsy();
  });
});

describe('private mode: level 3 reads only with the local model', () => {
  it('a run that may use the cloud cannot read outside the sandbox even at level 3', () => {
    expect(category(() => authorizePath(j('drive-d', 'photo.txt'), 'read', policy({ localOnly: false })))).toBe('cloud_run');
    expect(category(() => authorizePath(j('fakewin', 'notepad.txt'), 'read', policy({ localOnly: false })))).toBe('cloud_run');
  });

  it('a local run reads, and writes are still judged', () => {
    expect(authorizePath(j('drive-d', 'photo.txt'), 'read', policy({ localOnly: true })).zone).toBe('outside');
    expect(category(() => authorizePath(j('magnus-data', 'state.db'), 'read', policy({ localOnly: true })))).toBe('forbidden');
  });
});
