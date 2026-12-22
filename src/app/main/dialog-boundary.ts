import type { ActionLog } from '../../security/action-log.js';
import type { SettingsStore } from './settings-store.js';

const KEY = 'dialog_start_id';

/** Where the current dialog begins: the id of the last message of the previous one. Messages up to it are not shown and not sent to a model. */
export interface DialogBoundary {
  read(): Promise<number>;
  write(lastIdOfPrevious: number): Promise<void>;
}

/**
 * The boundary lives in the settings of data state.db. A missing value is 0 ("no boundary"); a damaged one is an error (the chat sends requests without history and says so):
 * Nothing is deleted; the audit entry has no text, only the fact.
 */
export function createDialogBoundary(deps: { settings: Pick<SettingsStore, 'getRaw' | 'setRaw'>; actionLog: Pick<ActionLog, 'append'> }): DialogBoundary {
  return {
    async read() {
      const raw = await deps.settings.getRaw(KEY);
      if (raw === undefined) return 0; // never set: no boundary
      // a damaged value is not "no boundary": the chat must not show the old dialog to the model again by accident (audit finding 7)
      if (!/^\d{1,15}$/.test(raw)) throw new Error('the stored dialog boundary is damaged');
      return Number(raw);
    },
    async write(lastIdOfPrevious) {
      if (!Number.isSafeInteger(lastIdOfPrevious) || lastIdOfPrevious < 0) throw new Error('invalid dialog boundary');
      await deps.settings.setRaw(KEY, String(lastIdOfPrevious));
      deps.actionLog.append({ tool: 'setting:new_dialog', args: {}, decision: 'auto', result: 'changed' });
    },
  };
}
