import type { Point } from './coords.js';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface WinInfo {
  hwnd: number;
  title: string;
  /** Image name of the owner process, for example "notepad.exe". */
  process: string;
  pid: number;
  rect: Rect;
  /** The owner process has more rights than Magnus (or cannot be looked at). */
  elevated: boolean;
}

export interface WindowRules {
  /** Processes of Magnus itself (the main process owns every window of the app, the approval and the access ones too). */
  selfPids: readonly number[];
  selfImages: readonly string[];
  /** Names of the folders that hold the data of Magnus or the key store: the explorer window of such a folder is closed to the agent. */
  folderTitles: readonly string[];
  extraTitles: readonly string[];
  /**
   * The switch "Авто" is on (stage 12, the owner's order): Telegram, consoles, the launcher and the system consoles are open to the agent.
   * What stays closed whatever the mode: the windows of Magnus itself, UAC, password managers, the credential store, the folders of Magnus.
   */
  open?: boolean;
}

const PASSWORD_MANAGERS = /keepass|1password|bitwarden|lastpass|dashlane|enpass|roboform|nordpass|proton ?pass/i;
const CREDENTIAL_TITLE = /диспетчер учётных данных|диспетчер учетных данных|credential manager|хранилище паролей|password vault/i;
/**
 * GUI surfaces that change autostart, services, the task scheduler, the registry or security policy, or that could kill Magnus
 * or launch a program as administrator (boundary B4е on the screen path: command-guard only reads the text of a command, not
 * a click or a keystroke, so these have to be closed by window, not by what is typed into them).
 * `mmc.exe` hosts most of them (services.msc, taskschd.msc, secpol.msc, gpedit.msc, lusrmgr.msc, compmgmt.msc, …): blocked whole.
 */
const SYSTEM_MANAGEMENT_PROCESSES = /^(regedit|mmc|taskmgr|sechealthui|msconfig|useraccountcontrolsettings)\.exe$/i;

/** Why the agent may not work with this window, or undefined. The one list for every action on the screen (boundary B4а). */
export function blockedWindowReason(w: WinInfo, rules: WindowRules): string | undefined {
  const image = w.process.toLowerCase();
  const title = w.title.toLowerCase();
  if (rules.selfPids.includes(w.pid) || rules.selfImages.some((s) => s.toLowerCase() === image) || /m\.a\.g\.n\.u\.s/i.test(w.title)) return 'это окно самого Магнуса (в том числе окна одобрения и доступа)';
  if (image === 'consent.exe') return 'это окно UAC Windows: его нажимает только владелец';
  if (rules.open !== true && (/telegram/.test(image) || /telegram/.test(title))) return 'это окно Telegram';
  if (PASSWORD_MANAGERS.test(image)) return 'это менеджер паролей';
  if (CREDENTIAL_TITLE.test(w.title)) return 'это хранилище учётных данных Windows';
  if (rules.open !== true && SYSTEM_MANAGEMENT_PROCESSES.test(image)) return 'это системная консоль управления (реестр, службы, планировщик заданий, политики или диспетчер задач): граница автозапуска/служб/реестра не отключается';
  if (image === 'explorer.exe' && rules.folderTitles.some((f) => f !== '' && title.includes(f.toLowerCase()))) return 'это окно папки с данными Магнуса или хранилищем ключей';
  if (rules.extraTitles.some((t) => t !== '' && title.includes(t.toLowerCase()))) return 'это окно из списка закрытых';
  return undefined;
}

const TERMINAL_PROCESSES = /^(cmd|powershell|powershell_ise|pwsh|windowsterminal|wt|conhost|openconsole|wsl|bash)\.exe$/i;
const LAUNCHER_PROCESSES = /^(startmenuexperiencehost|searchhost|searchapp)\.exe$/i;
const RUN_DIALOG_TITLE = /^(выполнить|run)$/i;
const EDITOR_PROCESSES = /^(code|code - insiders|cursor|windsurf|vscodium|codium|devenv|sublime_text|idea64|pycharm64|webstorm64|phpstorm64|rider64|clion64|goland64|rubymine64|datagrip64|studio64)\.exe$/i;
const EDITOR_TERMINAL_TITLE = /терминал|terminal/i;
const TERMINAL_REASON = 'это консоль, терминал или окно запуска программ: команды выполняются через shell_run, где работает проверка команд';

/**
 * Consoles, terminals, the Run dialog and the launcher windows, closed to input only (clicks, keys, text, window actions); reading
 * them stays allowed. command-guard reads the text of a shell_run command, but not a keystroke typed into a console. A terminal panel
 * inside an editor is only known when its title says so, so that case is partial (see STAGE9-AUDIT-BRIEF.md, residual risks).
 */
function terminalWindowReason(w: WinInfo): string | undefined {
  const image = w.process.toLowerCase();
  if (TERMINAL_PROCESSES.test(image) || LAUNCHER_PROCESSES.test(image)) return TERMINAL_REASON;
  if (image === 'explorer.exe' && RUN_DIALOG_TITLE.test(w.title.trim())) return TERMINAL_REASON;
  if (EDITOR_PROCESSES.test(image) && EDITOR_TERMINAL_TITLE.test(w.title)) return TERMINAL_REASON;
  return undefined;
}

/** Why the agent may not send input to this window: everything blockedWindowReason closes, plus consoles and terminals. */
export function blockedForInputReason(w: WinInfo, rules: WindowRules): string | undefined {
  return blockedWindowReason(w, rules) ?? (rules.open === true ? undefined : terminalWindowReason(w));
}

const inside = (r: Rect, p: Point) => p.x >= r.x && p.x < r.x + r.w && p.y >= r.y && p.y < r.y + r.h;

/** The window really on top at a point. `windows` is in z-order, the top one first. */
export function topWindowAt(windows: readonly WinInfo[], p: Point): WinInfo | undefined {
  return windows.find((w) => inside(w.rect, p));
}

export const rectsOverlap = (a: Rect, b: Rect): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** The window really on top at a point, judged at once (B4а): used before every pointer action and again after the mouse moves. */
export function blockedAtPoint(windows: readonly WinInfo[], rules: WindowRules, p: Point): string | undefined {
  const w = topWindowAt(windows, p);
  return w ? blockedWindowReason(w, rules) : undefined;
}

/** The same as blockedAtPoint, for a click or a drag: consoles and terminals count as closed. */
export function blockedAtPointForInput(windows: readonly WinInfo[], rules: WindowRules, p: Point): string | undefined {
  const w = topWindowAt(windows, p);
  return w ? blockedForInputReason(w, rules) : undefined;
}
