import type { ActionEntry } from '../../security/action-log.js';
import { DEFAULT_MODEL_SET, modelSetSchema, setMembers, type ModelSet } from '../shared/model-set.js';
import { UserFacingError } from './ipc-guard.js';
import type { SettingsStore } from './settings-store.js';

const DIALOG_KEY = 'model_set_dialog';
const DEFAULT_KEY = 'model_set_default';

export interface ModelSetState {
  /** The choice of this dialog, if the owner made one. */
  dialog: ModelSet | undefined;
  default: ModelSet;
  /** What a request uses now: the dialog choice, else the default. */
  effective: ModelSet;
}

const parse = (raw: string | undefined): ModelSet | undefined => {
  if (raw === undefined) return undefined;
  try {
    const r = modelSetSchema.safeParse(JSON.parse(raw));
    return r.success ? (r.data as ModelSet) : undefined;
  } catch {
    return undefined; // a damaged value is "not chosen"
  }
};

/**
 * Which models may answer: the choice of the dialog (kept until "Новый диалог") and the default from the Settings. Stored in the
 * settings of data\state.db. It only narrows the list of models of a request; the keys, the consent and the mode "Приватно" are
 * decided elsewhere and are never widened by it.
 */
export function createModelSetService(deps: {
  settings: Pick<SettingsStore, 'getRaw' | 'setRaw'>;
  actionLog: { append(entry: ActionEntry): void };
  isStopped: () => boolean;
  onChange?: () => void;
}) {
  const read = async (): Promise<ModelSetState> => {
    const dialog = parse(await deps.settings.getRaw(DIALOG_KEY));
    const def = parse(await deps.settings.getRaw(DEFAULT_KEY)) ?? DEFAULT_MODEL_SET;
    return { dialog, default: def, effective: dialog ?? def };
  };
  return {
    get: read,
    async set(scope: 'dialog' | 'default', input: ModelSet): Promise<ModelSetState> {
      if (deps.isStopped()) throw new UserFacingError('Приложение остановлено кнопкой аварийной остановки. Нажмите «Продолжить».');
      const parsed = modelSetSchema.safeParse(input);
      if (!parsed.success) throw new UserFacingError('Такой набор моделей выбрать нельзя.');
      const set = parsed.data as ModelSet;
      await deps.settings.setRaw(scope === 'dialog' ? DIALOG_KEY : DEFAULT_KEY, JSON.stringify(set));
      const members = setMembers(set);
      deps.actionLog.append({ tool: 'setting:model_set', args: { scope, kind: set.kind, models: (members.cloud?.length ?? 0) + (members.local ? 1 : 0) }, decision: 'auto', result: 'changed' });
      deps.onChange?.();
      return read();
    },
    /** "Новый диалог": the dialog goes back to the default. */
    async resetDialog(): Promise<void> {
      await deps.settings.setRaw(DIALOG_KEY, '');
      deps.onChange?.();
    },
  };
}

export type ModelSetService = ReturnType<typeof createModelSetService>;
