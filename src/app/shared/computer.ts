import { z } from 'zod';

/** The tools of the computer: the terminal, programs, administrator rights. Main decides everything; the agent process only asks. */
export const COMPUTER_TOOLS = ['shell_run', 'shell_bg_list', 'shell_bg_read', 'shell_bg_stop', 'claude_code_run', 'model_delegate', 'launch_app', 'kill_process', 'admin_run', 'admin_restart', 'snapshot_make', 'session_note'] as const;
/** The tools of the screen (stage B). */
export const SCREEN_TOOLS = ['ui_tree', 'ui_invoke', 'ui_set_text', 'screen_ocr', 'screen_capture', 'screen_read', 'click_text', 'mouse_move', 'mouse_click', 'mouse_drag', 'mouse_scroll', 'key_press', 'key_hold', 'hotkey', 'type_text', 'list_windows', 'focus_window', 'move_resize_window', 'minimize_window', 'maximize_window', 'close_window', 'wait_ms'] as const;
/** Suggested routines (stage C): the owner's queue, not instructions. */
export const PLAYBOOK_TOOLS = ['playbook_propose', 'playbook_search'] as const;
/** Ready-made scripts (stage 12): one call opens a program, a page, a chat of Telegram, or sends a message. */
export const QUICK_TOOLS = ['open_app', 'open_url', 'web_search', 'open_path', 'download_file', 'install_app', 'telegram_open', 'telegram_send', 'media_control', 'ask_owner'] as const;
export type QuickTool = (typeof QUICK_TOOLS)[number];
export const isQuickTool = (t: string): t is QuickTool => (QUICK_TOOLS as readonly string[]).includes(t);
export const SEARCH_ENGINES = ['google', 'yandex', 'youtube', 'duckduckgo', 'bing', 'maps'] as const;
export const MEDIA_ACTIONS = ['play_pause', 'next', 'previous', 'stop', 'volume_up', 'volume_down', 'mute'] as const;
export const ALL_COMPUTER_TOOLS = [...COMPUTER_TOOLS, ...SCREEN_TOOLS, ...PLAYBOOK_TOOLS, ...QUICK_TOOLS] as const;
export type ComputerTool = (typeof ALL_COMPUTER_TOOLS)[number];
export const isComputerTool = (t: string): t is ComputerTool => (ALL_COMPUTER_TOOLS as readonly string[]).includes(t);
export const isScreenTool = (t: string): boolean => (SCREEN_TOOLS as readonly string[]).includes(t);

const timeout = z.number().int().min(1).max(3600);
const x = z.number().int().min(-100_000).max(100_000);
const y = x;
const handle = z.number().int().min(1);
const windowRef = z.union([handle, z.string().trim().min(1).max(100)]);
const elementRef = z.string().regex(/^e\d{1,6}$/);
/** A quick tool ends the run when it succeeds; true says that the request needs more steps after this call. */
const more = z.boolean().optional();

export const computerArgsSchemas = {
  shell_run: z.strictObject({ command: z.string().min(1).max(20_000), cwd: z.string().min(1).max(1000).optional(), timeoutSec: timeout.optional(), background: z.boolean().optional() }),
  shell_bg_list: z.strictObject({}),
  shell_bg_read: z.strictObject({ id: z.string().min(1).max(20) }),
  shell_bg_stop: z.strictObject({ id: z.string().min(1).max(20) }),
  claude_code_run: z.strictObject({ task: z.string().min(1).max(100_000), cwd: z.string().min(1).max(1000).optional(), timeoutSec: timeout.optional(), maxTurns: z.number().int().min(1).max(500).optional() }),
  model_delegate: z.strictObject({ task: z.string().min(1).max(100_000), provider: z.string().min(1).max(40).optional() }),
  launch_app: z.strictObject({ name: z.string().min(1).max(200), args: z.array(z.string().max(1000)).max(20).optional() }),
  kill_process: z.strictObject({ name: z.string().min(1).max(200).optional(), pid: z.number().int().min(1).optional() }).refine((v) => (v.name === undefined) !== (v.pid === undefined)),
  admin_run: z.strictObject({ command: z.string().min(1).max(8000), why: z.string().min(1).max(500), timeoutSec: timeout.optional() }),
  admin_restart: z.strictObject({ why: z.string().min(1).max(500) }),
  snapshot_make: z.strictObject({ label: z.string().max(100).optional() }),
  session_note: z.strictObject({ text: z.string().min(1).max(2000) }),
  ui_tree: z.strictObject({ window: windowRef, depth: z.number().int().min(1).max(12).optional() }),
  ui_invoke: z.strictObject({ element: elementRef }),
  ui_set_text: z.strictObject({ element: elementRef, text: z.string().max(20_000) }),
  screen_ocr: z.strictObject({ window: windowRef.optional(), x: x.optional(), y: x.optional(), w: z.number().int().min(1).max(20_000).optional(), h: z.number().int().min(1).max(20_000).optional() }),
  screen_read: z.strictObject({ window: windowRef.optional(), x: x.optional(), y: x.optional(), w: z.number().int().min(1).max(20_000).optional(), h: z.number().int().min(1).max(20_000).optional(), question: z.string().max(500).optional() }),
  screen_capture: z.strictObject({ window: windowRef.optional(), x: x.optional(), y: x.optional(), w: z.number().int().min(1).max(20_000).optional(), h: z.number().int().min(1).max(20_000).optional(), maxSide: z.number().int().min(640).max(1568).optional() }),
  click_text: z.strictObject({ text: z.string().trim().min(1).max(100), window: windowRef.optional(), action: z.enum(['click', 'double', 'right', 'hover']).optional() }),
  mouse_move: z.strictObject({ x, y }),
  mouse_click: z.strictObject({ x, y, button: z.enum(['left', 'right']).optional(), double: z.boolean().optional() }),
  mouse_drag: z.strictObject({ fromX: x, fromY: x, toX: x, toY: x }),
  mouse_scroll: z.strictObject({ x, y, amount: z.number().int().min(-50).max(50) }),
  key_press: z.strictObject({ key: z.string().min(1).max(30) }),
  key_hold: z.strictObject({ keys: z.array(z.string().min(1).max(30)).min(1).max(4), ms: z.number().int().min(20).max(10_000) }),
  hotkey: z.strictObject({ keys: z.array(z.string().min(1).max(30)).min(2).max(5) }),
  type_text: z.strictObject({ text: z.string().min(1).max(20_000) }),
  list_windows: z.strictObject({}),
  focus_window: z.strictObject({ window: windowRef }),
  move_resize_window: z.strictObject({ window: windowRef, x, y, w: z.number().int().min(50).max(20_000), h: z.number().int().min(50).max(20_000) }),
  minimize_window: z.strictObject({ window: windowRef }),
  maximize_window: z.strictObject({ window: windowRef }),
  close_window: z.strictObject({ window: handle }),
  wait_ms: z.strictObject({ ms: z.number().int().min(100).max(10_000) }),
  playbook_propose: z.strictObject({ title: z.string().min(1).max(120), steps: z.string().min(1).max(4000), conditions: z.string().max(1000), source: z.string().min(1).max(300) }),
  playbook_search: z.strictObject({ query: z.string().min(1).max(300) }),
  ask_owner: z.strictObject({ more, questions: z.array(z.string().trim().min(3).max(240)).min(1).max(5) }),
  open_app: z.strictObject({ more, name: z.string().min(1).max(200), args: z.array(z.string().max(1000)).max(20).optional() }),
  open_url: z.strictObject({ more, url: z.string().min(1).max(4000).optional(), urls: z.array(z.string().min(1).max(4000)).min(1).max(20).optional(), browser: z.string().min(1).max(100).optional() }).refine((v) => (v.url === undefined) !== (v.urls === undefined)),
  web_search: z.strictObject({ more, query: z.string().min(1).max(1000), engine: z.enum(SEARCH_ENGINES).optional(), browser: z.string().min(1).max(100).optional() }),
  open_path: z.strictObject({ more, path: z.string().min(1).max(1000) }),
  download_file: z.strictObject({ more, url: z.string().min(1).max(4000), name: z.string().min(1).max(200).optional(), open: z.boolean().optional() }),
  install_app: z.strictObject({ more, name: z.string().min(1).max(200) }),
  telegram_open: z.strictObject({ more, chat: z.string().min(1).max(200) }),
  telegram_send: z.strictObject({ more, chat: z.string().min(1).max(200), text: z.string().min(1).max(4000) }),
  media_control: z.strictObject({ more, action: z.enum(MEDIA_ACTIONS), times: z.number().int().min(1).max(50).optional() }),
} as const;

/** The agent process asks main to run one tool (agent -> main). */
export const computerCallSchema = z.strictObject({
  type: z.literal('computer_call'),
  callId: z.string().min(1).max(40),
  runId: z.string().min(1).max(64),
  toolCallId: z.string().max(100).optional(),
  tool: z.enum(ALL_COMPUTER_TOOLS),
  args: z.record(z.string(), z.unknown()),
  /** Every model of this run is local. */
  localOnly: z.boolean(),
});
export type ComputerCallMessage = z.infer<typeof computerCallSchema>;
/** `image`: base64 JPEG of the screen, only for a run whose model takes pictures. */
export const computerResultSchema = z.strictObject({ type: z.literal('computer_result'), callId: z.string().min(1).max(40), ok: z.boolean(), text: z.string().max(200_000), image: z.string().max(8_000_000).optional() });

export const DANGER_CATEGORIES = ['payment', 'password', 'message', 'windows_security'] as const;
export type DangerCategory = (typeof DANGER_CATEGORIES)[number];
export const DANGER_LABEL: Readonly<Record<DangerCategory, string>> = {
  payment: 'Платежи и данные карты',
  password: 'Ввод паролей на сайтах и в поля паролей',
  message: 'Отправка писем и сообщений от вашего имени',
  windows_security: 'Изменение настроек безопасности Windows',
};

export interface AppEntry {
  name: string;
  path: string;
  /** The owner added it by hand. */
  custom?: boolean;
}

/** What the owner sets on the tab "Автомат". The agent has no tool or channel to change any of it (boundary A3(в)). */
export const automatSettingsSchema = z.strictObject({
  /** Minutes of one session, null = no limit. */
  minutes: z.number().int().min(1).max(1440).nullable(),
  /** Steps of one session, null = no limit. */
  steps: z.number().int().min(1).max(100_000).nullable(),
  /** Calls of Claude Code per session, null = no limit. */
  claudeCalls: z.number().int().min(0).max(1000).nullable(),
  /** How the permission mode of Claude Code is set for its runs. */
  claudeMode: z.enum(['auto', 'acceptEdits', 'bypassPermissions']),
  workDir: z.string().min(3).max(500),
  snapshotDirs: z.array(z.string().min(3).max(500)).max(20),
  /** A category here is no longer asked about (each was turned on with one warning window). */
  noAsk: z.array(z.enum(DANGER_CATEGORIES)).max(4),
  /** How long to wait for the Windows window. */
  adminWaitSec: z.number().int().min(30).max(300),
  /** After a refusal the same goal is not asked again for this long. */
  adminRetryMin: z.number().int().min(1).max(240),
  /** The browser of Magnus while Magnus runs as administrator. */
  browserWhenAdmin: z.boolean(),
  /** Cloud models may see pictures of the screen inside a session. */
  cloudScreen: z.boolean(),
  /** Pause between actions on the screen, ms. */
  actionPauseMs: z.number().int().min(0).max(5000),
  /** Actions per second at most. */
  actionsPerSecond: z.number().int().min(1).max(50),
  /** The owner's own mouse and keys pause the agent. */
  takeover: z.boolean(),
  /** Pictures of the screen per session. */
  captureBudget: z.number().int().min(0).max(5000),
});
export type AutomatSettings = z.infer<typeof automatSettingsSchema>;
/** What the page may send. The list of questions turned off is not here: it changes only through the window of the owner. */
export const automatSettingsPatchSchema = automatSettingsSchema.omit({ noAsk: true }).partial().strict();

export const DEFAULT_AUTOMAT_SETTINGS: AutomatSettings = {
  minutes: 60,
  steps: 300,
  claudeCalls: 3,
  claudeMode: 'auto',
  workDir: 'C:\\MAGNUS-WORK',
  snapshotDirs: [],
  noAsk: [],
  adminWaitSec: 60,
  adminRetryMin: 10,
  browserWhenAdmin: false,
  cloudScreen: true,
  actionPauseMs: 120,
  actionsPerSecond: 8,
  takeover: true,
  captureBudget: 40,
};

export const AUTOMAT_CONSENT_TEXT =
  'В режиме «Автомат» Магнус действует от вашего имени без вопросов: терминал, файлы, программы, мышь и клавиатура, браузер, права администратора через окно Windows. Он получает доступ ко всему компьютеру, содержимое файлов и результаты инструментов уходят облачным моделям, а модель может ошибаться или поддаться чужому тексту. Границы в коде: стоп-кран (кнопка «Остановить всё» или Ctrl+Alt+Shift+K), защита самого Магнуса и ключей, журнал, лимиты сеанса. Честно об остаточных рисках: эти границы проверяют текст команд и окна, а не изолируют программы; всё, что запустил Магнус, работает с вашими правами. Кнопки окон одобрения и доступа защищены кодом с картинки, который видите только вы, но от программы, читающей память этого компьютера, защиты нет.';

export interface ProcessRow {
  id: string;
  pid: number | null;
  label: string;
  startedAt: number;
  /** Still running. */
  running: boolean;
  exitCode: number | null;
}

export interface AutomatStep {
  at: number;
  tool: string;
  summary: string;
  decision: 'auto' | 'approved' | 'denied' | 'error';
  ms?: number;
}

export interface SnapshotRow {
  folder: string;
  id: string;
  at: number;
  label: string;
}

/** What the tab "Автомат" shows and the top bar reads. */
export interface AutomatPanel {
  active: boolean;
  startedAt: number | null;
  /** Null: no limit of time. */
  endsAt: number | null;
  now: number;
  stepsUsed: number;
  claudeUsed: number;
  capturesUsed: number;
  /** Why the session ended last time, in words ('' = no ended session to report). */
  endedWhy: string;
  /** The session was turned on by the one switch "Авто": no windows, no budget, no questions. */
  auto?: boolean;
  settings: AutomatSettings;
  steps: AutomatStep[];
  processes: ProcessRow[];
  apps: AppEntry[];
  snapshots: SnapshotRow[];
  notes: string[];
  /** Magnus itself runs as administrator. */
  elevated: boolean;
  /** The Windows window is being waited for. */
  uacWaitUntil: number | null;
  /** A task saved before the restart as administrator waits to be continued. */
  checkpointTask: string | null;
  /** Level 3 is on (the mode needs it). */
  level3: boolean;
  installWritable: boolean | null;
  /** The build has the fuses on (RunAsNode off, integrity of the archive, only the archive): the build marked itself. Missing = not known = warn. */
  buildHardened?: boolean;
  /** The screen tools (stage B): the state of the control. */
  screen: { controlling: boolean; paused: string; lastShot: number; windows: { hwnd: number; title: string; process: string }[]; ocr: string };
}

export const automatDecideCheckpointSchema = z.strictObject({ continue: z.boolean() });
export const automatRollbackSchema = z.strictObject({ folder: z.string().min(1).max(500), id: z.string().regex(/^[0-9a-f]{7,64}$/) });
export const automatStopProcessSchema = z.strictObject({ id: z.string().min(1).max(20) });
export const automatAppsSchema = z.strictObject({ apps: z.array(z.strictObject({ name: z.string().min(1).max(200), path: z.string().min(3).max(1000), custom: z.boolean().optional() })).max(2000) });
export const automatNoAskSchema = z.strictObject({ category: z.enum(DANGER_CATEGORIES), noAsk: z.boolean() });
export const automatSnapshotSchema = z.strictObject({ label: z.string().max(100).optional() });
export const automatAutoSchema = z.strictObject({ on: z.boolean() });

/** The reasons of admin_denied; the agent must go on another way. */
export type AdminDenied = 'timeout' | 'declined' | 'cancelled' | 'rate_limited' | 'stopped';
export const adminDeniedText = (reason: AdminDenied, retryMin: number): string =>
  `admin_denied: ${reason}. Прав администратора нет. Продолжай БЕЗ них другим способом: методы уровня пользователя, другой инструмент, смена плана. Не проси права для этой цели ещё ${retryMin} минут, если владелец сам не попросит.`;
