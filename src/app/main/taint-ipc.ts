import { CH } from '../shared/channels.js';
import { emptySchema } from '../shared/chat.js';
import { taintClearSchema } from '../shared/access.js';
import { createIpcHandler, type TrustOptions } from './ipc-guard.js';
import type { IpcMainLike } from './ipc.js';
import type { TaintService } from './taint-service.js';

/**
 * The channels for the marked files. `trust` must point at the access window ONLY: the chat window (which shows
 * model text) can neither see nor clear a mark. The source of a change is fixed here.
 */
export function registerTaintIpc(deps: {
  ipcMain: IpcMainLike;
  trust: TrustOptions;
  log: { error(msg: string, fields?: Record<string, unknown>): void };
  taint: Pick<TaintService, 'list' | 'clear'>;
}): void {
  const { ipcMain, trust, log, taint } = deps;
  ipcMain.handle(CH.accessTaintList, createIpcHandler({ schema: emptySchema, trust, log, run: async () => taint.list() }));
  ipcMain.handle(
    CH.accessTaintClear,
    createIpcHandler({
      schema: taintClearSchema,
      trust,
      log,
      run: async ({ path }) => {
        await taint.clear(path, 'user');
        return taint.list();
      },
    }),
  );
}
