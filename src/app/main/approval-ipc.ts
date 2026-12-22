import { CH } from '../shared/channels.js';
import { approvalDecideSchema } from '../shared/approval.js';
import { emptySchema } from '../shared/chat.js';
import type { ApprovalService } from './approval-service.js';
import type { KillService } from './kill-service.js';
import { createIpcHandler, type TrustOptions } from './ipc-guard.js';
import type { IpcMainLike } from './ipc.js';

/**
 * The channels of the approval window. `trust` must point at the approval window ONLY:
 * the chat window (whose page shows model text) cannot read or decide requests.
 * A decision carries only the request id and allow/decline: the arguments and the hash never come from a page.
 */
export function registerApprovalIpc(deps: {
  ipcMain: IpcMainLike;
  trust: TrustOptions;
  log: { error(msg: string, fields?: Record<string, unknown>): void };
  service: Pick<ApprovalService, 'snapshot' | 'decide'>;
  kill: Pick<KillService, 'kill'>;
}): void {
  const { ipcMain, trust, log, service } = deps;
  ipcMain.handle(CH.approvalSnapshot, createIpcHandler({ schema: emptySchema, trust, log, run: async () => service.snapshot() }));
  ipcMain.handle(CH.approvalDecide, createIpcHandler({ schema: approvalDecideSchema, trust, log, run: ({ id, decision, code }) => service.decide(id, decision, 'user', code) }));
  // the emergency stop of the approval window: no payload, the source is fixed here
  ipcMain.handle(
    CH.approvalKill,
    createIpcHandler({
      schema: emptySchema,
      trust,
      log,
      run: async () => {
        await deps.kill.kill('approval_window');
        return {};
      },
    }),
  );
}
