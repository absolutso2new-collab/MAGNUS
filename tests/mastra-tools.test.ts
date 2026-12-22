import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { createFileTools } from '../src/mastra/tools.js';
import type { FileOpsContext } from '../src/security/file-ops.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

let p: TmpProject;
let ctx: FileOpsContext;
let log: { append: Mock<(entry: any) => void> };

beforeEach(() => {
  p = makeTmpProject();
  log = { append: vi.fn<(entry: any) => void>() };
  ctx = {
    readRoots: [p.sandbox, p.docs],
    writeRoot: p.sandbox,
    backupDir: p.backups,
    flags: { readFiles: true, writeFiles: true },
    now: () => new Date('2026-10-27T12:00:00Z'),
  };
});
afterEach(() => p.cleanup());

const run = (tool: any, input: unknown) => tool.execute(input, { requestContext: new Map([['taskId', 'task-1']]) as never });

describe('Mastra file tools', () => {
  it('write_file requires approval; read_file does not', () => {
    const { read_file, write_file } = createFileTools(ctx, log);
    expect(write_file.requireApproval).toBe(true);
    expect(read_file.requireApproval).not.toBe(true);
  });

  it('tool ids match the names used for the permission flags', () => {
    const tools = createFileTools(ctx, log);
    expect(Object.keys(tools).sort()).toEqual(['list_dir', 'read_file', 'write_file']);
    expect(tools.read_file.id).toBe('read_file');
    expect(tools.write_file.id).toBe('write_file');
  });

  it('read_file works and is journaled as "auto"', async () => {
    writeFileSync(join(p.sandbox, 'a.txt'), 'hello');
    const out = await run(createFileTools(ctx, log).read_file, { path: 'a.txt' });
    expect(out.content).toBe('hello');
    expect(log.append).toHaveBeenCalledWith(expect.objectContaining({ tool: 'read_file', decision: 'auto', taskId: 'task-1' }));
  });

  it('write_file writes (it only runs after approval) and is journaled as "approved" with the backup path', async () => {
    writeFileSync(join(p.sandbox, 'a.txt'), 'OLD');
    await run(createFileTools(ctx, log).write_file, { path: 'a.txt', content: 'NEW' });
    expect(readFileSync(join(p.sandbox, 'a.txt'), 'utf8')).toBe('NEW');
    const entry = log.append.mock.calls[0]![0];
    expect(entry).toMatchObject({ tool: 'write_file', decision: 'approved' });
    expect(JSON.stringify(entry.result)).toContain('backup');
  });

  it('a path violation is journaled as "denied" and the error reaches the agent', async () => {
    await expect(run(createFileTools(ctx, log).write_file, { path: '../outside/x.txt', content: 'x' })).rejects.toThrow();
    expect(log.append).toHaveBeenCalledWith(expect.objectContaining({ tool: 'write_file', decision: 'denied' }));
  });

  it('a path that does not exist (ENOENT) is journaled as "error", not "denied", and the error reaches the agent', async () => {
    const { read_file, list_dir } = createFileTools(ctx, log);
    await expect(run(read_file, { path: 'missing.txt' })).rejects.toThrow();
    await expect(run(list_dir, { path: 'missing-dir' })).rejects.toThrow();
    const entries = log.append.mock.calls.map((c) => c[0]);
    expect(entries).toEqual([
      expect.objectContaining({ tool: 'read_file', decision: 'error', taskId: 'task-1' }),
      expect.objectContaining({ tool: 'list_dir', decision: 'error', taskId: 'task-1' }),
    ]);
    expect(entries.some((e) => e.decision === 'denied')).toBe(false);
  });

  it('a refusal by the path rules stays "denied" (only a plain missing path is an "error")', async () => {
    await expect(run(createFileTools(ctx, log).read_file, { path: '../outside.txt' })).rejects.toThrow();
    expect(log.append.mock.calls.map((c) => c[0].decision)).toEqual(['denied']);
  });

  it('a switched-off permission is journaled as "denied" (second layer)', async () => {
    ctx.flags.writeFiles = false;
    await expect(run(createFileTools(ctx, log).write_file, { path: 'a.txt', content: 'x' })).rejects.toThrow(/writeFiles/);
    expect(log.append).toHaveBeenCalledWith(expect.objectContaining({ decision: 'denied' }));
  });

  it('flags are read at call time: switching them off later takes effect without rebuilding the tools', async () => {
    const { read_file } = createFileTools(ctx, log);
    writeFileSync(join(p.sandbox, 'a.txt'), 'x');
    await run(read_file, { path: 'a.txt' });
    ctx.flags.readFiles = false;
    await expect(run(read_file, { path: 'a.txt' })).rejects.toThrow();
  });
});
