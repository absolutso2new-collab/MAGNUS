import { existsSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readFileOp, writeFileOp, type FileOpsContext } from '../src/security/file-ops.js';
import { PathGuardError } from '../src/security/path-guard.js';
import { PermissionDeniedError } from '../src/security/permissions.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

let p: TmpProject;
let ctx: FileOpsContext;

beforeEach(() => {
  p = makeTmpProject();
  ctx = {
    readRoots: [p.sandbox, p.docs],
    writeRoot: p.sandbox,
    backupDir: p.backups,
    flags: { readFiles: true, writeFiles: true },
    now: () => new Date('2026-10-27T12:00:00Z'),
  };
});
afterEach(() => p.cleanup());

describe('read_file', () => {
  it('reads from sandbox and docs', async () => {
    writeFileSync(join(p.sandbox, 'a.txt'), 'hello');
    expect((await readFileOp(ctx, { path: 'a.txt' })).content).toBe('hello');
    expect((await readFileOp(ctx, { path: join(p.docs, 'readme.md') })).content).toBe('docs text');
  });

  it('refuses files outside allowed folders', async () => {
    await expect(readFileOp(ctx, { path: join(p.outside, 'secret.txt') })).rejects.toThrow(PathGuardError);
    await expect(readFileOp(ctx, { path: '../outside/secret.txt' })).rejects.toThrow(PathGuardError);
  });

  it('refuses a junction leading out of the sandbox', async () => {
    symlinkSync(p.outside, join(p.sandbox, 'jump'), 'junction');
    await expect(readFileOp(ctx, { path: 'jump/secret.txt' })).rejects.toThrow(PathGuardError);
  });

  it('the tool itself checks the flag (second layer)', async () => {
    ctx.flags.readFiles = false;
    await expect(readFileOp(ctx, { path: join(p.docs, 'readme.md') })).rejects.toThrow(PermissionDeniedError);
  });

  it('refuses very large files instead of loading them into the model context', async () => {
    writeFileSync(join(p.sandbox, 'big.txt'), 'x'.repeat(2_000_000));
    await expect(readFileOp(ctx, { path: 'big.txt' })).rejects.toThrow(/too large/i);
  });
});

describe('write_file', () => {
  it('writes inside the sandbox and creates parent folders', async () => {
    const r = await writeFileOp(ctx, { path: 'sub/dir/new.txt', content: 'data' });
    expect(readFileSync(join(p.sandbox, 'sub', 'dir', 'new.txt'), 'utf8')).toBe('data');
    expect(r.backupPath).toBeUndefined();
  });

  it.each(['../outside/new.txt', '..\\outside\\new.txt', 'a/../../outside/new.txt'])('refuses ".." escape: %s', async (path) => {
    await expect(writeFileOp(ctx, { path, content: 'x' })).rejects.toThrow(PathGuardError);
    expect(existsSync(join(p.outside, 'new.txt'))).toBe(false);
  });

  it('refuses an absolute path outside the sandbox', async () => {
    const target = join(p.outside, 'abs.txt');
    await expect(writeFileOp(ctx, { path: target, content: 'x' })).rejects.toThrow(PathGuardError);
    expect(existsSync(target)).toBe(false);
  });

  it('refuses to write into docs (readable, but not writable)', async () => {
    await expect(writeFileOp(ctx, { path: join(p.docs, 'readme.md'), content: 'pwned' })).rejects.toThrow(PathGuardError);
    expect(readFileSync(join(p.docs, 'readme.md'), 'utf8')).toBe('docs text');
  });

  it('refuses writing through a junction (existing and new file)', async () => {
    symlinkSync(p.outside, join(p.sandbox, 'jump'), 'junction');
    await expect(writeFileOp(ctx, { path: 'jump/secret.txt', content: 'overwritten' })).rejects.toThrow(PathGuardError);
    await expect(writeFileOp(ctx, { path: 'jump/new.txt', content: 'x' })).rejects.toThrow(PathGuardError);
    expect(readFileSync(join(p.outside, 'secret.txt'), 'utf8')).toBe('TOP-SECRET');
    expect(existsSync(join(p.outside, 'new.txt'))).toBe(false);
  });

  it('refuses reserved Windows names', async () => {
    await expect(writeFileOp(ctx, { path: 'NUL', content: 'x' })).rejects.toThrow(PathGuardError);
  });

  it('the tool itself checks the flag (second layer)', async () => {
    ctx.flags.writeFiles = false;
    await expect(writeFileOp(ctx, { path: 'a.txt', content: 'x' })).rejects.toThrow(PermissionDeniedError);
    expect(existsSync(join(p.sandbox, 'a.txt'))).toBe(false);
  });
});

describe('write_file: backup before overwrite', () => {
  it('copies the old content to the backup folder, then writes the new one', async () => {
    writeFileSync(join(p.sandbox, 'a.txt'), 'OLD');
    const r = await writeFileOp(ctx, { path: 'a.txt', content: 'NEW' });
    expect(r.backupPath).toBeDefined();
    expect(readFileSync(r.backupPath!, 'utf8')).toBe('OLD');
    expect(readFileSync(join(p.sandbox, 'a.txt'), 'utf8')).toBe('NEW');
    expect(r.backupPath!.startsWith(p.backups)).toBe(true);
  });

  it('two overwrites at the same instant do not clobber each other backups', async () => {
    writeFileSync(join(p.sandbox, 'a.txt'), 'V1');
    const r1 = await writeFileOp(ctx, { path: 'a.txt', content: 'V2' });
    const r2 = await writeFileOp(ctx, { path: 'a.txt', content: 'V3' });
    expect(r1.backupPath).not.toBe(r2.backupPath);
    expect(readFileSync(r1.backupPath!, 'utf8')).toBe('V1');
    expect(readFileSync(r2.backupPath!, 'utf8')).toBe('V2');
  });

  it('if the backup cannot be made, the write does not happen (fail-closed)', async () => {
    writeFileSync(join(p.sandbox, 'a.txt'), 'OLD');
    // backupDir sits under an existing FILE, so mkdir/copy must fail
    const blocker = join(p.root, 'not-a-dir');
    writeFileSync(blocker, 'x');
    ctx.backupDir = join(blocker, 'backups');
    await expect(writeFileOp(ctx, { path: 'a.txt', content: 'NEW' })).rejects.toThrow();
    expect(readFileSync(join(p.sandbox, 'a.txt'), 'utf8')).toBe('OLD');
  });

  it('a brand-new file needs no backup', async () => {
    await writeFileOp(ctx, { path: 'fresh.txt', content: 'x' });
    expect(existsSync(p.backups) ? readdirSync(p.backups) : []).toHaveLength(0);
  });
});
