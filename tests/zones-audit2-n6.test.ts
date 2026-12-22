import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { defaultZoneConfig, judgePath, type ZoneConfig } from '../src/security/zones.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

// Audit 2, N6: what is left of the forbidden list (M2): tool configs that start programs or hold tokens, more
// executable extensions, secret files by name, the whole project folder for writing.

let p: TmpProject;
/** A folder outside the project (the project folder has its own rule, tested at the end). */
let other: string;
beforeEach(() => {
  p = makeTmpProject();
  other = realpathSync(mkdtempSync(join(tmpdir(), 'magnus-other-')));
});
afterEach(() => {
  p.cleanup();
  rmSync(other, { recursive: true, force: true });
});

const cfg = (): ZoneConfig => ({ ...defaultZoneConfig(p.root, { USERPROFILE: join(p.root, 'home', 'user') }), sandbox: p.sandbox });
const refused = (input: string, mode: 'read' | 'write') => {
  try {
    judgePath(input, mode, cfg());
  } catch {
    return true;
  }
  return false;
};

describe('tool configs: refused for writing outside the sandbox', () => {
  const out = (...parts: string[]) => join(other, ...parts);
  const names = [
    ['.mcp.json'],
    ['claude_desktop_config.json'],
    ['Claude', 'claude_desktop_config.json'],
    ['Code', 'User', 'tasks.json'],
    ['Code', 'User', 'settings.json'],
    ['.cursor', 'mcp.json'],
    ['.cursorrules'],
    ['.gemini', 'settings.json'],
    ['GEMINI.md'],
    ['.yarnrc.yml'],
    ['Directory.Build.props'],
    ['Directory.Build.targets'],
    ['.gitignore'],
    ['.gitattributes'],
  ];
  for (const parts of names) {
    it(parts.join('/'), () => expect(refused(out(...parts), 'write')).toBe(true));
  }
  it('the same names inside the sandbox are not refused by this layer', () => {
    expect(refused(join(p.sandbox, 'Directory.Build.props'), 'write')).toBe(false);
  });
});

describe('more executable extensions', () => {
  for (const ext of ['.sh', '.ahk', '.html', '.htm', '.psc1', '.pyd', '.settingcontent-ms', '.library-ms']) {
    it(ext, () => {
      expect(refused(join(other, `a${ext}`), 'write')).toBe(true);
      expect(refused(join(other, ext), 'write')).toBe(true);
    });
  }
  it('a plain text file is still fine', () => expect(refused(join(other, 'a.txt'), 'write')).toBe(false));
});

describe('secret files by name: refused for reading too', () => {
  const names = ['credentials.json', 'secrets.json', 'terraform.tfstate', '.terraformrc', '.vault-token', 'store.jks', 'a.keystore', 'client.ovpn', 'known_hosts', '.mcp.json', 'claude_desktop_config.json'];
  for (const n of names) it(n, () => expect(refused(join(other, n), 'read')).toBe(true));
  it('a normal note is fine', () => expect(refused(join(other, 'notes.txt'), 'read')).toBe(false));
});

describe('the project folder', () => {
  it('nothing in it is written except the sandbox (.gitignore, docs, .mastra, CLAUDE.md of a subfolder)', () => {
    for (const rel of ['.gitignore', 'docs/ARCHITECTURE.md', '.mastra/x.db', 'notes.txt']) expect(refused(join(p.root, rel), 'write')).toBe(true);
    expect(refused(join(p.sandbox, 'ok.txt'), 'write')).toBe(false);
  });
  it('docs stay readable (they are public), .mastra is not readable', () => {
    expect(refused(join(p.root, 'docs', 'ARCHITECTURE.md'), 'read')).toBe(false);
    expect(refused(join(p.root, '.mastra', 'x.db'), 'read')).toBe(true);
  });
});
