import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * One checkpoint: every file tool reaches the disk only through file-ops, and file-ops decides every path with
 * authorizePath. These checks read the source text, so a later change that goes around the checkpoint fails here.
 */
const SRC = join(__dirname, '..', 'src');
const read = (rel: string) => readFileSync(join(SRC, rel), 'utf8');
const FS_IMPORT = /from\s+['"](?:node:)?fs(?:\/promises)?['"]|require\(\s*['"](?:node:)?fs(?:\/promises)?['"]\s*\)|import\(\s*['"](?:node:)?fs(?:\/promises)?['"]\s*\)/;
const FS_NAMESPACE = /from\s+['"](?:node:)?fs(?:\/promises)?['"]/;

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? filesUnder(join(dir, e.name)) : /\.(ts|tsx)$/.test(e.name) ? [join(dir, e.name)] : []));
}

describe('file tools do not touch fs themselves', () => {
  it('nothing under src/mastra imports fs (the tools and the agent); index.ts only makes folders for `mastra dev`', () => {
    const offenders = filesUnder(join(SRC, 'mastra')).filter((f) => !f.endsWith('index.ts')).filter((f) => FS_IMPORT.test(readFileSync(f, 'utf8')));
    expect(offenders.map((f) => relative(SRC, f))).toEqual([]);
  });

  it('the tool wrappers call only the operations of file-ops', () => {
    const tools = read('mastra/tools.ts');
    expect(tools).toMatch(/from '\.\.\/security\/file-ops\.js'/);
    for (const op of ['readFileOp', 'listDirOp', 'writeFileOp']) expect(tools, op).toContain(op);
    expect(tools).not.toMatch(/readFileSync|writeFileSync|readdirSync|statSync|createReadStream|createWriteStream/);
  });

  it('only the known modules of src/security import fs, and path-guard-free file access is not added elsewhere', () => {
    const allowed = new Set(['security/action-log.ts', 'security/atomic-write.ts', 'security/file-ops.ts', 'security/path-guard.ts', 'security/zones.ts']);
    const offenders = filesUnder(join(SRC, 'security'))
      .map((f) => relative(SRC, f).replace(/\\/g, '/'))
      .filter((rel) => FS_NAMESPACE.test(read(rel)) && !allowed.has(rel));
    expect(offenders).toEqual([]);
  });
});

describe('file-ops decides every path with authorizePath', () => {
  const ops = read('security/file-ops.ts');
  const FS_CALL = /\b(readFileSync|readdirSync|statSync|lstatSync|existsSync|copyFileSync|mkdirSync|writeAtomic)\(/;

  /** The text of one exported operation (up to the next top-level declaration). */
  function bodyOf(name: string): string {
    const start = ops.indexOf(`export async function ${name}(`);
    expect(start, `${name} exists`).toBeGreaterThanOrEqual(0);
    const next = ops.slice(start + 10).search(/\n(?:export )?(?:async )?function |\nexport const /);
    return next < 0 ? ops.slice(start) : ops.slice(start, start + 10 + next);
  }

  it.each(['readFileOp', 'listDirOp', 'writeFileOp'])('%s authorizes the path before any disk access', (name) => {
    const body = bodyOf(name);
    const auth = body.search(/authorize(?:Path)?\w*\(/);
    const disk = body.search(FS_CALL);
    expect(auth, 'calls the checkpoint').toBeGreaterThanOrEqual(0);
    expect(disk, 'touches the disk').toBeGreaterThan(auth);
  });

  it('the old direct path guard (resolveSafePath with fixed roots) is no longer called by the operations', () => {
    for (const name of ['readFileOp', 'listDirOp', 'writeFileOp']) expect(bodyOf(name), name).not.toMatch(/resolveSafePath\(/);
  });

  it('every refusal of the policy is written to the journal by the tool wrapper without file contents', () => {
    const tools = read('mastra/tools.ts');
    expect(tools).toMatch(/category/);
    expect(tools).not.toMatch(/content:\s*out\.content/);
  });
});

describe('the approval preview and the agent use the same checkpoint', () => {
  it('the preview of main builds the path with authorizePath, not with a fixed root', () => {
    const preview = read('app/main/approval-preview.ts');
    expect(preview).toMatch(/authorizePath/);
    expect(preview).not.toMatch(/resolveSafePath\(/);
  });
});

describe('the agent host sets the access for every run and drops it after', () => {
  it('begin() with the message of each run, update() on the access message, end() after the run', () => {
    const host = read('app/agent/bootstrap.ts');
    expect(host).toMatch(/runAccess\.begin\(message\.access/);
    expect(host).toMatch(/runAccess\.update\(message\)/);
    expect(host).toMatch(/runAccess\.end\(\)/);
  });
});
