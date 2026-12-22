import path from 'node:path';
import type { ActionLog } from '../../security/action-log.js';
import { bindRealPath, hashToolArgs } from '../../security/approval-hash.js';
import { MAX_CODE_ATTEMPTS, codesMatch, newCode, renderChallenge, type Rand } from '../../security/owner-challenge.js';
import type { ApprovalDecisionMessage } from '../shared/agent-protocol.js';
import type { ApprovalPreview, ApprovalSnapshot, ApprovalView, DecideResult } from '../shared/approval.js';
import type { Logger } from './agent-client.js';
import type { ApprovalRow, ApprovalStore } from './approval-store.js';

export interface ApprovalServiceDeps {
  store: ApprovalStore;
  actionLog: Pick<ActionLog, 'append'>;
  agent: { decideApproval(message: ApprovalDecisionMessage): void };
  buildPreview: (tool: string, args: unknown) => ApprovalPreview;
  ui: { update(snapshot: ApprovalSnapshot): void; show(): void; notifyUser(title: string, body: string): void };
  /** A plain message for the user in the chat (also when the request was closed without an answer). */
  notice: (runId: string, text: string, isPrivate: boolean) => Promise<void> | void;
  now: () => number;
  newId: () => string;
  log: Logger;
  /** How long a request waits (default 5 minutes). */
  ttlMs?: number;
  /** Allow is refused for this long after the request appeared (default 1.5 s). */
  armMs?: number;
  tickMs?: number;
  /** False when the permission for this tool is off now: such a request is closed at once, nobody is asked. */
  toolAllowed?: (tool: string) => boolean;
  /** F2: while `required()` is true (an agent may have a program running), Allow needs the code that only the owner sees. */
  challenge?: { required: () => boolean; rand?: Rand };
}

interface Entry {
  row: ApprovalRow;
  preview: ApprovalPreview;
  view: ApprovalView;
  /** The code of this request: stays in main, only its picture is in the view. */
  code?: string;
  wrong: number;
}

type Final = 'approved' | 'declined' | 'timeout' | 'killed' | 'permission_revoked';
const JOURNAL_DECISION = { approved: 'approved', declined: 'declined', timeout: 'timeout', killed: 'killed', permission_revoked: 'permission_revoked' } as const;
const REVOKED_REASON = 'The permission for this action was revoked by the owner. The action was not performed.';

/**
 * The list of requests waiting for the owner, their timer and every way they end.
 * The window shows what this service built from the real arguments. Every end is recorded in our list and in
 * the actions journal (also a manual Decline), and the user gets a plain message in the chat.
 * Knows nothing about Electron.
 */
export function createApprovalService(deps: ApprovalServiceDeps) {
  const ttlMs = deps.ttlMs ?? 5 * 60_000;
  const armMs = deps.armMs ?? 1500;
  const pending = new Map<string, Entry>();
  const listeners: ((e: { runId: string; remainingForRun: number }) => void)[] = [];
  let timer: ReturnType<typeof setInterval> | undefined;

  const snapshot = (): ApprovalSnapshot => ({
    views: [...pending.values()].map((e) => e.view).sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1)),
    now: deps.now(),
  });
  const refreshUi = () => {
    try {
      deps.ui.update(snapshot());
    } catch (e) {
      deps.log.warn('approvals: the window could not be updated', { error: e instanceof Error ? e.message : String(e) });
    }
  };

  const whatOf = (tool: string, p: { path?: string | undefined }) => (tool === 'write_file' ? `запись файла «${p.path ? path.basename(p.path) : 'без имени'}»` : `действие «${tool}»`);

  /** The journal never blocks a decision: a failed write is only logged (audit N2, N11). */
  const safeAppend = (entry: Parameters<ApprovalServiceDeps['actionLog']['append']>[0]) => {
    try {
      deps.actionLog.append(entry);
    } catch (e) {
      deps.log.error('approvals: the journal could not be written', { error: e instanceof Error ? e.message : String(e) });
    }
  };
  const journalDecision = (decision: keyof typeof JOURNAL_DECISION | 'abandoned_on_restart' | 'denied', row: ApprovalRow, p: { path?: string | undefined; bytes?: number | undefined; mode?: string | undefined }, via: string, result?: unknown) =>
    safeAppend({
      tool: row.tool,
      args: { approvalId: row.id, ...(p.path ? { path: p.path } : {}), ...(p.bytes !== undefined ? { bytes: p.bytes } : {}), ...(p.mode ? { mode: p.mode } : {}), argsHash: row.argsHash },
      decision: decision as never,
      result: result ?? { event: 'decision', via },
      taskId: row.runId,
    });

  const journalIgnored = (id: string, why: string) =>
    safeAppend({ tool: 'approval', args: { approvalId: id }, decision: 'ignored', result: why });

  const tellAgent = (m: ApprovalDecisionMessage) => {
    try {
      deps.agent.decideApproval(m);
    } catch (e) {
      deps.log.error('approvals: the agent could not be told about the decision', { error: e instanceof Error ? e.message : String(e) });
    }
  };
  const say = async (runId: string, text: string, isPrivate: boolean) => {
    try {
      await deps.notice(runId, text, isPrivate);
    } catch (e) {
      deps.log.error('approvals: the notice could not be saved', { error: e instanceof Error ? e.message : String(e) });
    }
  };

  /** Closes one request exactly once: our list first (atomic), then the journal, the agent, the chat. */
  async function finish(
    e: Entry,
    status: Final,
    via: string,
    how: { toAgent: 'allow' | 'decline' | null; reason?: string; notice?: string },
  ): Promise<boolean> {
    const ok = await deps.store.resolve(e.row.id, status, via, deps.now());
    if (!ok) {
      journalIgnored(e.row.id, 'already decided');
      return false;
    }
    pending.delete(e.row.id);
    journalDecision(JOURNAL_DECISION[status], e.row, e.preview, via);
    if (how.toAgent) {
      tellAgent({
        runId: e.row.runId,
        toolCallId: e.row.toolCallId,
        approvalId: e.row.id,
        decision: how.toAgent,
        argsHash: e.row.argsHash,
        ...(how.reason ? { reason: how.reason } : {}),
      });
    }
    if (how.notice) await say(e.row.runId, how.notice, e.row.private);
    refreshUi();
    const remainingForRun = [...pending.values()].filter((x) => x.row.runId === e.row.runId).length;
    for (const l of listeners) l({ runId: e.row.runId, remainingForRun });
    return true;
  }

  const giveCode = (e: Entry) => {
    e.code = newCode(deps.challenge?.rand);
    e.view.challenge = renderChallenge(e.code, deps.challenge?.rand);
  };

  const summaryOf = (e: Entry) => JSON.stringify({ path: e.preview.path, bytes: e.preview.bytes, mode: e.preview.mode });

  return {
    async request(req: { runId: string; private: boolean; toolCallId: string; tool: string; args: unknown }): Promise<ApprovalView> {
      const createdAt = deps.now();
      const preview = deps.buildPreview(req.tool, req.args);
      // bound to the real path the window shows (links resolved), so a path swapped later no longer matches
      const argsHash = hashToolArgs(req.tool, bindRealPath(req.tool, req.args, preview.path));
      const row: ApprovalRow = {
        id: deps.newId(),
        runId: req.runId,
        toolCallId: req.toolCallId,
        tool: req.tool,
        argsHash,
        argsSummary: '',
        private: req.private,
        createdAt,
        expiresAt: createdAt + ttlMs,
        status: 'pending',
      };
      const view: ApprovalView = {
        id: row.id,
        runId: row.runId,
        tool: row.tool,
        hashShort: argsHash.slice(0, 12),
        createdAt,
        expiresAt: row.expiresAt,
        armedAt: createdAt + armMs,
        private: row.private,
        preview,
      };
      const entry: Entry = { row, preview, view, wrong: 0 };
      if (deps.challenge?.required()) giveCode(entry);
      row.argsSummary = summaryOf(entry);
      await deps.store.create(row);
      pending.set(row.id, entry);
      if (deps.toolAllowed && !deps.toolAllowed(req.tool)) {
        // the permission was turned off before this request arrived: nobody is asked, nothing can be approved
        await finish(entry, 'permission_revoked', 'permission', {
          toAgent: 'decline',
          reason: REVOKED_REASON,
          notice: `Право отозвано: запрос на ${whatOf(row.tool, preview)} закрыт без вопроса. Действие не выполнено.`,
        });
        return view;
      }
      refreshUi();
      try {
        deps.ui.show();
        deps.ui.notifyUser('M.A.G.N.U.S: нужно ваше решение', `${preview.title}${preview.path ? `: ${path.basename(preview.path)}` : ''}`);
      } catch (e) {
        deps.log.warn('approvals: the window could not be shown', { error: e instanceof Error ? e.message : String(e) });
      }
      return view;
    },

    async decide(id: string, decision: 'allow' | 'decline', via = 'user', code?: string): Promise<DecideResult> {
      const e = pending.get(id);
      if (!e) {
        const known = await deps.store.get(id);
        journalIgnored(id, known ? `already ${known.status}` : 'unknown request');
        return { ok: false, reason: known ? 'closed' : 'unknown' };
      }
      const what = whatOf(e.row.tool, e.preview);
      if (decision === 'allow') {
        if (deps.toolAllowed && !deps.toolAllowed(e.row.tool)) {
          // the right was turned off after the request was made and nobody closed it: the click cannot allow anything
          await finish(e, 'permission_revoked', 'permission', {
            toAgent: 'decline',
            reason: REVOKED_REASON,
            notice: `Право отозвано: запрос на ${what} закрыт. Действие не выполнено.`,
          });
          return { ok: false, reason: 'closed' };
        }
        if (deps.now() < e.view.armedAt) return { ok: false, reason: 'too_early' };
        if (!e.preview.allowable) return { ok: false, reason: 'not_allowable' };
        if (e.code === undefined && deps.challenge?.required()) {
          // the code became necessary after the request was made: it is shown now, this click approves nothing
          giveCode(e);
          refreshUi();
          return { ok: false, reason: 'code_required' };
        }
        if (e.code !== undefined) {
          if (code === undefined || code === '') return { ok: false, reason: 'code_required' };
          if (!codesMatch(e.code, code)) {
            e.wrong++;
            journalIgnored(id, `wrong code (${e.wrong})`);
            if (e.wrong >= MAX_CODE_ATTEMPTS) {
              await finish(e, 'declined', 'bad_code', {
                toAgent: 'decline',
                reason: 'The owner did not confirm the action: the code was wrong. It was not performed.',
                notice: `Запрос на ${what} отклонён: три раза введён неверный код. Действие не выполнено.`,
              });
              return { ok: false, reason: 'locked' };
            }
            return { ok: false, reason: 'bad_code' };
          }
        }
        const ok = await finish(e, 'approved', via, { toAgent: 'allow' });
        return ok ? { ok: true } : { ok: false, reason: 'closed' };
      }
      const ok = await finish(e, 'declined', via, {
        toAgent: 'decline',
        reason: 'The owner declined this action. It was not performed.',
        notice: `Вы отклонили запрос на ${what}. Действие не выполнено.`,
      });
      return ok ? { ok: true } : { ok: false, reason: 'closed' };
    },

    /** Declines every request whose time is up. Called every second by the timer (also while the window is hidden). */
    async expireDue(): Promise<number> {
      const due = [...pending.values()].filter((e) => deps.now() >= e.row.expiresAt);
      let n = 0;
      for (const e of due) {
        const ok = await finish(e, 'timeout', 'timer', {
          toAgent: 'decline',
          reason: 'Approval timeout: nobody answered in time. The action was not performed.',
          notice: `Запрос на ${whatOf(e.row.tool, e.preview)} отклонён: вы не ответили за ${Math.round(ttlMs / 60_000)} минут. Действие не выполнено.`,
        });
        if (ok) n++;
      }
      return n;
    },

    /** The owner turned off the permission for `tool`: every request waiting for it is closed as "permission_revoked". */
    async revokeTool(tool: string): Promise<number> {
      let n = 0;
      for (const e of [...pending.values()].filter((x) => x.row.tool === tool)) {
        const ok = await finish(e, 'permission_revoked', 'permission', {
          toAgent: 'decline',
          reason: REVOKED_REASON,
          notice: `Право отозвано: запрос на ${whatOf(e.row.tool, e.preview)} отменён. Действие не выполнено.`,
        });
        if (ok) n++;
      }
      return n;
    },

    /** The access level changed: every waiting write outside the sandbox is closed as declined (the agent is told). */
    async closeOutsideSandbox(why: 'level_changed'): Promise<number> {
      let n = 0;
      for (const e of [...pending.values()].filter((x) => x.preview.outsideSandbox === true)) {
        const ok = await finish(e, 'declined', why, {
          toAgent: 'decline',
          reason: 'The access level changed. The action was not performed.',
          notice: `Уровень доступа изменился: запрос на ${whatOf(e.row.tool, e.preview)} отклонён. Действие не выполнено.`,
        });
        if (ok) n++;
      }
      return n;
    },

    /** Kill switch: the run is cancelled FIRST, then every waiting request is declined as "killed". */
    async killAll(abortRun: () => void | Promise<void>): Promise<number> {
      try {
        await abortRun();
      } catch (e) {
        deps.log.error('approvals: cancelling the run failed, the requests are closed anyway', { error: e instanceof Error ? e.message : String(e) });
      }
      let n = 0;
      for (const e of [...pending.values()]) {
        const ok = await finish(e, 'killed', 'kill', { toAgent: null, notice: `Аварийная остановка: запрос на ${whatOf(e.row.tool, e.preview)} отклонён. Действие не выполнено.` });
        if (ok) n++;
      }
      return n;
    },

    /** The task was stopped by the user, or the agent process ended: its requests can never be answered. */
    async closeForRun(runId: string, reason: 'stopped' | 'agent_ended'): Promise<void> {
      for (const e of [...pending.values()].filter((x) => x.row.runId === runId)) {
        const what = whatOf(e.row.tool, e.preview);
        if (reason === 'stopped') await finish(e, 'declined', 'stop', { toAgent: null, notice: `Вы остановили задачу: запрос на ${what} отменён. Действие не выполнено.` });
        else await finish(e, 'killed', 'agent_ended', { toAgent: null, notice: `Агент завершил работу: запрос на ${what} закрыт. Действие не выполнено.` });
      }
    },

    /**
     * At start: whatever was waiting when the app last stopped is closed in our list and the journal only.
     * Nothing is sent to Mastra (that would start a model), nothing is executed, the Mastra snapshot stays where it is.
     */
    async abandonOnStart(): Promise<number> {
      const rows = await deps.store.abandonAllPending(deps.now());
      for (const row of rows) {
        let p: { path?: string; bytes?: number; mode?: string } = {};
        try {
          p = JSON.parse(row.argsSummary) as typeof p;
        } catch {
          // a damaged summary: the journal entry still has the id and the hash
        }
        journalDecision('abandoned_on_restart', row, p, 'restart');
        await say(row.runId, `Приложение было перезапущено, пока запрос на ${whatOf(row.tool, p)} ждал ответа. Запрос закрыт, действие не выполнено.`, row.private);
      }
      pending.clear();
      refreshUi();
      return rows.length;
    },

    /** The agent found that the arguments changed after the approval and cancelled the execution. */
    async argsChanged(approvalId: string): Promise<void> {
      if (!(await deps.store.markArgsChanged(approvalId))) return;
      const row = await deps.store.get(approvalId);
      if (!row) return;
      let p: { path?: string; bytes?: number; mode?: string } = {};
      try {
        p = JSON.parse(row.argsSummary) as typeof p;
      } catch {
        // see above
      }
      journalDecision('denied', row, p, 'agent', 'args changed after approval: execution cancelled');
      await say(row.runId, `Запись отменена: аргументы изменились после показа (${whatOf(row.tool, p)}). Действие не выполнено.`, row.private);
    },

    snapshot,
    pendingCount: () => pending.size,
    onResolved(listener: (e: { runId: string; remainingForRun: number }) => void): void {
      listeners.push(listener);
    },
    start(): void {
      if (timer) return;
      timer = setInterval(() => void this.expireDue().catch((e) => deps.log.error('approvals: the timer failed', { error: e instanceof Error ? e.message : String(e) })), deps.tickMs ?? 1000);
      (timer as { unref?: () => void }).unref?.();
    },
    stop(): void {
      if (timer) clearInterval(timer);
      timer = undefined;
    },
  };
}

export type ApprovalService = ReturnType<typeof createApprovalService>;
