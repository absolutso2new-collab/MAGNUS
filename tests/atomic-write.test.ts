import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFileTools } from '../src/mastra/tools.js';
import { cleanupTempFiles, TEMP_MARKER } from '../src/security/atomic-write.js';
import { writeFileOp, type FileOpsContext } from '../src/security/file-ops.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

let p: TmpProject;
const baseCtx = (): FileOpsContext => ({
  readRoots: [p.sandbox],
  writeRoot: p.sandbox,
  backupDir: p.backups,
  flags: { readFiles: true, writeFiles: true },
  now: () => new Date('2026-10-27T12:00:00Z'),
});
const tmpLeft = (dir: string) => readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => f.includes(TEMP_MARKER));

beforeEach(() => {
  p = makeTmpProject();
});
afterEach(() => p.cleanup());

describe('write_file is atomic (temp file + rename)', () => {
  it('a successful write leaves no temp files and the new content', async () => {
    await writeFileOp(baseCtx(), { path: 'a.txt', content: 'new' });
    expect(readFileSync(join(p.sandbox, 'a.txt'), 'utf8')).toBe('new');
    expect(tmpLeft(p.sandbox)).toEqual([]);
  });

  it('a failure between the write and the rename keeps the old file intact and cleans up', async () => {
    writeFileSync(join(p.sandbox, 'a.txt'), 'OLD');
    const ctx: FileOpsContext = {
      ...baseCtx(),
      io: {
        rename: () => {
          throw new Error('simulated crash before rename');
        },
      },
    };
    await expect(writeFileOp(ctx, { path: 'a.txt', content: 'NEW' })).rejects.toThrow(/simulated crash/);
    expect(readFileSync(join(p.sandbox, 'a.txt'), 'utf8')).toBe('OLD');
    expect(tmpLeft(p.sandbox)).toEqual([]);
  });

  it('a failure while creating a NEW file leaves no half-written target', async () => {
    const ctx: FileOpsContext = {
      ...baseCtx(),
      io: {
        rename: () => {
          throw new Error('simulated crash before rename');
        },
      },
    };
    await expect(writeFileOp(ctx, { path: 'fresh.txt', content: 'NEW' })).rejects.toThrow();
    expect(existsSync(join(p.sandbox, 'fresh.txt'))).toBe(false);
  });

  it('if even the cleanup is impossible (process died), the temp file stays but the target is intact', async () => {
    writeFileSync(join(p.sandbox, 'a.txt'), 'OLD');
    const ctx: FileOpsContext = {
      ...baseCtx(),
      io: {
        rename: () => {
          throw new Error('crash');
        },
        unlink: () => {
          throw new Error('crash during cleanup');
        },
      },
    };
    await expect(writeFileOp(ctx, { path: 'a.txt', content: 'NEW' })).rejects.toThrow();
    expect(readFileSync(join(p.sandbox, 'a.txt'), 'utf8')).toBe('OLD');
    expect(tmpLeft(p.sandbox)).toHaveLength(1);
  });
});

describe('cleanupTempFiles (runs at startup)', () => {
  it('removes leftover temp files, also in subfolders, and nothing else', () => {
    mkdirSync(join(p.sandbox, 'sub'));
    writeFileSync(join(p.sandbox, `.a.txt${TEMP_MARKER}1`), 'x');
    writeFileSync(join(p.sandbox, 'sub', `.b.txt${TEMP_MARKER}2`), 'x');
    writeFileSync(join(p.sandbox, 'keep.txt'), 'keep');
    writeFileSync(join(p.sandbox, 'sub', 'keep2.txt'), 'keep');
    const removed = cleanupTempFiles(p.sandbox);
    expect(removed).toBe(2);
    expect(tmpLeft(p.sandbox)).toEqual([]);
    expect(readFileSync(join(p.sandbox, 'keep.txt'), 'utf8')).toBe('keep');
    expect(readFileSync(join(p.sandbox, 'sub', 'keep2.txt'), 'utf8')).toBe('keep');
  });

  it('does not throw on a missing folder', () => {
    expect(cleanupTempFiles(join(p.root, 'nope'))).toBe(0);
  });
});

describe('rename failures on Windows (EPERM / EBUSY / EACCES)', () => {
  const errno = (code: string) => Object.assign(new Error(`${code}: operation not permitted, rename`), { code });

  for (const code of ['EPERM', 'EBUSY', 'EACCES']) {
    it(`${code}: old file intact, temp removed, the error says what happened and goes to the journal`, async () => {
      writeFileSync(join(p.sandbox, 'a.txt'), 'OLD');
      const ctx: FileOpsContext = {
        ...baseCtx(),
        io: {
          rename: () => {
            throw errno(code);
          },
        },
      };
      const log = { append: vi.fn<(entry: any) => void>() };
      const { write_file } = createFileTools(ctx, log);
      await expect((write_file as any).execute({ path: 'a.txt', content: 'NEW' }, {})).rejects.toThrow(
        new RegExp(`${code}.*(locked|protected).*old file is unchanged`, 'i'),
      );
      expect(readFileSync(join(p.sandbox, 'a.txt'), 'utf8')).toBe('OLD');
      expect(tmpLeft(p.sandbox)).toEqual([]);
      const entry = log.append.mock.calls[0]![0];
      expect(entry).toMatchObject({ tool: 'write_file' });
      expect(String(entry.result)).toMatch(new RegExp(code));
      expect(String(entry.result)).toMatch(/old file is unchanged/i);
    });
  }
});
