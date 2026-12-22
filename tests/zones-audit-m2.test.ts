import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { judgePath, type ZoneConfig } from '../src/security/zones.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

// Audit M2: startup files, tool configs and secrets that were allowed on level 3 before.

let p: TmpProject;
let profile: string;
beforeEach(() => {
  p = makeTmpProject();
  profile = join(p.root, 'home', 'user');
  mkdirSync(profile, { recursive: true });
});
afterEach(() => p.cleanup());

const cfg = (): ZoneConfig => ({ sandbox: p.sandbox, protectedPaths: [], systemDirs: [], profileDir: profile });
const forbidden = (input: string, mode: 'read' | 'write') => {
  try {
    judgePath(input, mode, cfg());
  } catch {
    return true;
  }
  return false;
};

describe('every file and folder with a dot in the root of the profile is forbidden (read and write)', () => {
  for (const name of ['.bashrc', '.gitconfig', '.claude/settings.json', '.vscode/settings.json', '.config/x.txt', '.profile']) {
    it(name, () => {
      expect(forbidden(join(profile, name), 'write')).toBe(true);
      expect(forbidden(join(profile, name), 'read')).toBe(true);
    });
  }
  it('a dot deeper in the profile is not covered by this rule', () => {
    expect(forbidden(join(profile, 'Documents', '.notes.txt'), 'read')).toBe(false);
  });
  it('a normal file in the profile is fine', () => {
    expect(forbidden(join(profile, 'Documents', 'a.txt'), 'read')).toBe(false);
    expect(forbidden(join(profile, 'Documents', 'a.txt'), 'write')).toBe(false);
  });
  it('the sandbox stays usable even if it sits under a dot folder of the profile', () => {
    const inner = join(profile, '.magnus', 'sandbox');
    mkdirSync(inner, { recursive: true });
    const c: ZoneConfig = { sandbox: inner, protectedPaths: [], systemDirs: [], profileDir: profile };
    expect(() => judgePath('a.txt', 'write', c)).not.toThrow();
  });
});

describe('the named list from the audit, in any folder (read and write)', () => {
  const names = [
    'CLAUDE.md',
    'claude.md',
    '.claude/settings.json',
    '.claude/settings.local.json',
    '.vscode/tasks.json',
    'sitecustomize.py',
    'evil.pth',
    'PSReadLine/ConsoleHost_history.txt',
    'cert.pfx',
    'cert.p12',
    'key.ppk',
    'id_ed25519',
    'id_ed25519.pub',
    '.pypirc',
    '.envrc',
    '.env_local',
    'gh/hosts.yml',
    'Local State',
  ];
  for (const n of names) {
    it(n, () => {
      const f = join(p.outside, n);
      expect(forbidden(f, 'read')).toBe(true);
      expect(forbidden(f, 'write')).toBe(true);
    });
  }
  it('a similar harmless name is fine', () => {
    expect(forbidden(join(p.outside, 'notes.md'), 'read')).toBe(false);
    expect(forbidden(join(p.outside, '.claudex', 'a.txt'), 'read')).toBe(false);
    expect(forbidden(join(p.outside, 'settings.json'), 'read')).toBe(false);
  });
});

describe('files that start code are not written outside the sandbox', () => {
  for (const ext of ['.js', '.mjs', '.cjs', '.py', '.pyw', '.jar', '.psm1', '.psd1', '.ps1xml', '.xll', '.msc', '.wsh', '.ws', '.application', '.appref-ms', '.gadget', '.chm', '.theme', '.sct']) {
    it(ext, () => {
      expect(forbidden(join(p.outside, `a${ext}`), 'write')).toBe(true);
      expect(forbidden(join(p.outside, `a${ext.toUpperCase()}`), 'write')).toBe(true);
      expect(forbidden(join(p.outside, `a${ext}`), 'read')).toBe(false); // reading code is fine
    });
  }
  it('inside the sandbox they are written as before', () => {
    expect(forbidden(join(p.sandbox, 'script.js'), 'write')).toBe(false);
  });
  it('config folders of tools are not written outside the sandbox', () => {
    for (const d of ['.github', '.husky', '.idea', '.vscode', '.claude']) expect(forbidden(join(p.outside, d, 'x.txt'), 'write')).toBe(true);
  });
});

describe('project files that steer the toolchain', () => {
  it('the default zones protect them', async () => {
    const { defaultZoneConfig } = await import('../src/security/zones.js');
    const c = defaultZoneConfig(p.root, { USERPROFILE: profile });
    for (const f of ['package-lock.json', 'tsconfig.json', 'CLAUDE.md', '.claude/settings.local.json', '.vscode/tasks.json', '.github/workflows/x.yml']) {
      expect(() => judgePath(join(p.root, f), 'write', c)).toThrow();
    }
    expect(c.profileDir).toBe(profile);
  });
});
