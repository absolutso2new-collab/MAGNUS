import { randomUUID } from 'node:crypto';
import { hashToolArgs } from '../../../security/approval-hash.js';

export type OwnerAnswer = 'allow' | 'decline' | 'timeout';

interface Waiting {
  tool: string;
  args: unknown;
  id?: string;
  timer?: { cancel(): void };
  done(answer: OwnerAnswer): void;
}

const PREFIX = 'owner-ask-';

/**
 * Asks the owner through the existing approval window, from main, while a tool of the computer waits: mouse only, armed after 1.5 s by the
 * main clock, out of reach of the chat window and of the agent. The decision comes back here instead of to the agent process.
 */
export function createOwnerAsk(deps: {
  approvals: {
    request(r: { runId: string; private: boolean; toolCallId: string; tool: string; args: Record<string, unknown> }): Promise<{ id: string }>;
    decide(id: string, decision: 'allow' | 'decline', via: string): Promise<unknown>;
  };
  setTimer?: (fn: () => void, ms: number) => { cancel(): void };
  /** A run is waiting for the owner: the chat shows it. */
  onWaiting?: (runId: string) => void;
}) {
  const setTimer = deps.setTimer ?? ((fn: () => void, ms: number) => {
    const t = setTimeout(fn, ms);
    t.unref?.();
    return { cancel: () => clearTimeout(t) };
  });
  const waiting = new Map<string, Waiting>();

  return {
    async ask(req: { runId: string; private: boolean; tool: string; args: Record<string, unknown>; timeoutMs?: number }): Promise<OwnerAnswer> {
      const toolCallId = `${PREFIX}${randomUUID()}`;
      return new Promise<OwnerAnswer>((resolve) => {
        const w: Waiting = {
          tool: req.tool,
          args: req.args,
          done: (answer) => {
            waiting.delete(toolCallId);
            w.timer?.cancel();
            resolve(answer);
          },
        };
        waiting.set(toolCallId, w);
        deps.onWaiting?.(req.runId);
        deps.approvals
          .request({ runId: req.runId, private: req.private, toolCallId, tool: req.tool, args: req.args })
          .then((view) => {
            w.id = view.id;
            if (req.timeoutMs !== undefined && waiting.has(toolCallId)) {
              w.timer = setTimer(() => {
                w.done('timeout');
                void deps.approvals.decide(view.id, 'decline', 'timer').catch(() => undefined);
              }, req.timeoutMs);
            }
          })
          .catch(() => w.done('decline'));
      });
    },
    /** A decision of the approval service. True when it was ours; a call of the agent process goes on to the agent as before. */
    onDecision(m: { runId: string; toolCallId: string; approvalId: string; decision: 'allow' | 'decline'; argsHash: string }): boolean {
      if (!m.toolCallId.startsWith(PREFIX)) return false;
      const w = waiting.get(m.toolCallId);
      if (!w) return true;
      w.done(m.decision === 'allow' && m.argsHash === hashToolArgs(w.tool, w.args) ? 'allow' : 'decline');
      return true;
    },
  };
}

export type OwnerAsk = ReturnType<typeof createOwnerAsk>;
