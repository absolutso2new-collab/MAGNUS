import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BACKUP_KEEP_DAYS_OUTSIDE, pruneOutsideBackups, writeFileOp, type FileOpsContext } from '../src/security/file-ops.js';
import { createFileTools } from '../src/mastra/tools.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

// Audit L5: the journal never keeps what was written (even a short password line), and copies of personal files
// overwritten outside the sandbox do not lie around for ever.

let p: TmpProject;
let ctx: FileOpsContext;
let chosen: string;
beforeEach(() => {
  p = makeTmpProject();
  chosen = join(p.root, 'chosen');
  mkdirSync(chosen);
  ctx = {
    readRoots: [p.sandbox, p.docs],
    writeRoot: p.sandbox,
    backupDir: p.backups,
    flags: { readFiles: true, writeFiles: true },
    now: () => new Date('2026-10-28T10:00:00Z'),
    zones: { sandbox: p.sandbox, protectedPaths: [], systemDirs: [] },
    access: () => ({ level: 2, folders: [chosen], localOnly: true }),
  };
});
afterEach(() => p.cleanup());

const DAY = 86_400_000;

describe('the journal of write_file keeps the length and the hash, never the text', () => {
  it('a short secret-looking line does not reach the journal', async () => {
    const log = { append: vi.fn() };
    const tools = createFileTools(ctx, log);
    const content = 'password=hunter2';
    await (tools.write_file as any).execute({ path: 'a.txt', content }, { requestContext: new Map([['taskId', 't1']]) });
    const entry = log.append.mock.calls.find((c) => c[0].tool === 'write_file')![0];
    expect(JSON.stringify(entry)).not.toContain('hunter2');
    expect(entry.args).toMatchObject({ path: 'a.txt', contentLength: content.length, contentSha256: createHash('sha256').update(content, 'utf8').digest('hex') });
    expect(entry.args).not.toHaveProperty('content');
  });
  it('a refused write is logged the same way', async () => {
    const log = { append: vi.fn() };
    const tools = createFileTools({ ...ctx, flags: { readFiles: true, writeFiles: false } }, log);
    await expect((tools.write_file as any).execute({ path: 'a.txt', content: 'secret-line' }, { requestContext: new Map() })).rejects.toThrow();
    expect(JSON.stringify(log.append.mock.calls)).not.toContain('secret-line');
  });
});

describe('backups of files overwritten outside the sandbox', () => {
  it('go to a separate folder, "outside" (sandbox backups stay where they were)', async () => {
    writeFileSync(join(chosen, 'n.txt'), 'OLD-PERSONAL');
    writeFileSync(join(p.sandbox, 's.txt'), 'OLD-SANDBOX');
    const out = await writeFileOp(ctx, { path: join(chosen, 'n.txt'), content: 'new' });
    const inn = await writeFileOp(ctx, { path: 's.txt', content: 'new' });
    expect(out.backupPath!.startsWith(join(p.backups, 'outside'))).toBe(true);
    expect(readFileSync(out.backupPath!, 'utf8')).toBe('OLD-PERSONAL');
    expect(inn.backupPath!.startsWith(p.backups)).toBe(true);
    expect(inn.backupPath!.startsWith(join(p.backups, 'outside'))).toBe(false);
  });
});

describe('audit 2, N3: the age of a copy is the age of the copy, not of the original file', () => {
  it('a copy of a file that was last changed 90 days ago survives the next start', async () => {
    const original = join(chosen, 'old.txt');
    writeFileSync(original, 'OLD-PERSONAL');
    const t = (Date.parse('2026-10-28T10:00:00Z') - 90 * DAY) / 1000;
    utimesSync(original, t, t);
    const out = await writeFileOp(ctx, { path: original, content: 'new' });
    expect(readFileSync(out.backupPath!, 'utf8')).toBe('OLD-PERSONAL');
    expect(pruneOutsideBackups(p.backups, Date.parse('2026-10-28T10:00:05Z'))).toBe(0);
    expect(existsSync(out.backupPath!)).toBe(true);
  });
  it('the same copy is removed once it is older than the limit by its own age', async () => {
    const original = join(chosen, 'old2.txt');
    writeFileSync(original, 'X');
    const out = await writeFileOp(ctx, { path: original, content: 'new' });
    const later = Date.parse('2026-10-28T10:00:00Z') + (BACKUP_KEEP_DAYS_OUTSIDE + 1) * DAY;
    expect(pruneOutsideBackups(p.backups, later)).toBe(1);
    expect(existsSync(out.backupPath!)).toBe(false);
  });
});

describe('pruneOutsideBackups', () => {
  const old = (file: string, ageDays: number, now: number) => {
    const t = (now - ageDays * DAY) / 1000;
    utimesSync(file, t, t);
  };
  it('removes outside backups older than the limit, keeps newer ones, never touches the sandbox backups', () => {
    const now = Date.parse('2026-10-28T10:00:00Z');
    const outDir = join(p.backups, 'outside');
    mkdirSync(outDir, { recursive: true });
    const oldOut = join(outDir, 'old.txt');
    const newOut = join(outDir, 'new.txt');
    const oldSandbox = join(p.backups, 'old-sandbox.txt');
    for (const f of [oldOut, newOut, oldSandbox]) writeFileSync(f, 'x');
    old(oldOut, BACKUP_KEEP_DAYS_OUTSIDE + 1, now);
    old(newOut, BACKUP_KEEP_DAYS_OUTSIDE - 1, now);
    old(oldSandbox, 365, now);
    expect(pruneOutsideBackups(p.backups, now)).toBe(1);
    expect(existsSync(oldOut)).toBe(false);
    expect(existsSync(newOut)).toBe(true);
    expect(existsSync(oldSandbox)).toBe(true);
  });
  it('a missing folder is fine', () => {
    expect(pruneOutsideBackups(join(p.root, 'no-such'), Date.now())).toBe(0);
  });
  it('the limit is a few weeks, not days or years', () => {
    expect(BACKUP_KEEP_DAYS_OUTSIDE).toBeGreaterThanOrEqual(7);
    expect(BACKUP_KEEP_DAYS_OUTSIDE).toBeLessThanOrEqual(60);
  });
});

describe('the agent process removes old outside backups at its start', () => {
  it('bootstrap calls pruneOutsideBackups', () => {
    const src = readFileSync(join(__dirname, '..', 'src', 'app', 'agent', 'bootstrap.ts'), 'utf8');
    expect(src).toMatch(/pruneOutsideBackups\(config\.backupDir/);
  });
});
