import { describe, expect, it, vi } from 'vitest';
import { createKillService } from '../src/app/main/kill-service.js';

// Audit M1: one hanging step must not stop the others; the agent is killed and Write is turned off whatever happens.

const never = () => new Promise<never>(() => undefined);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function setup(over: { killAll?: () => Promise<number>; finishKill?: () => Promise<void>; stepTimeoutMs?: number; watchdogMs?: number } = {}) {
  const calls: string[] = [];
  const journal: any[] = [];
  const svc = createKillService({
    chat: { beginKill: () => void calls.push('abort'), finishKill: over.finishKill ?? (async () => void calls.push('finish')), markStopped: () => void calls.push('stopped'), resume: () => undefined },
    approvals: { killAll: over.killAll ?? (async () => 0) },
    permissions: { forceOff: async () => void calls.push('write_off'), setLock: async () => undefined },
    access: { reset: async () => void calls.push('access_reset') },
    agent: { kill: () => void calls.push('agent_killed') },
    closeApprovalWindow: () => void calls.push('window_closed'),
    shortcuts: { register: () => true, unregister: () => undefined },
    actionLog: { append: (e) => void journal.push(e) },
    onChange: () => undefined,
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    now: () => 1,
    wait: async () => undefined,
    stepTimeoutMs: over.stepTimeoutMs ?? 40,
    watchdogMs: over.watchdogMs ?? 5_000,
  });
  return { svc, calls, journal };
}

describe('kill switch: a hanging step', () => {
  it('approvals that never answer: the report still comes, with write_off, access_reset and agent_killed done', async () => {
    const { svc, calls, journal } = setup({ killAll: never });
    const report = await svc.kill('hotkey');
    expect(report.errors.join(' ')).toMatch(/approvals_rejected.*timed out/);
    expect(report.steps).toEqual(expect.arrayContaining(['write_off', 'access_reset', 'agent_killed']));
    expect(calls).toEqual(expect.arrayContaining(['write_off', 'access_reset', 'agent_killed']));
    expect(journal.some((e) => e.tool === 'kill_switch')).toBe(true);
  });

  it('a finishKill that never ends does not block the rest either', async () => {
    const { svc, calls } = setup({ finishKill: never });
    const report = await svc.kill('button');
    expect(report.errors.join(' ')).toMatch(/run_finished.*timed out/);
    expect(calls).toEqual(expect.arrayContaining(['write_off', 'agent_killed']));
  });

  it('watchdog: even with slow steps, the agent is killed and Write is off after the deadline', async () => {
    const { svc, calls } = setup({ killAll: never, stepTimeoutMs: 10_000, watchdogMs: 50 });
    const pending = svc.kill('hotkey');
    pending.catch(() => undefined);
    await sleep(200);
    expect(calls).toEqual(expect.arrayContaining(['write_off', 'access_reset', 'agent_killed']));
  });

  it('a normal kill does not trigger the watchdog twice (agent killed once)', async () => {
    const { svc, calls } = setup({ watchdogMs: 50 });
    await svc.kill('hotkey');
    await sleep(150);
    expect(calls.filter((c) => c === 'agent_killed')).toHaveLength(1);
  });
});
