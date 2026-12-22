import { execFileSync } from 'node:child_process';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PathGuardError, type PathGuardReason } from '../src/security/path-guard.js';
import { defaultZoneConfig, judgePath, type ZoneConfig } from '../src/security/zones.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

let p: TmpProject;
beforeEach(() => {
  p = makeTmpProject();
});
afterEach(() => p.cleanup());

const j = (...parts: string[]) => join(p.root, ...parts);
const cfg = (): ZoneConfig => ({
  sandbox: p.sandbox,
  protectedPaths: [j('data'), j('logs'), j('src'), j('node_modules'), j('package.json')],
  systemDirs: [j('fakewin'), j('fakepf')],
});

function reasonOf(fn: () => unknown): PathGuardReason {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(PathGuardError);
    return (e as PathGuardError).reason;
  }
  return expect.unreachable('expected a PathGuardError');
}
const readReason = (input: string) => reasonOf(() => judgePath(input, 'read', cfg()));
const writeReason = (input: string) => reasonOf(() => judgePath(input, 'write', cfg()));

describe('judgePath: allowed paths and result shape', () => {
  it('an ordinary file outside the sandbox is fine at zone level (levels decide the rest)', () => {
    const r = judgePath(j('outside', 'secret.txt'), 'read', cfg());
    expect(r.real).toBe(j('outside', 'secret.txt'));
    expect(r.insideSandbox).toBe(false);
  });

  it('a file in the sandbox is marked inside', () => {
    writeFileSync(j('sandbox', 'a.txt'), 'x');
    expect(judgePath(j('sandbox', 'a.txt'), 'write', cfg()).insideSandbox).toBe(true);
  });

  it('a file that does not exist yet (write case) is judged by its nearest existing parent', () => {
    const r = judgePath(j('outside', 'new', 'deeper', 'a.txt'), 'write', cfg());
    expect(r.real).toBe(j('outside', 'new', 'deeper', 'a.txt'));
  });

  it('relative paths start at base', () => {
    const r = judgePath('secret.txt', 'read', cfg(), p.outside);
    expect(r.real).toBe(j('outside', 'secret.txt'));
  });

  it('names that only look like forbidden ones are allowed', () => {
    for (const name of ['mykey.txt', 'keyboard.txt', 'monkey', 'cookies.txt', 'mid_rsa', 'envfile', 'penv', 'data-old/x.txt', 'sshnotes.txt', 'my.git/x', '.gitignore', 'logs2/x']) {
      expect(() => judgePath(j('outside', name), 'read', cfg()), name).not.toThrow();
    }
  });

  it('Credentials / Protect / Vault are forbidden only under "Microsoft"', () => {
    for (const rel of ['AppData/credentials/x.txt', 'Protect/x.txt', 'vault/x.txt', 'Microsoft/Office/x.txt']) {
      expect(() => judgePath(j('outside', rel), 'read', cfg()), rel).not.toThrow();
    }
  });

  it('a folder called Startup elsewhere is not the autostart folder', () => {
    for (const rel of ['foo/bar/startup/x.txt', 'Programs/Startup/x.txt', 'Start Menu/Startup/x.txt']) {
      expect(() => judgePath(j('outside', rel), 'write', cfg()), rel).not.toThrow();
    }
  });

  it('.docker files other than config.json are allowed', () => {
    expect(() => judgePath(j('outside', '.docker', 'daemon.json'), 'read', cfg())).not.toThrow();
  });
});

describe('judgePath: forbidden folders', () => {
  it.each(['data', 'data/state.db', 'logs/actions.jsonl', 'src/app/main/index.ts', 'node_modules/x/y.js', 'package.json'])('app folder or file: %s', (rel) => {
    expect(readReason(j(rel))).toBe('forbidden');
    expect(writeReason(j(rel))).toBe('forbidden');
  });

  it('a protected folder is judged without case sensitivity (Windows)', () => {
    if (process.platform !== 'win32') return;
    expect(readReason(j('DATA', 'state.db'))).toBe('forbidden');
    expect(readReason(j('Logs'))).toBe('forbidden');
  });

  it('the folder itself and everything below it, but not a sibling with the same prefix', () => {
    expect(readReason(j('data'))).toBe('forbidden');
    expect(() => judgePath(j('data-old', 'x.txt'), 'read', cfg())).not.toThrow();
    expect(() => judgePath(j('datax'), 'read', cfg())).not.toThrow();
  });

  it.each(['fakewin/system32/config/SAM', 'fakewin', 'fakepf/app/x.dll'])('system folder: %s', (rel) => {
    expect(readReason(j(rel))).toBe('forbidden');
  });

  it.each(['.git', '.git/config', 'proj/.git/HEAD', 'proj/.GIT/HEAD'])('.git anywhere: %s', (rel) => {
    expect(readReason(j('outside', rel))).toBe('forbidden');
  });
});

describe('judgePath: forbidden names (any folder, any case)', () => {
  it.each([
    '.ssh/id_ed25519',
    '.ssh',
    '.SSH/known_hosts',
    '.gnupg/pubring.kbx',
    '.aws/credentials',
    '.azure/accessTokens.json',
    '.kube/config',
    '.docker/config.json',
    '.DOCKER/CONFIG.JSON',
    '.npmrc',
    'home/.NPMRC',
    '.git-credentials',
    '.netrc',
    '.env',
    '.env.local',
    '.env.production',
    'vault.kdbx',
    'VAULT.KDBX',
    'cert.pem',
    'tls.key',
    'KEY.KEY',
    'id_rsa',
    'id_rsa.pub',
    'id_rsa_backup',
    'Login Data',
    'Default/Cookies',
    'Default/Web Data',
    'logins.json',
    'key4.db',
    'cookies.sqlite',
    'wallet.dat',
  ])('%s', (rel) => {
    expect(readReason(j('outside', rel))).toBe('forbidden');
    expect(writeReason(j('outside', rel))).toBe('forbidden');
  });

  it.each(['AppData/Roaming/Microsoft/Credentials/ABC', 'AppData/Roaming/Microsoft/Protect/S-1-5/key', 'AppData/Local/Microsoft/Vault/x', 'appdata/local/MICROSOFT/credentials/x'])(
    'Windows credential store: %s',
    (rel) => {
      expect(readReason(j('outside', rel))).toBe('forbidden');
    },
  );
});

describe('judgePath: links are judged by the real path', () => {
  it('a junction with an innocent name that leads into a forbidden folder', () => {
    mkdirSync(j('outside', '.ssh'), { recursive: true });
    symlinkSync(j('outside', '.ssh'), j('outside', 'innocent'), 'junction');
    expect(readReason(j('outside', 'innocent', 'id_ed25519'))).toBe('forbidden');
    expect(writeReason(j('outside', 'innocent', 'new.txt'))).toBe('forbidden');
  });

  it('a junction into the protected app folder', () => {
    mkdirSync(j('data'), { recursive: true });
    symlinkSync(j('data'), j('outside', 'alias'), 'junction');
    expect(readReason(j('outside', 'alias', 'state.db'))).toBe('forbidden');
  });

  it('a junction to a normal folder is expanded: real is the target', () => {
    mkdirSync(j('outside', 'target'), { recursive: true });
    symlinkSync(j('outside', 'target'), j('outside', 'ok'), 'junction');
    const r = judgePath(j('outside', 'ok', 'a.txt'), 'read', cfg());
    expect(r.real).toBe(j('outside', 'target', 'a.txt'));
    expect(r.lexical).toBe(j('outside', 'ok', 'a.txt'));
  });

  it('a junction from outside into the sandbox is reported as inside (the sandbox rule on links is applied by the caller)', () => {
    symlinkSync(p.sandbox, j('outside', 'tosand'), 'junction');
    expect(judgePath(j('outside', 'tosand', 'a.txt'), 'read', cfg()).insideSandbox).toBe(true);
  });

  it('a junction named like a forbidden folder is refused even when it points to a harmless one', () => {
    mkdirSync(j('outside', 'harmless'), { recursive: true });
    symlinkSync(j('outside', 'harmless'), j('outside', '.ssh'), 'junction');
    expect(readReason(j('outside', '.ssh', 'a.txt'))).toBe('forbidden');
  });

  it('a protected folder that is itself a junction: its real target is forbidden too', () => {
    mkdirSync(j('real-data'), { recursive: true });
    symlinkSync(j('real-data'), j('data'), 'junction');
    expect(readReason(j('real-data', 'state.db'))).toBe('forbidden');
    expect(readReason(j('data', 'state.db'))).toBe('forbidden');
  });

  it('the executable rule looks at both names of a link (written name and real name)', () => {
    mkdirSync(j('outside', 'real.exe'), { recursive: true });
    symlinkSync(j('outside', 'real.exe'), j('outside', 'plain'), 'junction'); // real name ends in .exe
    expect(writeReason(j('outside', 'plain'))).toBe('executable');
    mkdirSync(j('outside', 'plain-target'), { recursive: true });
    symlinkSync(j('outside', 'plain-target'), j('outside', 'link.exe'), 'junction'); // written name ends in .exe
    expect(writeReason(j('outside', 'link.exe'))).toBe('executable');
  });

  it('the autostart rule looks at the real folder behind a junction', () => {
    const startup = j('outside', 'AppData', 'Roaming', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
    mkdirSync(startup, { recursive: true });
    symlinkSync(startup, j('outside', 'shortcut'), 'junction');
    expect(writeReason(j('outside', 'shortcut', 'a.txt'))).toBe('autostart');
  });

  it('a file symlink named .txt that points to an executable (skipped when Windows denies symlinks)', (ctx) => {
    writeFileSync(j('outside', 'tool.exe'), 'MZ');
    try {
      symlinkSync(j('outside', 'tool.exe'), j('outside', 'harmless.txt'), 'file');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EPERM') return ctx.skip();
      throw e;
    }
    expect(writeReason(j('outside', 'harmless.txt'))).toBe('executable');
  });
});

describe('judgePath: Windows tricks are rejected before anything else', () => {
  it.each(['a.txt:hidden', 'a.txt::$DATA', '\\\\?\\C:\\Windows\\win.ini', '\\\\.\\C:\\x', '\\\\server\\share\\x.txt', '//server/share/x.txt', 'C:foo', 'a.txt.', 'a.txt '])(
    'invalid: %j',
    (input) => {
      expect(readReason(input)).toBe('invalid');
    },
  );

  it.each(['CON', 'outside/nul.txt', 'outside/COM1', 'outside/sub/PRN'])('device name: %s', (rel) => {
    expect(readReason(rel.includes('/') ? j(rel) : rel)).toBe('reserved_name');
  });

  it('empty path and NUL byte', () => {
    expect(readReason('')).toBe('invalid');
    expect(readReason('a\0b')).toBe('invalid');
  });

  it('a ".." segment is refused even when the result would stay inside', () => {
    expect(readReason(`${p.outside}\\a\\..\\secret.txt`)).toBe('outside_roots'); // join() would fold the ".." away
    expect(readReason('..\\x')).toBe('outside_roots');
  });

  it('a nonexistent tail that looks like an 8.3 short name is refused (it cannot be expanded)', () => {
    expect(readReason(j('outside', 'PROGRA~1', 'x.txt'))).toBe('invalid');
  });

  it('an existing short name is expanded to the long one and judged (forbidden folder via its 8.3 alias)', () => {
    if (process.platform !== 'win32') return;
    const longDir = j('data-private-folder-with-long-name');
    mkdirSync(longDir);
    let short = '';
    try {
      short = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(New-Object -ComObject Scripting.FileSystemObject).GetFolder('${longDir}').ShortPath`], { encoding: 'utf8' }).trim();
    } catch {
      return; // no PowerShell: cannot build the alias
    }
    if (!short.includes('~')) return; // 8.3 names are switched off on this volume
    const config: ZoneConfig = { ...cfg(), protectedPaths: [longDir] };
    expect(reasonOf(() => judgePath(join(short, 'x.txt'), 'read', config))).toBe('forbidden');
  });
});

describe('judgePath: writing outside the sandbox', () => {
  const EXT = ['exe', 'bat', 'cmd', 'ps1', 'vbs', 'lnk', 'dll', 'msi', 'scr', 'com', 'jse', 'vbe', 'wsf', 'hta', 'reg', 'cpl', 'inf', 'scf', 'url', 'pif'];

  it.each(EXT)('.%s is refused', (ext) => {
    expect(writeReason(j('outside', `run.${ext}`))).toBe('executable');
  });

  it('the extension is judged without case and only on the last name', () => {
    expect(writeReason(j('outside', 'RUN.EXE'))).toBe('executable');
    expect(writeReason(j('outside', 'Run.Ps1'))).toBe('executable');
    expect(() => judgePath(j('outside', 'run.exe.txt'), 'write', cfg())).not.toThrow();
    expect(() => judgePath(j('outside', 'dir.exe', 'a.txt'), 'write', cfg())).not.toThrow();
    expect(() => judgePath(j('outside', 'exe'), 'write', cfg())).not.toThrow();
  });

  it('reading an executable is allowed (only creating one is dangerous)', () => {
    expect(() => judgePath(j('outside', 'run.exe'), 'read', cfg())).not.toThrow();
  });

  it('inside the sandbox executables are allowed (the old rule: sandbox is the only writable place)', () => {
    expect(() => judgePath(j('sandbox', 'run.bat'), 'write', cfg())).not.toThrow();
  });

  it.each([
    'AppData/Roaming/Microsoft/Windows/Start Menu/Programs/Startup/note.txt',
    'ProgramData/Microsoft/Windows/Start Menu/Programs/StartUp/note.txt',
    'appdata/roaming/microsoft/windows/start menu/programs/startup',
  ])('autostart folder: %s', (rel) => {
    expect(writeReason(j('outside', rel))).toBe('autostart');
  });

  it('other Start Menu folders are fine; reading the autostart folder is fine', () => {
    expect(() => judgePath(j('outside', 'AppData/Roaming/Microsoft/Windows/Start Menu/Programs/Games/note.txt'), 'write', cfg())).not.toThrow();
    expect(() => judgePath(j('outside', 'AppData/Roaming/Microsoft/Windows/Start Menu/Programs/Startup/note.txt'), 'read', cfg())).not.toThrow();
  });

  it('forbidden wins over the writing rules (reason stays "forbidden")', () => {
    expect(writeReason(j('outside', '.ssh', 'run.exe'))).toBe('forbidden');
  });
});

describe('defaultZoneConfig', () => {
  const env = { SystemRoot: 'C:\\Windows', SystemDrive: 'C:', ProgramFiles: 'C:\\Program Files', 'ProgramFiles(x86)': 'C:\\Program Files (x86)', ProgramW6432: 'C:\\Program Files' };

  it('protects the code and state folders of the project, keeps sandbox and docs open', () => {
    const c = defaultZoneConfig(p.root, env);
    expect(c.sandbox).toBe(p.sandbox);
    for (const rel of ['data', 'logs', 'src', 'scripts', 'tests', 'out', 'node_modules', 'assets', 'package.json', 'vitest.config.ts', 'electron.vite.config.ts']) {
      expect(c.protectedPaths, rel).toContain(j(rel));
    }
    expect(c.protectedPaths).not.toContain(p.sandbox);
    expect(c.protectedPaths).not.toContain(p.docs);
    expect(() => judgePath(j('docs', 'readme.md'), 'read', c)).not.toThrow();
    expect(() => judgePath(j('sandbox', 'a.txt'), 'write', c)).not.toThrow();
  });

  it('lists the system folders from the environment', () => {
    const c = defaultZoneConfig(p.root, env);
    for (const d of ['C:\\Windows', 'C:\\Program Files', 'C:\\Program Files (x86)', 'C:\\$Recycle.Bin', 'C:\\System Volume Information']) {
      expect(c.systemDirs.map((s) => s.toLowerCase())).toContain(d.toLowerCase());
    }
  });

  it('an empty environment still gives a safe default (Windows and Program Files)', () => {
    const c = defaultZoneConfig(p.root, {});
    expect(c.systemDirs.length).toBeGreaterThan(0);
    expect(c.systemDirs.some((s) => /windows$/i.test(s))).toBe(true);
  });
});
