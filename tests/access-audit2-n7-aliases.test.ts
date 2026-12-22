import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccessDeniedError, authorizePath, LEVEL_ONE, type AccessPolicy, type RunAccess } from '../src/security/access-policy.js';
import { createFileTools } from '../src/mastra/tools.js';
import type { FileOpsContext } from '../src/security/file-ops.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

// Audit 2, N7 (second half): a run that may use the cloud sees "sandbox\..." and "~\..." instead of real paths.
// The model writes those paths back into the tools: they must lead to the real place and pass authorizePath.

let p: TmpProject;
let profile: string;
beforeEach(() => {
  p = makeTmpProject();
  profile = join(p.root, 'profile'); // a fake user profile; the sandbox is not inside it
  mkdirSync(join(profile, 'Work'), { recursive: true });
  mkdirSync(join(profile, '.ssh'), { recursive: true });
});
afterEach(() => p.cleanup());

const policy = (access: Partial<RunAccess> = {}): AccessPolicy => ({
  ...LEVEL_ONE,
  ...access,
  zones: { sandbox: p.sandbox, protectedPaths: [], systemDirs: [], profileDir: profile },
  docsRoots: [p.docs],
});
const denied = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(AccessDeniedError);
    return (e as AccessDeniedError).category;
  }
  throw new Error('expected a refusal');
};

describe('"sandbox" in the path of a run that may use the cloud', () => {
  it.each(['sandbox/a.txt', 'sandbox\\a.txt', 'SANDBOX/a.txt'])('%s is the file in the sandbox itself, not in a folder "sandbox" inside it', (input) => {
    const r = authorizePath(input, 'write', policy());
    expect(r.real).toBe(join(p.sandbox, 'a.txt'));
    expect(r.insideSandbox).toBe(true);
  });
  it('"sandbox" alone is the sandbox folder', () => {
    expect(authorizePath('sandbox', 'read', policy()).real).toBe(p.sandbox);
  });
  it('a path that merely starts with the same letters is not changed', () => {
    expect(authorizePath('sandboxes/a.txt', 'write', policy()).real).toBe(join(p.sandbox, 'sandboxes', 'a.txt'));
  });
  it('a local-only run saw real paths, so its relative "sandbox/a.txt" stays a folder inside the sandbox', () => {
    expect(authorizePath('sandbox/a.txt', 'write', policy({ localOnly: true })).real).toBe(join(p.sandbox, 'sandbox', 'a.txt'));
  });
  it('"sandbox/../x" still cannot leave the sandbox', () => {
    expect(denied(() => authorizePath('sandbox/../x.txt', 'write', policy()))).toBe('invalid');
  });
});

describe('"~" in the path of a run that may use the cloud', () => {
  const lvl3 = { level: 3 as const, folders: [], until: Date.now() + 60_000 };
  it('at level 3 "~/Work/a.txt" is the real file in the profile and goes through the normal judgement', () => {
    const r = authorizePath('~/Work/a.txt', 'write', policy(lvl3));
    expect(r.real).toBe(join(profile, 'Work', 'a.txt'));
    expect(r.zone).toBe('outside');
  });
  it('at level 2 it works only inside the chosen folders', () => {
    expect(authorizePath('~\\Work\\a.txt', 'write', policy({ level: 2, folders: [join(profile, 'Work')] })).real).toBe(join(profile, 'Work', 'a.txt'));
    expect(denied(() => authorizePath('~/other.txt', 'write', policy({ level: 2, folders: [join(profile, 'Work')] })))).toBe('outside_level');
  });
  it('at level 1 it is refused', () => {
    expect(denied(() => authorizePath('~/Work/a.txt', 'write', policy()))).toBe('outside_level');
  });
  it('the forbidden list still applies after the expansion', () => {
    expect(denied(() => authorizePath('~/.ssh/id_rsa', 'write', policy(lvl3)))).toBe('forbidden');
  });
  it('reading outside the sandbox stays closed to a cloud run', () => {
    expect(denied(() => authorizePath('~/Work/a.txt', 'read', policy(lvl3)))).toBe('cloud_run');
  });
  it('a local-only run saw real paths, so "~/x" stays a folder named "~" inside the sandbox', () => {
    expect(authorizePath('~/x.txt', 'write', policy({ localOnly: true })).real).toBe(join(p.sandbox, '~', 'x.txt'));
  });
});

describe('the tools: a path from an answer works when the model sends it back', () => {
  it('write_file answer path -> read_file', async () => {
    const ctx: FileOpsContext = {
      readRoots: [p.sandbox, p.docs],
      writeRoot: p.sandbox,
      backupDir: p.backups,
      flags: { readFiles: true, writeFiles: true },
      now: () => new Date('2026-10-28T10:00:00Z'),
      zones: { sandbox: p.sandbox, protectedPaths: [], systemDirs: [], profileDir: p.root },
      access: () => ({ level: 1, folders: [], localOnly: false }),
    };
    const t = createFileTools(ctx, { append: vi.fn() }) as any;
    const run = (tool: any, input: unknown) => tool.execute(input, { requestContext: new Map([['taskId', 't']]) });
    writeFileSync(join(p.sandbox, 'a.txt'), 'hello');
    const first = await run(t.read_file, { path: 'a.txt' });
    expect(first.path).toMatch(/^sandbox/); // what the model sees
    const again = await run(t.read_file, { path: first.path });
    expect(again.content).toBe('hello');
  });
});
