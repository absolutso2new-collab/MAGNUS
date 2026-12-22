import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isExpired, startApprovalSweeper, sweepPendingApprovals, type SuspendedRun } from '../src/security/approvals.js';

const MIN = 60_000;
const TTL = 5 * MIN;
const T0 = new Date('2026-10-27T12:00:00Z');

function run(runId: string, ageMs: number, extra: Partial<SuspendedRun['toolCalls'][number]> = {}): SuspendedRun {
  return {
    runId,
    status: 'suspended',
    suspendedAt: new Date(T0.getTime() - ageMs),
    toolCalls: [{ toolCallId: `${runId}-tc`, toolName: 'write_file', requiresApproval: true, args: { path: 'a.txt' }, ...extra }],
  };
}

function fakeAgent(runs: SuspendedRun[]) {
  return {
    listSuspendedRuns: vi.fn(async () => ({ runs, total: runs.length })),
    declineToolCall: vi.fn(async (_: { runId: string; toolCallId?: string; reason?: string }) => undefined),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
});
afterEach(() => vi.useRealTimers());

describe('isExpired', () => {
  it('not expired before the TTL', () => {
    expect(isExpired(new Date(T0.getTime() - (TTL - 1)), T0, TTL)).toBe(false);
  });
  it('expired exactly at the TTL (boundary is fail-closed)', () => {
    expect(isExpired(new Date(T0.getTime() - TTL), T0, TTL)).toBe(true);
  });
  it('an unreadable or future timestamp counts as expired', () => {
    expect(isExpired(new Date('nope'), T0, TTL)).toBe(true);
    expect(isExpired(new Date(T0.getTime() + 10 * MIN), T0, TTL)).toBe(true);
  });
});

describe('sweepPendingApprovals (no real waiting: clock is fake)', () => {
  it('declines runs older than the TTL and logs a "timeout" decision', async () => {
    const agent = fakeAgent([run('old', TTL + MIN)]);
    const log = { append: vi.fn() };
    const r = await sweepPendingApprovals({ agent, ttlMs: TTL, now: () => new Date(), log });
    expect(agent.declineToolCall).toHaveBeenCalledWith(expect.objectContaining({ runId: 'old', toolCallId: 'old-tc', reason: expect.stringMatching(/timeout/i) }));
    expect(r.declined).toEqual(['old']);
    expect(log.append).toHaveBeenCalledWith(expect.objectContaining({ tool: 'write_file', decision: 'timeout' }));
  });

  it('leaves fresh requests alone', async () => {
    const agent = fakeAgent([run('fresh', 1 * MIN)]);
    const r = await sweepPendingApprovals({ agent, ttlMs: TTL, now: () => new Date(), log: { append: vi.fn() } });
    expect(agent.declineToolCall).not.toHaveBeenCalled();
    expect(r.declined).toEqual([]);
  });

  it('as time advances the same request becomes expired', async () => {
    const agent = fakeAgent([run('r', 1 * MIN)]);
    const args = { agent, ttlMs: TTL, now: () => new Date(), log: { append: vi.fn() } };
    await sweepPendingApprovals(args);
    expect(agent.declineToolCall).not.toHaveBeenCalled();
    vi.advanceTimersByTime(5 * MIN);
    await sweepPendingApprovals(args);
    expect(agent.declineToolCall).toHaveBeenCalledTimes(1);
  });

  it('does not touch suspensions that are not approval requests', async () => {
    const agent = fakeAgent([run('s', 10 * TTL, { requiresApproval: false })]);
    await sweepPendingApprovals({ agent, ttlMs: TTL, now: () => new Date(), log: { append: vi.fn() } });
    expect(agent.declineToolCall).not.toHaveBeenCalled();
  });

  it('declines every approval-requiring call of an expired run', async () => {
    const r1 = run('multi', 2 * TTL);
    r1.toolCalls.push({ toolCallId: 'second', toolName: 'write_file', requiresApproval: true });
    const agent = fakeAgent([r1]);
    await sweepPendingApprovals({ agent, ttlMs: TTL, now: () => new Date(), log: { append: vi.fn() } });
    expect(agent.declineToolCall).toHaveBeenCalledTimes(2);
  });

  it('one failing decline does not stop the others, and is reported', async () => {
    const agent = fakeAgent([run('a', 2 * TTL), run('b', 2 * TTL)]);
    agent.declineToolCall.mockRejectedValueOnce(new Error('storage down'));
    const r = await sweepPendingApprovals({ agent, ttlMs: TTL, now: () => new Date(), log: { append: vi.fn() } });
    expect(agent.declineToolCall).toHaveBeenCalledTimes(2);
    expect(r.declined).toEqual(['b']);
    expect(r.failed).toEqual([{ runId: 'a', error: 'storage down' }]);
  });

  it('if the list cannot be read, it reports the error instead of throwing (the sweeper must keep running)', async () => {
    const agent = fakeAgent([]);
    agent.listSuspendedRuns.mockRejectedValueOnce(new Error('db locked'));
    const r = await sweepPendingApprovals({ agent, ttlMs: TTL, now: () => new Date(), log: { append: vi.fn() } });
    expect(r.listError).toBe('db locked');
  });

  it('the log entry never contains secrets from the arguments', async () => {
    const agent = fakeAgent([run('s', 2 * TTL, { args: { content: 'key AIzaSyA1234567890abcdefghijklmnopqrstuv' } })]);
    const entries: unknown[] = [];
    await sweepPendingApprovals({ agent, ttlMs: TTL, now: () => new Date(), log: { append: (e: unknown) => void entries.push(e) } });
    // the sweeper hands args to the log; the log is responsible for redaction (see action-log tests),
    // but the sweeper must not add the raw args anywhere else, e.g. into the decline reason
    expect(JSON.stringify(agent.declineToolCall.mock.calls)).not.toContain('AIzaSy');
  });
});

describe('startApprovalSweeper (restart scenario)', () => {
  it('sweeps immediately on start, so requests left over from a previous process are handled at once', async () => {
    const sweep = vi.fn(async () => undefined);
    const s = startApprovalSweeper({ sweep, intervalMs: MIN });
    await vi.advanceTimersByTimeAsync(0);
    expect(sweep).toHaveBeenCalledTimes(1);
    s.stop();
  });

  it('then repeats on the interval', async () => {
    const sweep = vi.fn(async () => undefined);
    const s = startApprovalSweeper({ sweep, intervalMs: MIN });
    await vi.advanceTimersByTimeAsync(3 * MIN);
    expect(sweep).toHaveBeenCalledTimes(4);
    s.stop();
  });

  it('keeps going after a sweep throws', async () => {
    const sweep = vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValue(undefined);
    const s = startApprovalSweeper({ sweep, intervalMs: MIN });
    await vi.advanceTimersByTimeAsync(2 * MIN);
    expect(sweep.mock.calls.length).toBeGreaterThanOrEqual(3);
    s.stop();
  });

  it('does not start a new sweep while the previous one is still running', async () => {
    let release!: () => void;
    const sweep = vi.fn(() => new Promise<void>((res) => (release = res)));
    const s = startApprovalSweeper({ sweep, intervalMs: MIN });
    await vi.advanceTimersByTimeAsync(5 * MIN);
    expect(sweep).toHaveBeenCalledTimes(1);
    release();
    s.stop();
  });

  it('stop() ends the timer', async () => {
    const sweep = vi.fn(async () => undefined);
    const s = startApprovalSweeper({ sweep, intervalMs: MIN });
    await vi.advanceTimersByTimeAsync(0);
    s.stop();
    await vi.advanceTimersByTimeAsync(10 * MIN);
    expect(sweep).toHaveBeenCalledTimes(1);
  });
});
