import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { createFileTools } from '../src/mastra/tools.js';
import { createApprovalGate, type ApprovalGate } from '../src/security/approval-gate.js';
import { hashToolArgs } from '../src/security/approval-hash.js';
import type { FileOpsContext } from '../src/security/file-ops.js';
import { approvedHash, makeTmpProject, type TmpProject } from './helpers.js';

let p: TmpProject;
let ctx: FileOpsContext;
let log: { append: Mock<(entry: any) => void> };
let gate: ApprovalGate;

beforeEach(() => {
  p = makeTmpProject();
  log = { append: vi.fn<(entry: any) => void>() };
  gate = createApprovalGate();
  ctx = { readRoots: [p.sandbox], writeRoot: p.sandbox, backupDir: p.backups, flags: { readFiles: true, writeFiles: true }, now: () => new Date('2026-10-27T12:00:00Z') };
});
afterEach(() => p.cleanup());

/** Runs write_file the way Mastra does after an approval: the call id is in the execution context. */
const run = (input: unknown, toolCallId: string | null = 'call1') =>
  (createFileTools(ctx, log, gate).write_file as any).execute(input, { requestContext: new Map([['taskId', 't1']]), agent: toolCallId === null ? undefined : { toolCallId } });
const file = (name: string) => join(p.sandbox, name);

describe('the Write permission is checked before the approval is used', () => {
  it('Write turned off after the approval: nothing is written, the refusal names the permission, and the approval is NOT used up', async () => {
    const args = { path: 'a.txt', content: 'x' };
    gate.grant('call1', approvedHash(p.sandbox, args));
    ctx.flags.writeFiles = false;
    await expect(run(args)).rejects.toThrow(/writeFiles/);
    expect(existsSync(file('a.txt'))).toBe(false);
    expect(gate.consume('call1', approvedHash(p.sandbox, args))).toBe(true); // still there: the permission check came first
  });
});

describe('write_file refuses to run without a matching, unused approval', () => {
  it('no approval: nothing is written and the refusal is journaled', async () => {
    await expect(run({ path: 'a.txt', content: 'x' })).rejects.toThrow(/not approved/i);
    expect(existsSync(file('a.txt'))).toBe(false);
    expect(log.append).toHaveBeenCalledWith(expect.objectContaining({ tool: 'write_file', decision: 'denied', result: expect.stringMatching(/not approved/i) }));
  });

  it('an approval for exactly these arguments lets it run', async () => {
    gate.grant('call1', approvedHash(p.sandbox, { path: 'a.txt', content: 'x' }));
    await run({ path: 'a.txt', content: 'x' });
    expect(readFileSync(file('a.txt'), 'utf8')).toBe('x');
  });

  it('arguments changed after the approval: nothing is written, and the approval is burnt', async () => {
    gate.grant('call1', approvedHash(p.sandbox, { path: 'a.txt', content: 'what the owner saw' }));
    await expect(run({ path: 'a.txt', content: 'something else' })).rejects.toThrow(/not approved|changed/i);
    expect(existsSync(file('a.txt'))).toBe(false);
    await expect(run({ path: 'a.txt', content: 'what the owner saw' })).rejects.toThrow(); // the grant is gone
  });

  it('a different path is refused even with the same content', async () => {
    gate.grant('call1', approvedHash(p.sandbox, { path: 'a.txt', content: 'x' }));
    await expect(run({ path: 'b.txt', content: 'x' })).rejects.toThrow();
    expect(existsSync(file('b.txt'))).toBe(false);
  });

  it('two identical calls in a row need two approvals', async () => {
    const args = { path: 'a.txt', content: 'same' };
    gate.grant('callA', approvedHash(p.sandbox, args));
    await run(args, 'callA');
    await expect(run(args, 'callB')).rejects.toThrow(/not approved/i);
    gate.grant('callB', approvedHash(p.sandbox, args));
    await run(args, 'callB');
    expect(log.append.mock.calls.filter(([e]) => e.decision === 'approved')).toHaveLength(2);
  });

  it('the same call cannot execute twice with one approval', async () => {
    const args = { path: 'a.txt', content: 'once' };
    gate.grant('call1', approvedHash(p.sandbox, args));
    await run(args);
    writeFileSync(file('a.txt'), 'changed by someone');
    await expect(run(args)).rejects.toThrow(/not approved/i);
    expect(readFileSync(file('a.txt'), 'utf8')).toBe('changed by someone');
  });

  it('a call without an id in the context is refused (fail closed)', async () => {
    gate.grant('call1', approvedHash(p.sandbox, { path: 'a.txt', content: 'x' }));
    await expect(run({ path: 'a.txt', content: 'x' }, null)).rejects.toThrow(/not approved/i);
    expect(existsSync(file('a.txt'))).toBe(false);
  });

  it('the permission flag is still checked first', async () => {
    ctx.flags.writeFiles = false;
    gate.grant('call1', approvedHash(p.sandbox, { path: 'a.txt', content: 'x' }));
    await expect(run({ path: 'a.txt', content: 'x' })).rejects.toThrow(/writeFiles/);
  });

  it('read_file needs no approval', async () => {
    writeFileSync(file('r.txt'), 'read me');
    const out = await (createFileTools(ctx, log, gate).read_file as any).execute({ path: 'r.txt' }, {});
    expect(out.content).toBe('read me');
  });
});
