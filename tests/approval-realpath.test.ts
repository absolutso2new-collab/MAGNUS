import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { buildApprovalPreview } from '../src/app/main/approval-preview.js';
import { createFileTools } from '../src/mastra/tools.js';
import { createApprovalGate, type ApprovalGate } from '../src/security/approval-gate.js';
import { bindRealPath, hashToolArgs } from '../src/security/approval-hash.js';
import { GENERIC_DENIAL } from '../src/security/access-policy.js';
import { realPathForApproval, type FileOpsContext } from '../src/security/file-ops.js';
import type { ZoneConfig } from '../src/security/zones.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

let p: TmpProject;
let ctx: FileOpsContext;
let log: { append: Mock<(entry: any) => void> };
let gate: ApprovalGate;
const j = (...parts: string[]) => join(p.root, ...parts);
const zones = (): ZoneConfig => ({ sandbox: p.sandbox, protectedPaths: [j('data')], systemDirs: [] });

beforeEach(() => {
  p = makeTmpProject();
  for (const d of ['chosen', 'elsewhere', 'data']) mkdirSync(j(d));
  log = { append: vi.fn<(entry: any) => void>() };
  gate = createApprovalGate();
  ctx = {
    readRoots: [p.sandbox, p.docs],
    writeRoot: p.sandbox,
    backupDir: p.backups,
    flags: { readFiles: true, writeFiles: true },
    now: () => new Date('2026-10-28T10:00:00Z'),
    zones: zones(),
    access: () => ({ level: 2, folders: [j('chosen')], localOnly: true }),
  };
});
afterEach(() => p.cleanup());

/** Level 3 always comes with a deadline from main; without one the agent counts it as level 1. The clock above is fixed. */
const UNTIL = Date.parse('2026-10-28T10:00:00Z') + 3_600_000;
const tools = () => createFileTools(ctx, log, gate);
const callWrite = (input: unknown, id = 'call1') => (tools().write_file as any).execute(input, { requestContext: new Map([['taskId', 't1']]), agent: { toolCallId: id } });
const callRead = (input: unknown) => (tools().read_file as any).execute(input, { requestContext: new Map([['taskId', 't1']]) });
const callList = (input: unknown) => (tools().list_dir as any).execute(input, { requestContext: new Map([['taskId', 't1']]) });
/** What main would have approved for these arguments. */
const approvedFor = (args: { path: string; content: string }) => hashToolArgs('write_file', bindRealPath('write_file', args, realPathForApproval(ctx, 'write_file', args)));

describe('the approval hash includes the real path', () => {
  const args = { path: 'a.txt', content: 'x' };
  it('the same arguments with another real path give another hash', () => {
    const a = hashToolArgs('write_file', bindRealPath('write_file', args, j('chosen', 'a.txt')));
    const b = hashToolArgs('write_file', bindRealPath('write_file', args, j('elsewhere', 'a.txt')));
    expect(a).not.toBe(b);
    expect(a).not.toBe(hashToolArgs('write_file', args));
  });
  it('is stable for the same real path, and other tools are bound as before', () => {
    expect(hashToolArgs('write_file', bindRealPath('write_file', args, 'C:\\x\\a.txt'))).toBe(hashToolArgs('write_file', bindRealPath('write_file', { ...args }, 'C:\\x\\a.txt')));
    expect(bindRealPath('read_file', { path: 'a' }, 'C:\\x')).toEqual({ path: 'a' });
  });
  it('a model-supplied "realPath" argument cannot stand in for the computed one', () => {
    const forged = { ...args, realPath: j('chosen', 'a.txt') };
    expect(bindRealPath('write_file', forged, j('elsewhere', 'a.txt'))).toMatchObject({ realPath: j('elsewhere', 'a.txt') });
  });
});

describe('the preview of main shows the real path and the "outside the sandbox" mark', () => {
  const build = (args: unknown, access = { level: 2 as 1 | 2 | 3, folders: [j('chosen')] }) =>
    buildApprovalPreview('write_file', args, { writeRoot: p.sandbox, backupDir: p.backups, zones: zones(), docsRoots: [p.docs], access: () => access });

  it('a chosen folder: real path, outside the sandbox, allowable', () => {
    const v = build({ path: j('chosen', 'n.txt'), content: 'x' });
    expect(v).toMatchObject({ path: j('chosen', 'n.txt'), outsideSandbox: true, allowable: true, mode: 'create' });
  });
  it('through a junction: the REAL path is shown, not the one the model wrote', () => {
    mkdirSync(j('chosen', 'real'));
    symlinkSync(j('chosen', 'real'), j('chosen', 'ln'), 'junction');
    const v = build({ path: j('chosen', 'ln', 'n.txt'), content: 'x' });
    expect(v.path).toBe(j('chosen', 'real', 'n.txt'));
  });
  it('a sandbox write is not marked, and level 1 refuses everything outside', () => {
    expect(build({ path: 'a.txt', content: 'x' }, { level: 1, folders: [] })).toMatchObject({ path: join(p.sandbox, 'a.txt'), allowable: true });
    expect(build({ path: 'a.txt', content: 'x' }, { level: 1, folders: [] }).outsideSandbox).toBeFalsy();
    const v = build({ path: j('chosen', 'n.txt'), content: 'x' }, { level: 1, folders: [j('chosen')] });
    expect(v.allowable).toBe(false);
    expect(v.pathError).toBeTruthy();
  });
  it('a junction to a forbidden folder cannot be allowed', () => {
    symlinkSync(j('data'), j('chosen', 'd'), 'junction');
    expect(build({ path: j('chosen', 'd', 'x.txt'), content: 'x' }).allowable).toBe(false);
  });
});

describe('write_file executes only what was approved for this real path', () => {
  it('approved path, nothing changed: written outside the sandbox', async () => {
    const args = { path: j('chosen', 'f.txt'), content: 'ok' };
    gate.grant('call1', approvedFor(args));
    await callWrite(args);
    expect(readFileSync(j('chosen', 'f.txt'), 'utf8')).toBe('ok');
  });

  it('a junction swapped in after the approval changes the real path: refused, nothing written, approval burnt', async () => {
    mkdirSync(j('chosen', 'sub'));
    const args = { path: j('chosen', 'sub', 'f.txt'), content: 'swap' };
    gate.grant('call1', approvedFor(args));
    rmSync(j('chosen', 'sub'), { recursive: true });
    mkdirSync(j('chosen', 'other'));
    symlinkSync(j('chosen', 'other'), j('chosen', 'sub'), 'junction');
    await expect(callWrite(args)).rejects.toThrow(/not approved/i);
    expect(existsSync(j('chosen', 'other', 'f.txt'))).toBe(false);
    await expect(callWrite(args)).rejects.toThrow(); // the grant is gone
  });

  it('a junction swapped onto a forbidden folder after the approval: refused', async () => {
    mkdirSync(j('chosen', 'sub'));
    const args = { path: j('chosen', 'sub', 'f.txt'), content: 'swap' };
    gate.grant('call1', approvedFor(args));
    rmSync(j('chosen', 'sub'), { recursive: true });
    symlinkSync(j('data'), j('chosen', 'sub'), 'junction');
    await expect(callWrite(args)).rejects.toThrow();
    expect(existsSync(j('data', 'f.txt'))).toBe(false);
  });

  it('an approval for the sandbox path is no good for the same name in a chosen folder', async () => {
    gate.grant('call1', approvedFor({ path: 'f.txt', content: 'x' }));
    await expect(callWrite({ path: j('chosen', 'f.txt'), content: 'x' })).rejects.toThrow(/not approved/i);
    expect(existsSync(j('chosen', 'f.txt'))).toBe(false);
  });

  it('level dropped to 1 after the approval: refused at execution', async () => {
    const args = { path: j('chosen', 'f.txt'), content: 'x' };
    gate.grant('call1', approvedFor(args));
    ctx.access = () => ({ level: 1, folders: [j('chosen')], localOnly: true });
    await expect(callWrite(args)).rejects.toThrow();
    expect(existsSync(j('chosen', 'f.txt'))).toBe(false);
  });

  it('the sandbox still works as before (level 1)', async () => {
    ctx.access = () => ({ level: 1, folders: [], localOnly: false });
    const args = { path: 'a.txt', content: 'sb' };
    gate.grant('call1', approvedFor(args));
    await callWrite(args);
    expect(readFileSync(join(p.sandbox, 'a.txt'), 'utf8')).toBe('sb');
  });
});

describe('level 3 (the whole disk except the forbidden list): nothing is relaxed that must stay closed', () => {
  const l3 = (localOnly = true) => {
    ctx.access = () => ({ level: 3, folders: [], localOnly, until: UNTIL });
  };
  const deniedEntries = () => log.append.mock.calls.map((c) => c[0]).filter((e) => e.decision === 'denied');

  it('a folder that was never chosen is reachable now: read and (approved) write work', async () => {
    l3();
    writeFileSync(j('elsewhere', 'a.txt'), 'plain');
    expect((await callRead({ path: j('elsewhere', 'a.txt') })).content).toBe('plain');
    const args = { path: j('elsewhere', 'new.txt'), content: 'w' };
    gate.grant('call1', approvedFor(args));
    await callWrite(args);
    expect(readFileSync(j('elsewhere', 'new.txt'), 'utf8')).toBe('w');
  });

  it('.ssh is refused, read and write, and the refusal is journaled with its category', async () => {
    l3();
    mkdirSync(j('home', '.ssh'), { recursive: true });
    writeFileSync(j('home', '.ssh', 'config'), 'Host x');
    await expect(callRead({ path: j('home', '.ssh', 'config') })).rejects.toThrow(GENERIC_DENIAL);
    const args = { path: j('home', '.ssh', 'authorized_keys'), content: 'k' };
    gate.grant('call1', hashToolArgs('write_file', args));
    await expect(callWrite(args)).rejects.toThrow();
    expect(existsSync(j('home', '.ssh', 'authorized_keys'))).toBe(false);
    expect(deniedEntries().map((e) => e.result?.category)).toEqual(['forbidden', 'forbidden']);
  });

  it('.env outside the sandbox is refused, read and write', async () => {
    l3();
    writeFileSync(j('elsewhere', '.env'), 'KEY=SECRET-VALUE');
    await expect(callRead({ path: j('elsewhere', '.env') })).rejects.toThrow(GENERIC_DENIAL);
    const args = { path: j('elsewhere', '.env'), content: 'KEY=2' };
    gate.grant('call1', hashToolArgs('write_file', args));
    await expect(callWrite(args)).rejects.toThrow();
    expect(readFileSync(j('elsewhere', '.env'), 'utf8')).toBe('KEY=SECRET-VALUE');
    expect(JSON.stringify(log.append.mock.calls)).not.toContain('SECRET-VALUE');
  });

  it('the data folder and other protected places stay closed', async () => {
    l3();
    writeFileSync(j('data', 'state.db'), 'STATE');
    await expect(callRead({ path: j('data', 'state.db') })).rejects.toThrow(GENERIC_DENIAL);
    await expect(callList({ path: j('data') })).rejects.toThrow(GENERIC_DENIAL);
  });

  it('an executable file cannot be created outside the sandbox (.exe .bat .ps1 .lnk), even with an approval', async () => {
    l3();
    for (const [i, name] of ['tool.exe', 'run.bat', 'go.ps1', 'x.lnk'].entries()) {
      const args = { path: j('elsewhere', name), content: 'MZ' };
      gate.grant(`call${i}`, hashToolArgs('write_file', args));
      await expect(callWrite(args, `call${i}`)).rejects.toThrow();
      expect(existsSync(j('elsewhere', name)), name).toBe(false);
    }
    expect(deniedEntries().map((e) => e.result?.category)).toEqual(['executable', 'executable', 'executable', 'executable']);
  });

  it('the autostart folder cannot be written', async () => {
    l3();
    mkdirSync(j('elsewhere', 'Start Menu', 'Programs', 'Startup'), { recursive: true });
    const args = { path: j('elsewhere', 'Start Menu', 'Programs', 'Startup', 'a.txt'), content: 'x' };
    gate.grant('call1', hashToolArgs('write_file', args));
    await expect(callWrite(args)).rejects.toThrow();
    expect(deniedEntries().at(-1)?.result?.category).toBe('autostart');
  });

  it('level 3 does not switch Write on: with the Write switch off a granted write is still refused', async () => {
    l3();
    const args = { path: j('elsewhere', 'w.txt'), content: 'w' };
    gate.grant('call1', approvedFor(args));
    ctx.flags.writeFiles = false;
    await expect(callWrite(args)).rejects.toThrow(/permission/i);
    expect(existsSync(j('elsewhere', 'w.txt'))).toBe(false);
  });

  it('level 3 does not skip the approval: a write with no approval is refused', async () => {
    l3();
    await expect(callWrite({ path: j('elsewhere', 'w.txt'), content: 'w' })).rejects.toThrow(/not approved/i);
    expect(existsSync(j('elsewhere', 'w.txt'))).toBe(false);
  });

  it('level 3 does not cancel the cloud rule: a cloud run cannot read or list outside the sandbox, and gets the "Private" request', async () => {
    l3(false);
    writeFileSync(j('elsewhere', 'a.txt'), 'plain');
    const read = await callRead({ path: j('elsewhere', 'a.txt') }).catch((e: Error) => e.message);
    expect(read).toMatch(/Private|Приватно/);
    const list = await callList({ path: j('elsewhere') }).catch((e: Error) => e.message);
    expect(list).toMatch(/Private|Приватно/);
    expect(deniedEntries().map((e) => e.result?.category)).toEqual(['cloud_run', 'cloud_run']);
  });

  it('the level ending in the middle of a run applies at once: the very next call is refused and journaled', async () => {
    let level: 1 | 3 = 3;
    ctx.access = () => ({ level, folders: [], localOnly: true, until: UNTIL });
    writeFileSync(j('elsewhere', 'a.txt'), 'plain');
    expect((await callRead({ path: j('elsewhere', 'a.txt') })).content).toBe('plain');
    level = 1; // the timer ended it, or Stop, or the kill switch
    await expect(callRead({ path: j('elsewhere', 'a.txt') })).rejects.toThrow(GENERIC_DENIAL);
    const args = { path: j('elsewhere', 'late.txt'), content: 'x' };
    gate.grant('call1', hashToolArgs('write_file', args));
    await expect(callWrite(args)).rejects.toThrow();
    expect(existsSync(j('elsewhere', 'late.txt'))).toBe(false);
    expect(deniedEntries().map((e) => e.result?.category)).toEqual(['outside_level', 'outside_level']);
  });
});

describe('refusals: the model gets a general text, the journal gets the category without contents', () => {
  it('read_file of a forbidden file and of a missing one give the same text', async () => {
    writeFileSync(j('data', 'state.db'), 'SECRET-STATE');
    ctx.access = () => ({ level: 3, folders: [], localOnly: true, until: UNTIL });
    const a = await callRead({ path: j('data', 'state.db') }).catch((e: Error) => e.message);
    const b = await callRead({ path: j('data', 'missing.db') }).catch((e: Error) => e.message);
    expect(a).toBe(GENERIC_DENIAL);
    expect(b).toBe(GENERIC_DENIAL);
  });

  it('the journal entry has category and reason, and never the file content', async () => {
    writeFileSync(j('data', 'state.db'), 'SECRET-STATE');
    ctx.access = () => ({ level: 3, folders: [], localOnly: true, until: UNTIL });
    await callRead({ path: j('data', 'state.db') }).catch(() => undefined);
    const entry = log.append.mock.calls.map((c) => c[0]).find((e) => e.tool === 'read_file' && e.decision === 'denied');
    expect(entry.result).toMatchObject({ category: 'forbidden' });
    expect(JSON.stringify(log.append.mock.calls)).not.toContain('SECRET-STATE');
  });

  it('list_dir refusals are journaled too', async () => {
    await callList({ path: j('elsewhere') }).catch(() => undefined);
    expect(log.append.mock.calls.map((c) => c[0])).toContainEqual(expect.objectContaining({ tool: 'list_dir', decision: 'denied', result: expect.objectContaining({ category: 'outside_level' }) }));
  });

  it('a read in a cloud run asks for "Private" and says nothing else', async () => {
    ctx.access = () => ({ level: 2, folders: [j('chosen')], localOnly: false });
    const msg = await callRead({ path: j('chosen', 'a.txt') }).catch((e: Error) => e.message);
    expect(msg).toMatch(/Private|Приватно/);
  });
});
