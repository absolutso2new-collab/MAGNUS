import type { ActionEntry } from '../../../security/action-log.js';

const KEY = 'auto_mode';

export interface AutoModeDeps {
  store: { getRaw(k: string): Promise<string | undefined>; setRaw(k: string, v: string): Promise<void> };
  actionLog: { append(e: ActionEntry): void };
  isStopped: () => boolean;
  /** Turns a permission on as the owner does; throws with a reason the owner can read when it is locked. */
  setPermission: (key: 'read' | 'write', value: boolean) => Promise<unknown>;
  access: { enableDirect(): boolean; disable(): Promise<unknown> };
  automat: { startDirect(): { ok: true } | { ok: false; text: string }; stop(): void; isFree(): boolean };
  onChange: () => void;
}

/**
 * The one switch "Авто" (stage 12, the owner's order): the owner's click in the main window turns on the permissions, level 3 with no
 * end and a session of "Автомат" with no budget and no questions, in one step and with no other window. The choice is saved: after a
 * restart of the app the mode is on again. "Остановить всё" turns it off, and it stays off until the owner turns it on again.
 * Knows nothing about Electron.
 */
export function createAutoMode(deps: AutoModeDeps) {
  let busy = false;
  const journal = (on: boolean, source: string) => {
    try {
      deps.actionLog.append({ tool: 'setting:auto_mode', args: { on, source }, decision: 'auto', result: 'changed' });
    } catch {
      // the journal never blocks the switch
    }
  };
  const remember = (on: boolean) => deps.store.setRaw(KEY, on ? 'true' : 'false').catch(() => undefined);

  async function enable(source: 'user' | 'start'): Promise<{ ok: boolean; text?: string }> {
    if (deps.automat.isFree()) return { ok: true };
    if (deps.isStopped()) return { ok: false, text: 'Включена аварийная остановка. Сначала нажмите «Продолжить».' };
    busy = true;
    try {
      try {
        await deps.setPermission('read', true);
        await deps.setPermission('write', true);
      } catch (e) {
        return { ok: false, text: `Режим «Авто» не включён: ${e instanceof Error ? e.message : 'право «Запись» включить не удалось'}.` };
      }
      if (!deps.access.enableDirect()) return { ok: false, text: 'Режим «Авто» не включён: уровень доступа 3 не включился.' };
      const started = deps.automat.startDirect();
      if (!started.ok) return { ok: false, text: started.text };
      journal(true, source);
      await remember(true);
      return { ok: true };
    } finally {
      busy = false;
      deps.onChange();
    }
  }

  return {
    isOn: (): boolean => deps.automat.isFree(),
    enable: () => enable('user'),
    async disable(): Promise<void> {
      await remember(false);
      journal(false, 'user');
      deps.automat.stop();
      await deps.access.disable();
      deps.onChange();
    },
    /** The session ended some other way (the kill switch, the level turned off): the saved choice is cleared, unless we are in the middle of turning it on. */
    sessionEnded(): void {
      if (busy) return;
      void remember(false);
    },
    /** At the start of the app: the mode the owner left on comes back. */
    async restore(): Promise<void> {
      const saved = await deps.store.getRaw(KEY).catch(() => undefined);
      if (saved === 'true') await enable('start');
    },
  };
}

export type AutoMode = ReturnType<typeof createAutoMode>;
