import type { ActionEntry } from '../../security/action-log.js';
import { UserFacingError } from './ipc-guard.js';

export interface AutostartState {
  /** false in development: only the installed app can register itself. */
  available: boolean;
  enabled: boolean;
}

interface LoginItemApp {
  getLoginItemSettings(options?: { path?: string; args?: string[] }): { openAtLogin: boolean };
  setLoginItemSettings(settings: { openAtLogin: boolean; path?: string; args?: string[] }): void;
}

/**
 * "Запускать вместе с Windows": off by default, a switch of the owner in the Settings. The truth is the system's own entry
 * (the Run key of the user), so there is no second copy that could disagree. No arguments are registered: the launch guard
 * refuses every switch of a normal run. In development nothing is registered (it would register electron.exe).
 */
export function createAutostartService(deps: {
  app: LoginItemApp;
  packaged: boolean;
  actionLog: { append(entry: ActionEntry): void };
  isStopped: () => boolean;
  exePath: string;
}) {
  const read = (): boolean => {
    try {
      return deps.app.getLoginItemSettings({ path: deps.exePath, args: [] }).openAtLogin === true;
    } catch {
      return false;
    }
  };
  const state = (): AutostartState => (deps.packaged ? { available: true, enabled: read() } : { available: false, enabled: false });

  return {
    state,
    async set(value: boolean): Promise<AutostartState> {
      if (typeof value !== 'boolean') throw new UserFacingError('Некорректное значение');
      if (!deps.packaged) throw new UserFacingError('Автозапуск доступен только в установленной версии');
      if (deps.isStopped()) throw new UserFacingError('Всё остановлено: сначала снимите «Остановлено»');
      try {
        deps.app.setLoginItemSettings({ openAtLogin: value, path: deps.exePath, args: [] });
      } catch {
        throw new UserFacingError('Не удалось изменить автозапуск (система отказала)');
      }
      deps.actionLog.append({ tool: 'setting:autostart', args: { value }, decision: 'auto', result: 'changed' });
      return state();
    },
  };
}

export type AutostartService = ReturnType<typeof createAutostartService>;
