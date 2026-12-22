import type { KillSource } from '../shared/chat.js';

export interface TrayItem {
  label?: string;
  type?: 'separator';
  click?: () => void;
}

export interface TrayHandlers {
  open: () => void;
  showApproval: () => void;
  kill: (source: KillSource) => void;
  resume: () => void;
  quit: () => void;
}

/**
 * The tray menu as plain data (main turns it into an Electron menu).
 * "Остановить всё" is always there, also while stopped, and is kept away from "Выход" by a separator.
 */
export function buildTrayTemplate(opts: { waiting: number; stopped: boolean; handlers: TrayHandlers }): TrayItem[] {
  const { waiting, stopped, handlers } = opts;
  return [
    { label: 'Открыть M.A.G.N.U.S', click: handlers.open },
    ...(waiting > 0 ? [{ label: `Окно одобрения (ожидают: ${waiting})`, click: handlers.showApproval }] : []),
    { type: 'separator' },
    { label: 'Остановить всё', click: () => handlers.kill('tray') },
    ...(stopped ? [{ label: 'Продолжить', click: handlers.resume }] : []),
    { type: 'separator' },
    { label: 'Выход', click: handlers.quit },
  ];
}
