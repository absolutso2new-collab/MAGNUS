import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFileTools } from '../src/mastra/tools.js';
import type { FileOpsContext } from '../src/security/file-ops.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

// Audit 2, N7: the answers of the file tools go to the model. For a run that may use the cloud they carry no path
// inside the user's profile (it holds the user name).

let p: TmpProject;
let profile: string;
beforeEach(() => {
  p = makeTmpProject();
  profile = realpathSync(p.root); // the whole test project lies "inside the profile"
});
afterEach(() => p.cleanup());

const make = (localOnly: boolean) => {
  const ctx: FileOpsContext = {
    readRoots: [p.sandbox, p.docs],
    writeRoot: p.sandbox,
    backupDir: p.backups,
    flags: { readFiles: true, writeFiles: true },
    now: () => new Date('2026-10-28T10:00:00Z'),
    zones: { sandbox: p.sandbox, protectedPaths: [], systemDirs: [], profileDir: profile },
    access: () => ({ level: 1, folders: [], localOnly }),
  };
  return createFileTools(ctx, { append: vi.fn() });
};
/** JSON escapes backslashes, so the profile path is compared in its escaped form too. */
const leaks = (value: unknown) => [profile, JSON.stringify(profile).slice(1, -1)].some((needle) => JSON.stringify(value).includes(needle));
const run = (tool: any, input: unknown) => tool.execute(input, { requestContext: new Map([['taskId', 't']]) });

describe('a run that may use the cloud', () => {
  it('read_file and write_file answer with a path inside the sandbox, not the absolute one', async () => {
    writeFileSync(join(p.sandbox, 'a.txt'), 'hello');
    const t = make(false);
    const r = await run(t.read_file, { path: 'a.txt' });
    expect(leaks(r)).toBe(false);
    expect(r.path).toMatch(/a\.txt$/);
    const w = await run(t.write_file, { path: 'a.txt', content: 'new' }); // no approval gate in this test: the write runs
    expect(leaks(w)).toBe(false); // neither the path nor the backup path
    expect(w.backupPath).toBeDefined();
  });
  it('list_dir answers without the absolute path', async () => {
    writeFileSync(join(p.sandbox, 'a.txt'), 'x');
    const r = await run(make(false).list_dir, { path: '.' });
    expect(leaks(r)).toBe(false);
  });
  it('an error text (file not found) does not carry the absolute path either', async () => {
    const err = await run(make(false).read_file, { path: 'missing.txt' }).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect(leaks((err as Error).message)).toBe(false);
  });
});

describe('a local-only run still sees real paths', () => {
  it('read_file shows the absolute path', async () => {
    mkdirSync(p.sandbox, { recursive: true });
    writeFileSync(join(p.sandbox, 'a.txt'), 'hello');
    const r = await run(make(true).read_file, { path: 'a.txt' });
    expect(r.path).toBe(join(realpathSync(p.sandbox), 'a.txt'));
  });
});
