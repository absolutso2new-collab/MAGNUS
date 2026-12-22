import type { ActionLog } from '../../security/action-log.js';
import type { PermissionKey } from '../../security/permission-settings.js';
import type { KillSource, KillState } from '../shared/chat.js';
import type { Logger } from './agent-client.js';

export type { KillSource, KillState };

/** The emergency stop key. Registered by the main process, so it works with the window minimised or frozen. */
export const KILL_ACCELERATOR = 'Control+Alt+Shift+K';

const HOTKEY_LOCK_REASON = 'Горячая клавиша аварийной остановки Ctrl+Alt+Shift+K не зарегистрирована (возможно, её заняла другая программа). Пока она не заработает, «Запись» заблокирована.';

/** The pause between "everything is cancelled" and the hard stop of the agent process. Never more than this. */
const MAX_GRACE_MS = 2000;
const DEFAULT_GRACE_MS = 1000;
const DEFAULT_STEP_TIMEOUT_MS = 2000;
const DEFAULT_WATCHDOG_MS = 3000;

export interface KillReport {
  alreadyStopped: boolean;
  steps: string[];
  errors: string[];
  rejectedApprovals: number;
}

export interface KillServiceDeps {
  chat: { beginKill(): void; finishKill(): Promise<void>; markStopped(): void; resume(): void };
  /** killAll(abort) cancels the run FIRST (by calling `abort`), then rejects every waiting request as "killed". */
  approvals: { killAll(abortRun: () => void | Promise<void>): Promise<number> };
  permissions: {
    forceOff(key: PermissionKey, source: 'kill'): Promise<void>;
    setLock(key: PermissionKey, reason: string | undefined): Promise<void>;
  };
  /** Optional: the access level goes back to 1 (the chosen folders stay). */
  access?: { reset(source: 'kill'): Promise<void> };
  agent: { kill(): void };
  closeApprovalWindow: () => void;
  shortcuts: { register(accelerator: string, callback: () => void): boolean; unregister(accelerator: string): void };
  actionLog: Pick<ActionLog, 'append'>;
  onChange: (state: KillState) => void;
  log: Logger;
  now: () => number;
  /** Test hook: how the pause is waited (default: a timer). */
  wait?: (ms: number) => Promise<void>;
  /** The pause before the hard stop (default 1 s, at most 2 s). */
  graceMs?: number;
  /** One step that takes longer than this is given up on (recorded as an error) and the next steps go on. Default 2 s. */
  stepTimeoutMs?: number;
  /** After this long the agent is killed and Write is turned off whatever the steps are doing. Default 3 s. */
  watchdogMs?: number;
}

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * The kill switch. One press does, in this order:
 *  1. the app is "stopped" (nothing new can start),
 *  2. the running task is cancelled, THEN every waiting approval request is rejected as "killed",
 *  3. the task ends as "stopped", the approval window is closed,
 *  4. Write is turned off (saved, so it stays off after "Continue") and the access level goes back to 1,
 *  5. registered child processes are stopped (extension point for future MCP servers and launched programs),
 *  6. a short pause, then the agent process is killed hard.
 * Every step is tried even if an earlier one failed. A repeated press is harmless.
 * Knows nothing about Electron.
 */
export function createKillService(deps: KillServiceDeps) {
  const grace = Math.max(0, Math.min(deps.graceMs ?? DEFAULT_GRACE_MS, MAX_GRACE_MS));
  const wait = deps.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const stepTimeout = deps.stepTimeoutMs ?? DEFAULT_STEP_TIMEOUT_MS;
  const watchdogMs = deps.watchdogMs ?? DEFAULT_WATCHDOG_MS;
  const children = new Map<string, () => void | Promise<void>>();

  let stopped = false;
  let stoppedAt: number | undefined;
  let killSource: KillSource | undefined;
  // fail closed: until the key is really registered it counts as missing
  let hotkey: KillState['hotkey'] = 'unavailable';
  let inflight: Promise<KillReport> | undefined;

  const state = (): KillState => ({ stopped, hotkey, ...(stopped && stoppedAt !== undefined ? { stoppedAt } : {}), ...(stopped && killSource ? { source: killSource } : {}) });
  const notify = () => {
    try {
      deps.onChange(state());
    } catch (e) {
      deps.log.warn('kill switch: the window could not be updated', { error: messageOf(e) });
    }
  };

  function tryRegister(): boolean {
    try {
      return deps.shortcuts.register(KILL_ACCELERATOR, () => {
        void kill('hotkey').catch((e) => deps.log.error('kill switch: the kill by hotkey failed', { error: messageOf(e) }));
      });
    } catch (e) {
      deps.log.error('kill switch: registering the hotkey threw', { error: messageOf(e) });
      return false;
    }
  }
  const setWriteLock = async (reason: string | undefined) => {
    try {
      await deps.permissions.setLock('write', reason);
    } catch (e) {
      deps.log.error('kill switch: the Write lock could not be changed', { error: messageOf(e) });
    }
  };

  /** Runs one step; a failure is recorded and never stops the next steps. */
  const makeStepper = (steps: string[], errors: string[]) => async (name: string, fn: () => void | Promise<void>) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timedOut = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`timed out after ${stepTimeout} ms`)), stepTimeout);
      });
      await Promise.race([Promise.resolve().then(fn), timedOut]);
      steps.push(name);
    } catch (e) {
      errors.push(`${name}: ${messageOf(e)}`);
      deps.log.error(`kill switch: step "${name}" failed`, { error: messageOf(e) });
    } finally {
      clearTimeout(timer);
    }
  };

  const journalKill = (source: KillSource, report: KillReport) =>
    deps.actionLog.append({
      tool: 'kill_switch',
      args: { source },
      decision: 'killed',
      result: { alreadyStopped: report.alreadyStopped, steps: report.steps, errors: report.errors, rejectedApprovals: report.rejectedApprovals },
    });

  async function runKill(source: KillSource): Promise<KillReport> {
    const steps: string[] = [];
    const errors: string[] = [];
    const step = makeStepper(steps, errors);
    let rejected = 0;

    // Independent of the steps: if they are slow, the three things that matter are done anyway (each is safe to repeat).
    let finished = false;
    const watchdog = setTimeout(() => {
      if (finished) return;
      deps.log.error('kill switch: the steps are too slow, the watchdog stops the agent and turns Write off');
      errors.push('watchdog: the steps did not finish in time');
      const guard = (fn: () => void | Promise<void>) => void Promise.resolve().then(fn).catch((e) => deps.log.error('kill switch: watchdog step failed', { error: messageOf(e) }));
      guard(() => deps.permissions.forceOff('write', 'kill'));
      if (deps.access) guard(() => deps.access!.reset('kill'));
      guard(() => deps.agent.kill());
    }, watchdogMs);
    watchdog.unref?.();

    await step('chat_stopped', () => deps.chat.markStopped());

    // 1) cancel the run, 2) reject the waiting requests: the abort is the first thing killAll does
    let aborted = false;
    const abortRun = async () => {
      if (aborted) return;
      aborted = true;
      await step('run_cancelled', () => deps.chat.beginKill());
    };
    await step('approvals_rejected', async () => {
      rejected = await deps.approvals.killAll(abortRun);
    });
    await abortRun(); // if killAll failed before it got to the abort, the run is cancelled now
    await step('run_finished', () => deps.chat.finishKill());
    await step('approval_window_closed', () => deps.closeApprovalWindow());
    await step('write_off', () => deps.permissions.forceOff('write', 'kill'));
    if (deps.access) await step('access_reset', () => deps.access!.reset('kill'));

    const stops = [...children.entries()].map(([name, stop]) => step(`child_stopped:${name}`, () => stop()));
    await Promise.all(stops);

    await wait(grace); // a short pause, then the hard stop
    await step('agent_killed', () => deps.agent.kill());
    finished = true;
    clearTimeout(watchdog);

    const report: KillReport = { alreadyStopped: false, steps, errors, rejectedApprovals: rejected };
    journalKill(source, report);
    return report;
  }

  /** Already stopped: nothing is cancelled again, but the safe state is made sure of and the press is journaled. */
  async function ensureStopped(source: KillSource): Promise<KillReport> {
    const steps: string[] = [];
    const errors: string[] = [];
    const step = makeStepper(steps, errors);
    await step('write_off', () => deps.permissions.forceOff('write', 'kill'));
    if (deps.access) await step('access_reset', () => deps.access!.reset('kill'));
    await step('approval_window_closed', () => deps.closeApprovalWindow());
    await step('agent_killed', () => deps.agent.kill());
    const report: KillReport = { alreadyStopped: true, steps, errors, rejectedApprovals: 0 };
    journalKill(source, report);
    return report;
  }

  function kill(source: KillSource): Promise<KillReport> {
    if (inflight) return inflight; // a second press while the first is working: the same work
    if (stopped) return ensureStopped(source);
    stopped = true; // synchronously: from this moment nothing new can start
    stoppedAt = deps.now();
    killSource = source;
    // the first trace goes down before any step: if the app dies in the middle, the journal still shows that a kill began
    try {
      deps.actionLog.append({ tool: 'kill_switch_started', args: { source }, decision: 'killed', result: 'started' });
    } catch (e) {
      deps.log.error('kill switch: the early journal entry failed', { error: messageOf(e) });
    }
    notify();
    inflight = runKill(source).finally(() => {
      inflight = undefined;
      notify();
    });
    return inflight;
  }

  return {
    state,

    /** Registers the hotkey. If it cannot be registered, Write is locked until it works or the owner confirms. */
    start(): void {
      if (tryRegister()) {
        hotkey = 'registered';
        notify();
        return;
      }
      hotkey = 'unavailable';
      deps.log.error(`kill switch: the hotkey ${KILL_ACCELERATOR} could not be registered; Write is blocked until it is or the owner confirms`);
      deps.actionLog.append({ tool: 'kill_switch_hotkey', args: { accelerator: KILL_ACCELERATOR }, decision: 'denied', result: 'not registered' });
      void setWriteLock(HOTKEY_LOCK_REASON);
      notify();
    },

    async retryHotkey(): Promise<void> {
      if (hotkey === 'registered') return;
      if (!tryRegister()) {
        deps.log.warn('kill switch: the hotkey is still not available');
        return;
      }
      hotkey = 'registered';
      await setWriteLock(undefined);
      notify();
    },

    /** The owner knowingly goes on without the key (until the next start). */
    async continueWithoutHotkey(): Promise<void> {
      if (hotkey !== 'unavailable') return;
      hotkey = 'waived';
      deps.actionLog.append({ tool: 'kill_switch_hotkey_waived', args: { accelerator: KILL_ACCELERATOR }, decision: 'auto', result: 'continuing without the hotkey until restart' });
      await setWriteLock(undefined);
      notify();
    },

    kill,

    /** "Продолжить": the only way out of "stopped". Write stays off; the interrupted task is not resumed. */
    async resume(source: 'button'): Promise<void> {
      if (inflight) await inflight.catch(() => undefined);
      if (!stopped) return;
      stopped = false;
      stoppedAt = undefined;
      killSource = undefined;
      deps.chat.resume();
      deps.actionLog.append({ tool: 'kill_switch_resume', args: { source }, decision: 'auto', result: 'resumed' });
      notify();
    },

    /**
     * Extension point: anything that starts a child process later (MCP servers, launched programs) registers
     * how to stop it here. A kill calls every `stop`; one that throws does not block the others.
     */
    registerStoppable(name: string, stop: () => void | Promise<void>): () => void {
      children.set(name, stop);
      return () => void children.delete(name);
    },

    stop(): void {
      try {
        deps.shortcuts.unregister(KILL_ACCELERATOR);
      } catch (e) {
        deps.log.warn('kill switch: the hotkey could not be released', { error: messageOf(e) });
      }
    },
  };
}

export type KillService = ReturnType<typeof createKillService>;
