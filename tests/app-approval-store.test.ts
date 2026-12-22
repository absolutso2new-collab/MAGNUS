import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openApprovalStore, type ApprovalRow, type ApprovalStore } from '../src/app/main/approval-store.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

const row = (over: Partial<ApprovalRow> = {}): ApprovalRow => ({
  id: 'a1',
  runId: 'run1',
  toolCallId: 'call1',
  tool: 'write_file',
  argsHash: 'f'.repeat(64),
  argsSummary: JSON.stringify({ path: 'a.txt', bytes: 5 }),
  private: false,
  createdAt: 1000,
  expiresAt: 301_000,
  status: 'pending',
  ...over,
});

describe('approval store (in memory)', () => {
  let store: ApprovalStore;
  beforeEach(async () => void (store = await openApprovalStore({ url: ':memory:' })));
  afterEach(async () => store.close());

  it('saves a request and reads it back', async () => {
    await store.create(row());
    expect(await store.get('a1')).toMatchObject({ id: 'a1', runId: 'run1', toolCallId: 'call1', tool: 'write_file', status: 'pending', private: false });
  });

  it('lists only pending requests, oldest first', async () => {
    await store.create(row({ id: 'b', createdAt: 2000 }));
    await store.create(row({ id: 'a', createdAt: 1000 }));
    await store.create(row({ id: 'c', createdAt: 3000, status: 'declined' }));
    expect((await store.listPending()).map((r) => r.id)).toEqual(['a', 'b']);
  });

  it('resolve changes a pending request exactly once (atomic): the second one loses', async () => {
    await store.create(row());
    expect(await store.resolve('a1', 'approved', 'user', 5000)).toBe(true);
    expect(await store.resolve('a1', 'declined', 'user', 6000)).toBe(false);
    expect(await store.resolve('a1', 'timeout', 'timer', 7000)).toBe(false);
    expect(await store.get('a1')).toMatchObject({ status: 'approved', via: 'user', decidedAt: 5000 });
  });

  it('two closes at the same moment: only one wins', async () => {
    await store.create(row());
    const results = await Promise.all([store.resolve('a1', 'approved', 'user', 1), store.resolve('a1', 'declined', 'user', 1), store.resolve('a1', 'timeout', 'timer', 1)]);
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it('resolving an unknown id is a plain false', async () => {
    expect(await store.resolve('nope', 'approved', 'user', 1)).toBe(false);
  });

  it('a request cannot be closed as "pending" again or with a nonsense status', async () => {
    await store.create(row());
    await expect(store.resolve('a1', 'pending' as never, 'user', 1)).rejects.toThrow();
    await expect(store.resolve('a1', 'whatever' as never, 'user', 1)).rejects.toThrow();
  });

  it('markArgsChanged only works on an approved request', async () => {
    await store.create(row({ id: 'p' }));
    expect(await store.markArgsChanged('p')).toBe(false); // still pending
    await store.create(row({ id: 'q' }));
    await store.resolve('q', 'approved', 'user', 1);
    expect(await store.markArgsChanged('q')).toBe(true);
    expect((await store.get('q'))?.status).toBe('args_changed');
  });

  it('abandonAllPending closes every pending request and returns them; a second call finds nothing', async () => {
    await store.create(row({ id: 'a', createdAt: 1 }));
    await store.create(row({ id: 'b', createdAt: 2 }));
    await store.create(row({ id: 'c', createdAt: 3, status: 'approved' }));
    const closed = await store.abandonAllPending(9000);
    expect(closed.map((r) => r.id)).toEqual(['a', 'b']);
    expect(await store.get('a')).toMatchObject({ status: 'abandoned_on_restart', via: 'restart', decidedAt: 9000 });
    expect((await store.get('c'))?.status).toBe('approved'); // already decided: untouched
    expect(await store.abandonAllPending(9500)).toEqual([]);
    expect(await store.listPending()).toEqual([]);
  });
});

describe('approval store (file: survives a restart)', () => {
  it('a pending request is still there after reopening, and is found by abandonAllPending', async () => {
    const p: TmpProject = makeTmpProject();
    const url = `file:${join(p.root, 'data', 'state.db').replace(/\\/g, '/')}`;
    let store = await openApprovalStore({ url });
    await store.create(row());
    await store.close();
    store = await openApprovalStore({ url });
    expect((await store.listPending()).map((r) => r.id)).toEqual(['a1']);
    expect((await store.abandonAllPending(1)).map((r) => r.id)).toEqual(['a1']);
    await store.close();
    try {
      p.cleanup();
    } catch {
      // libsql keeps the file handle until garbage collection on Windows
    }
  });
});
