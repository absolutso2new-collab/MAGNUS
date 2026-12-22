import { z } from 'zod';
import { accessConfirmSchema, accessLevelSchema, accessRemoveSchema, type PickResult } from '../shared/access.js';
import { CH } from '../shared/channels.js';
import { emptySchema } from '../shared/chat.js';
import { AccessError, AccessFolderError, type AccessService } from './access-service.js';
import { createIpcHandler, UserFacingError, type TrustOptions } from './ipc-guard.js';
import type { IpcMainLike } from './ipc.js';

/**
 * The channels of the access window. `trust` must point at the access window ONLY: the chat window (whose page
 * shows model text) cannot choose folders or turn a level on. The folder path never comes from a page: main opens
 * the system dialog itself. The source of every change is fixed here.
 */
export function registerAccessIpc(deps: {
  ipcMain: IpcMainLike;
  trust: TrustOptions;
  log: { error(msg: string, fields?: Record<string, unknown>): void };
  service: Pick<AccessService, 'state' | 'addFolder' | 'removeFolder' | 'requestEnable' | 'confirmEnable' | 'challenge' | 'cancelEnable' | 'disable'>;
  /** Opens the system folder dialog. Resolves to the chosen path or undefined if it was closed. */
  pickFolder: () => Promise<string | undefined>;
}): void {
  const { ipcMain, trust, log, service } = deps;
  /** A refusal of the service becomes a short message for the owner; anything else stays an internal error. */
  const handler = <I, O>(schema: z.ZodType<I>, run: (input: I) => Promise<O>) =>
    createIpcHandler({
      schema,
      trust,
      log,
      run: async (input: I) => {
        try {
          return await run(input);
        } catch (e) {
          if (e instanceof AccessError || e instanceof AccessFolderError) throw new UserFacingError(e.message);
          throw e;
        }
      },
    });

  ipcMain.handle(CH.accessState, handler(emptySchema, async () => service.state()));
  ipcMain.handle(
    CH.accessPick,
    handler(emptySchema, async (): Promise<PickResult> => {
      const chosen = await deps.pickFolder();
      if (chosen === undefined) return { ok: false, reason: 'cancelled' };
      try {
        return { ok: true, added: await service.addFolder(chosen, 'user') };
      } catch (e) {
        if (e instanceof AccessFolderError) return { ok: false, reason: 'rejected', message: e.message };
        throw e;
      }
    }),
  );
  ipcMain.handle(CH.accessRemove, handler(accessRemoveSchema, async ({ path }) => (await service.removeFolder(path, 'user'), service.state())));
  ipcMain.handle(CH.accessRequest, handler(accessLevelSchema, ({ level }) => service.requestEnable(level)));
  ipcMain.handle(CH.accessConfirm, handler(accessConfirmSchema, ({ level, code }) => service.confirmEnable(level, code)));
  ipcMain.handle(CH.accessChallenge, handler(emptySchema, async () => service.challenge() ?? null));
  ipcMain.handle(CH.accessCancel, handler(emptySchema, () => service.cancelEnable()));
  ipcMain.handle(CH.accessDisable, handler(emptySchema, () => service.disable('user')));
}
