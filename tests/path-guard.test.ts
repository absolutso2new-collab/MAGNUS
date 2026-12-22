import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PathGuardError, resolveSafePath } from '../src/security/path-guard.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

let p: TmpProject;
beforeEach(() => {
  p = makeTmpProject();
});
afterEach(() => p.cleanup());

const opts = () => ({ roots: [p.sandbox] });

describe('resolveSafePath: allowed', () => {
  it('relative path resolves inside the first root', () => {
    expect(resolveSafePath('notes/a.txt', opts())).toBe(join(p.sandbox, 'notes', 'a.txt'));
  });

  it('absolute path inside a root is allowed', () => {
    const target = join(p.sandbox, 'ok.txt');
    expect(resolveSafePath(target, opts())).toBe(target);
  });

  it('different letter case still points into the root (Windows is case-insensitive)', () => {
    if (process.platform !== 'win32') return;
    const upper = join(p.sandbox.toUpperCase(), 'ok.txt');
    expect(() => resolveSafePath(upper, opts())).not.toThrow();
  });
});

describe('resolveSafePath: escapes are rejected', () => {
  it.each([['..\\outside\\secret.txt'], ['../outside/secret.txt'], ['a/../../outside/secret.txt'], ['..'], ['a\\..\\..\\outside']])(
    'parent traversal: %s',
    (input) => {
      expect(() => resolveSafePath(input, opts())).toThrow(PathGuardError);
    },
  );

  it('absolute path outside the roots', () => {
    expect(() => resolveSafePath(join(p.outside, 'secret.txt'), opts())).toThrow(PathGuardError);
    expect(() => resolveSafePath('C:\\Windows\\System32\\drivers\\etc\\hosts', opts())).toThrow(PathGuardError);
  });

  it('sibling directory sharing the root name prefix ("sandbox-evil")', () => {
    const evil = p.sandbox + '-evil';
    mkdirSync(evil);
    expect(() => resolveSafePath(join(evil, 'x.txt'), opts())).toThrow(PathGuardError);
  });

  it('error carries a machine-readable reason', () => {
    try {
      resolveSafePath('../x', opts());
      expect.unreachable();
    } catch (e) {
      expect((e as PathGuardError).reason).toBe('outside_roots');
    }
  });
});

describe('resolveSafePath: Windows-specific tricks', () => {
  it.each(['CON', 'con.txt', 'NUL', 'nul.log', 'PRN', 'AUX', 'COM1', 'com9.txt', 'LPT1', 'lpt3.dat', 'sub/CON', 'CONIN$', 'CONOUT$'])(
    'reserved device name: %s',
    (name) => {
      expect(() => resolveSafePath(name, opts())).toThrow(PathGuardError);
    },
  );

  it.each(['a.txt.', 'a.txt ', 'dir./b.txt', 'dir /b.txt'])('trailing dot or space is stripped by Windows: %j', (name) => {
    expect(() => resolveSafePath(name, opts())).toThrow(PathGuardError);
  });

  it('alternate data streams (file.txt:hidden)', () => {
    expect(() => resolveSafePath('a.txt:hidden', opts())).toThrow(PathGuardError);
    expect(() => resolveSafePath('a.txt::$DATA', opts())).toThrow(PathGuardError);
  });

  it.each(['\\\\?\\C:\\Windows\\win.ini', '\\\\.\\C:\\x', '\\\\server\\share\\x.txt', '//server/share/x.txt'])(
    'device / extended / UNC path: %s',
    (input) => {
      expect(() => resolveSafePath(input, opts())).toThrow(PathGuardError);
    },
  );

  it('8.3 short names (PROGRA~1)', () => {
    expect(() => resolveSafePath('PROGRA~1/x.txt', opts())).toThrow(PathGuardError);
  });

  it('empty path and NUL byte', () => {
    expect(() => resolveSafePath('', opts())).toThrow(PathGuardError);
    expect(() => resolveSafePath('a\0b.txt', opts())).toThrow(PathGuardError);
  });

  it('wildcard / illegal characters', () => {
    for (const bad of ['a*.txt', 'a?.txt', 'a<b>.txt', 'a|b.txt', 'a"b.txt']) {
      expect(() => resolveSafePath(bad, opts())).toThrow(PathGuardError);
    }
  });
});

describe('resolveSafePath: junctions and symlinks', () => {
  it('junction inside the root pointing outside (existing file)', () => {
    symlinkSync(p.outside, join(p.sandbox, 'jump'), 'junction');
    expect(() => resolveSafePath('jump/secret.txt', opts())).toThrow(PathGuardError);
  });

  it('junction inside the root pointing outside (file does not exist yet: write case)', () => {
    symlinkSync(p.outside, join(p.sandbox, 'jump'), 'junction');
    expect(() => resolveSafePath('jump/new.txt', opts())).toThrow(PathGuardError);
  });

  it('any junction is refused, even one that points to a directory inside the root', () => {
    mkdirSync(join(p.sandbox, 'real'));
    symlinkSync(join(p.sandbox, 'real'), join(p.sandbox, 'alias'), 'junction');
    expect(() => resolveSafePath('alias/x.txt', opts())).toThrow(PathGuardError);
  });

  it('file symlink (skipped when Windows denies symlink creation)', (ctx) => {
    writeFileSync(join(p.outside, 'target.txt'), 'x');
    try {
      symlinkSync(join(p.outside, 'target.txt'), join(p.sandbox, 'link.txt'), 'file');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EPERM') return ctx.skip();
      throw e;
    }
    expect(() => resolveSafePath('link.txt', opts())).toThrow(PathGuardError);
  });
});
