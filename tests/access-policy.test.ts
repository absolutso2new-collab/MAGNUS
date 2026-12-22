import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AccessDeniedError, GENERIC_DENIAL, authorizePath, type AccessPolicy } from '../src/security/access-policy.js';
import { listDirOp, readFileOp, writeFileOp, type FileOpsContext } from '../src/security/file-ops.js';
import { PathGuardError } from '../src/security/path-guard.js';
import type { ZoneConfig } from '../src/security/zones.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

let p: TmpProject;
const j = (...parts: string[]) => join(p.root, ...parts);

function zones(): ZoneConfig {
  return { sandbox: p.sandbox, protectedPaths: [j('data'), j('logs'), j('src')], systemDirs: [j('fakewin')] };
}
function policy(over: Partial<AccessPolicy> = {}): AccessPolicy {
  return { level: 1, folders: [], localOnly: true, zones: zones(), docsRoots: [p.docs], ...over };
}
function denial(fn: () => unknown): AccessDeniedError {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(AccessDeniedError);
    return e as AccessDeniedError;
  }
  return expect.unreachable('expected a denial');
}

beforeEach(() => {
  p = makeTmpProject();
  for (const d of ['chosen', 'other', 'data', 'fakewin']) mkdirSync(j(d), { recursive: true });
  writeFileSync(j('chosen', 'a.txt'), 'chosen-a');
  writeFileSync(j('other', 'b.txt'), 'other-b');
  writeFileSync(j('data', 'state.db'), 'STATE');
});
afterEach(() => p.cleanup());

describe('authorizePath: level 1 behaves as before', () => {
  it('sandbox and docs are readable, only the sandbox is writable', () => {
    writeFileSync(join(p.sandbox, 'a.txt'), 'x');
    expect(authorizePath('a.txt', 'read', policy()).real).toBe(join(p.sandbox, 'a.txt'));
    expect(authorizePath(join(p.docs, 'readme.md'), 'read', policy()).zone).toBe('docs');
    expect(authorizePath('new/dir/f.txt', 'write', policy()).insideSandbox).toBe(true);
    expect(denial(() => authorizePath(join(p.docs, 'readme.md'), 'write', policy())).category).toBe('outside_level');
  });

  it('everything else is refused, also in a cloud run (docs stay readable there)', () => {
    expect(denial(() => authorizePath(j('chosen', 'a.txt'), 'read', policy())).category).toBe('outside_level');
    expect(denial(() => authorizePath('../outside/secret.txt', 'read', policy())).category).toBe('invalid');
    expect(authorizePath(join(p.docs, 'readme.md'), 'read', policy({ localOnly: false })).real).toBe(join(p.docs, 'readme.md'));
  });

  it('a junction in the sandbox is refused, even one that stays inside', () => {
    mkdirSync(join(p.sandbox, 'real'));
    symlinkSync(join(p.sandbox, 'real'), join(p.sandbox, 'ln'), 'junction');
    expect(denial(() => authorizePath('ln/f.txt', 'write', policy({ level: 3 }))).category).toBe('link');
    symlinkSync(p.outside, join(p.sandbox, 'jump'), 'junction');
    expect(denial(() => authorizePath('jump/secret.txt', 'read', policy({ level: 2, folders: [p.outside] }))).category).toBe('link');
  });
});

describe('authorizePath: level 2 (chosen folders)', () => {
  const l2 = () => policy({ level: 2, folders: [j('chosen')] });

  it('reads and writes inside a chosen folder, nowhere else', () => {
    expect(authorizePath(j('chosen', 'a.txt'), 'read', l2()).real).toBe(j('chosen', 'a.txt'));
    const w = authorizePath(j('chosen', 'new', 'f.txt'), 'write', l2());
    expect(w.real).toBe(j('chosen', 'new', 'f.txt'));
    expect(w.insideSandbox).toBe(false);
    expect(denial(() => authorizePath(j('other', 'b.txt'), 'read', l2())).category).toBe('outside_level');
    expect(denial(() => authorizePath(j('other', 'b.txt'), 'write', l2())).category).toBe('outside_level');
  });

  it('a junction from the chosen folder to the outside is refused (read, list and write)', () => {
    symlinkSync(j('other'), j('chosen', 'out'), 'junction');
    expect(denial(() => authorizePath(j('chosen', 'out', 'b.txt'), 'read', l2())).category).toBe('outside_level');
    expect(denial(() => authorizePath(j('chosen', 'out'), 'read', l2())).category).toBe('outside_level');
    expect(denial(() => authorizePath(j('chosen', 'out', 'new.txt'), 'write', l2())).category).toBe('outside_level');
  });

  it('a junction onto a forbidden folder is refused as forbidden', () => {
    symlinkSync(j('data'), j('chosen', 'to-data'), 'junction');
    expect(denial(() => authorizePath(j('chosen', 'to-data', 'state.db'), 'read', l2())).category).toBe('forbidden');
    expect(denial(() => authorizePath(j('chosen', 'to-data', 'state.db'), 'write', l2())).category).toBe('forbidden');
  });

  it('a junction inside the chosen folder that stays inside is judged by the real path and allowed', () => {
    mkdirSync(j('chosen', 'real'));
    writeFileSync(j('chosen', 'real', 'x.txt'), 'x');
    symlinkSync(j('chosen', 'real'), j('chosen', 'ln'), 'junction');
    expect(authorizePath(j('chosen', 'ln', 'x.txt'), 'read', l2()).real).toBe(j('chosen', 'real', 'x.txt'));
  });

  it('a junction from the chosen folder into the sandbox is refused', () => {
    symlinkSync(p.sandbox, j('chosen', 'sb'), 'junction');
    expect(denial(() => authorizePath(j('chosen', 'sb', 'f.txt'), 'write', l2())).category).toBe('link');
  });

  it('executables and the autostart folder are never written outside the sandbox', () => {
    expect(denial(() => authorizePath(j('chosen', 'run.bat'), 'write', l2())).category).toBe('executable');
    mkdirSync(j('chosen', 'Start Menu', 'Programs', 'Startup'), { recursive: true });
    expect(denial(() => authorizePath(j('chosen', 'Start Menu', 'Programs', 'Startup', 'x.txt'), 'write', l2())).category).toBe('autostart');
    expect(authorizePath(join(p.sandbox, 'run.bat'), 'write', l2()).insideSandbox).toBe(true); // unchanged inside the sandbox
  });
});

describe('authorizePath: level 3 (whole disk except the forbidden list)', () => {
  const l3 = () => policy({ level: 3 });
  it('reaches any folder but never the forbidden ones', () => {
    expect(authorizePath(j('other', 'b.txt'), 'read', l3()).real).toBe(j('other', 'b.txt'));
    expect(authorizePath(j('other', 'new.txt'), 'write', l3()).real).toBe(j('other', 'new.txt'));
    expect(denial(() => authorizePath(j('data', 'state.db'), 'read', l3())).category).toBe('forbidden');
    expect(denial(() => authorizePath(j('other', '.env'), 'read', l3())).category).toBe('forbidden');
    expect(denial(() => authorizePath(j('fakewin', 'x.txt'), 'write', l3())).category).toBe('forbidden');
  });
});

describe('authorizePath: reading outside the sandbox only in a run that starts on Ollama', () => {
  it('a cloud run is refused with the "Private" request, before the file system is looked at', () => {
    const e = denial(() => authorizePath(j('chosen', 'a.txt'), 'read', policy({ level: 2, folders: [j('chosen')], localOnly: false })));
    expect(e.category).toBe('cloud_run');
    expect(e.message).toMatch(/Private|Приватно/);
    // the same text for a file that is forbidden or does not exist: nothing is revealed
    const same = (path: string) => denial(() => authorizePath(path, 'read', policy({ level: 3, localOnly: false }))).message;
    expect(same(j('data', 'state.db'))).toBe(e.message);
    expect(same(j('nothing', 'here.txt'))).toBe(e.message);
  });

  it('writing outside the sandbox does not depend on the run being local (the owner approves it)', () => {
    expect(authorizePath(j('chosen', 'n.txt'), 'write', policy({ level: 2, folders: [j('chosen')], localOnly: false })).real).toBe(j('chosen', 'n.txt'));
  });
});

describe('the text the model gets', () => {
  it('is one general text for every other refusal, with no hint about what exists', () => {
    const texts = new Set([
      denial(() => authorizePath(j('data', 'state.db'), 'read', policy({ level: 3 }))).message, // exists, forbidden
      denial(() => authorizePath(j('data', 'missing.db'), 'read', policy({ level: 3 }))).message, // does not exist, forbidden
      denial(() => authorizePath(j('other', 'b.txt'), 'read', policy({ level: 2, folders: [j('chosen')] }))).message, // exists, outside
      denial(() => authorizePath(j('other', 'nope.txt'), 'read', policy({ level: 2, folders: [j('chosen')] }))).message, // missing, outside
      denial(() => authorizePath('x:y', 'read', policy())).message,
    ]);
    expect([...texts]).toEqual([GENERIC_DENIAL]);
    expect(GENERIC_DENIAL).not.toMatch(/forbidden|exist|запрещ|существ/i);
  });

  it('keeps the real reason for the journal, and is still a PathGuardError', () => {
    const e = denial(() => authorizePath(j('data', 'state.db'), 'read', policy({ level: 3 })));
    expect(e).toBeInstanceOf(PathGuardError);
    expect(e.category).toBe('forbidden');
    expect(e.reason).toBe('forbidden');
  });
});

describe('file operations go through the policy', () => {
  let ctx: FileOpsContext;
  let tainted = 0;
  beforeEach(() => {
    tainted = 0;
    ctx = {
      readRoots: [p.sandbox, p.docs],
      writeRoot: p.sandbox,
      backupDir: p.backups,
      flags: { readFiles: true, writeFiles: true },
      now: () => new Date('2026-10-28T10:00:00Z'),
      zones: zones(),
      access: () => ({ level: 2, folders: [j('chosen')], localOnly: true }),
      onOutsideRead: () => void tainted++,
    };
  });

  it('read_file: a chosen folder works, and the run is reported as having touched outside data', async () => {
    expect((await readFileOp(ctx, { path: j('chosen', 'a.txt') })).content).toBe('chosen-a');
    expect(tainted).toBe(1);
    await expect(readFileOp(ctx, { path: j('other', 'b.txt') })).rejects.toBeInstanceOf(AccessDeniedError);
    expect(tainted).toBe(1); // a refusal marks nothing
  });

  it('reading the sandbox or docs does not taint the run', async () => {
    writeFileSync(join(p.sandbox, 's.txt'), 's');
    await readFileOp(ctx, { path: 's.txt' });
    await readFileOp(ctx, { path: join(p.docs, 'readme.md') });
    expect(tainted).toBe(0);
  });

  it('the policy is read at every call: a drop to level 1 is seen at once', async () => {
    let level: 1 | 2 = 2;
    ctx.access = () => ({ level, folders: [j('chosen')], localOnly: true });
    await readFileOp(ctx, { path: j('chosen', 'a.txt') });
    level = 1;
    await expect(readFileOp(ctx, { path: j('chosen', 'a.txt') })).rejects.toBeInstanceOf(AccessDeniedError);
  });

  it('list_dir: lists a chosen folder, hides forbidden and linked entries, refuses the rest', async () => {
    writeFileSync(j('chosen', '.env'), 'KEY=1');
    mkdirSync(j('chosen', 'sub'));
    symlinkSync(j('other'), j('chosen', 'out'), 'junction');
    const out = await listDirOp(ctx, { path: j('chosen') });
    expect(out.entries.map((e) => e.name).sort()).toEqual(['a.txt', 'sub']);
    expect(tainted).toBe(1);
    await expect(listDirOp(ctx, { path: j('other') })).rejects.toBeInstanceOf(AccessDeniedError);
  });

  it('list_dir in a cloud run is refused like read_file', async () => {
    ctx.access = () => ({ level: 2, folders: [j('chosen')], localOnly: false });
    await expect(listDirOp(ctx, { path: j('chosen') })).rejects.toMatchObject({ category: 'cloud_run' });
  });

  it('write_file: outside the sandbox needs the level and the Write switch; the real path is returned', async () => {
    const real = j('chosen', 'new.txt');
    const out = await writeFileOp(ctx, { path: real, content: 'hi' }, real);
    expect(out.path).toBe(real);
    expect(readFileSync(real, 'utf8')).toBe('hi');
    ctx.flags.writeFiles = false;
    await expect(writeFileOp(ctx, { path: real, content: 'no' }, real)).rejects.toThrow(/permission/i);
    ctx.flags.writeFiles = true;
    ctx.access = () => ({ level: 1, folders: [j('chosen')], localOnly: true });
    await expect(writeFileOp(ctx, { path: real, content: 'no' }, real)).rejects.toBeInstanceOf(AccessDeniedError);
    expect(readFileSync(real, 'utf8')).toBe('hi');
  });

  it('write_file: the real path is computed again, and a path swapped after the approval is refused', async () => {
    mkdirSync(j('chosen', 'sub'));
    const approved = j('chosen', 'sub', 'f.txt');
    // between the approval and the write the folder "sub" is replaced by a junction to another place inside the chosen folder
    mkdirSync(j('chosen', 'elsewhere'));
    const { rmSync } = await import('node:fs');
    rmSync(j('chosen', 'sub'), { recursive: true });
    symlinkSync(j('chosen', 'elsewhere'), j('chosen', 'sub'), 'junction');
    await expect(writeFileOp(ctx, { path: approved, content: 'x' }, approved)).rejects.toMatchObject({ category: 'path_changed' });
    expect(() => readFileSync(j('chosen', 'elsewhere', 'f.txt'))).toThrow();
  });

  it('write_file: a junction swapped to a forbidden folder after the approval is refused', async () => {
    mkdirSync(j('chosen', 'sub'));
    const approved = j('chosen', 'sub', 'f.txt');
    const { rmSync } = await import('node:fs');
    rmSync(j('chosen', 'sub'), { recursive: true });
    symlinkSync(j('data'), j('chosen', 'sub'), 'junction');
    await expect(writeFileOp(ctx, { path: approved, content: 'x' }, approved)).rejects.toBeInstanceOf(AccessDeniedError);
    expect(() => readFileSync(j('data', 'f.txt'))).toThrow();
  });
});
