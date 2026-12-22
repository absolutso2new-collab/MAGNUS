import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { judgePath, type ZoneConfig } from '../src/security/zones.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

// Audit 2, N5: a name that is only an extension (".bat") has an empty extname in Node, but Windows treats it as ".bat".

let p: TmpProject;
beforeEach(() => {
  p = makeTmpProject();
  mkdirSync(p.outside, { recursive: true });
});
afterEach(() => p.cleanup());

const cfg = (): ZoneConfig => ({ sandbox: p.sandbox, protectedPaths: [], systemDirs: [], profileDir: join(p.root, 'home', 'user') });
const refused = (input: string) => {
  try {
    judgePath(input, 'write', cfg());
  } catch {
    return true;
  }
  return false;
};

const EXTENSIONS = ['.js', '.mjs', '.cjs', '.py', '.pyw', '.jar', '.psm1', '.psd1', '.ps1xml', '.xll', '.msc', '.wsh', '.ws', '.application', '.appref-ms', '.gadget', '.chm', '.theme', '.sct', '.exe', '.bat', '.cmd', '.ps1', '.vbs', '.lnk', '.dll', '.msi', '.scr', '.com', '.jse', '.vbe', '.wsf', '.hta', '.reg', '.cpl', '.inf', '.scf', '.url', '.pif'];

describe('a name that is only an executable extension is refused outside the sandbox', () => {
  for (const ext of EXTENSIONS) {
    it(`${ext} as a whole name`, () => {
      expect(refused(join(p.outside, ext))).toBe(true);
      expect(refused(join(p.outside, ext.toUpperCase()))).toBe(true);
    });
  }
  it('the normal form and a harmless dotfile are unchanged', () => {
    expect(refused(join(p.outside, 'a.bat'))).toBe(true);
    expect(refused(join(p.outside, 'a.txt'))).toBe(false);
    expect(refused(join(p.outside, '.notes'))).toBe(false);
  });
  it('inside the sandbox the name stays writable (the sandbox is the agent\'s own place)', () => {
    expect(refused(join(p.sandbox, '.bat'))).toBe(false);
  });
});
