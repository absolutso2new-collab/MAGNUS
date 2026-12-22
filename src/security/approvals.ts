/**
 * Fail-closed approvals. Mastra has no approval timeout: a suspended run waits forever.
 * We add one: runs that stay unanswered longer than the TTL are declined.
 */
import type { ActionLog } from './action-log.js';

export const APPROVAL_TTL_MS = 5 * 60_000;
export const SWEEP_INTERVAL_MS = 60_000;

export interface SuspendedToolCall {
  toolCallId?: string;
  toolName?: string;
  args?: unknown;
  requiresApproval: boolean;
}

export interface SuspendedRun {
  runId: string;
  status: 'suspended';
  threadId?: string;
  resourceId?: string;
  suspendedAt: Date;
  toolCalls: SuspendedToolCall[];
}

/** The slice of Mastra's Agent that the sweeper needs (easy to fake in tests). */
export interface ApprovalAgent {
  listSuspendedRuns(): Promise<{ runs: SuspendedRun[]; total: number }>;
  declineToolCall(opts: { runId: string; toolCallId?: string; reason?: string }): Promise<unknown>;
}

/** Boundary counts as expired; an unreadable or future timestamp is expired too. */
export function isExpired(suspendedAt: Date, now: Date, ttlMs: number): boolean {
  const t = suspendedAt.getTime();
  if (Number.isNaN(t) || t > now.getTime()) return true;
  return now.getTime() - t >= ttlMs;
}

export interface SweepResult {
  declined: string[];
  failed: { runId: string; error: string }[];
  listError?: string;
}

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export async function sweepPendingApprovals(opts: {
  agent: ApprovalAgent;
  ttlMs: number;
  now: () => Date;
  log: Pick<ActionLog, 'append'>;
}): Promise<SweepResult> {
  const result: SweepResult = { declined: [], failed: [] };
  let runs: SuspendedRun[];
  try {
    runs = (await opts.agent.listSuspendedRuns()).runs;
  } catch (e) {
    result.listError = msg(e);
    return result;
  }

  for (const run of runs) {
    if (!isExpired(run.suspendedAt, opts.now(), opts.ttlMs)) continue;
    let allOk = true;
    for (const call of run.toolCalls.filter((c) => c.requiresApproval)) {
      const tool = call.toolName ?? 'unknown';
      try {
        // the reason goes back to the model, so it must not contain the call arguments
        await opts.agent.declineToolCall({
          runId: run.runId,
          ...(call.toolCallId === undefined ? {} : { toolCallId: call.toolCallId }),
          reason: 'Approval timeout: nobody answered in time, the action was not performed',
        });
        opts.log.append({ tool, args: call.args ?? {}, decision: 'timeout', result: 'declined: approval timeout' });
      } catch (e) {
        allOk = false;
        result.failed.push({ runId: run.runId, error: msg(e) });
        opts.log.append({ tool, args: call.args ?? {}, decision: 'timeout', result: `decline failed: ${msg(e)}` });
      }
    }
    if (allOk) result.declined.push(run.runId);
  }
  return result;
}

/** Runs `sweep` now (leftovers from a previous process) and then every intervalMs, never overlapping. */
export function startApprovalSweeper(opts: { sweep: () => Promise<unknown>; intervalMs: number }): { stop(): void } {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await opts.sweep();
    } catch {
      // a failed sweep must not kill the timer; the next tick tries again
    } finally {
      running = false;
    }
  };
  void tick();
  const timer = setInterval(() => void tick(), opts.intervalMs);
  timer.unref?.();
  return { stop: () => clearInterval(timer) };
}
