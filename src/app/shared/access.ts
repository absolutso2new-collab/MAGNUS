import { z } from 'zod';
import type { ChallengeBitmap } from './challenge.js';

/** Access levels to files: 1 sandbox, 2 plus the chosen folders, 3 the whole disk except the forbidden list, for one hour. */
export type AccessLevel = 1 | 2 | 3;
/** The levels a page can ask to turn on. */
export type EnableLevel = 2 | 3;

export const MAX_ACCESS_FOLDERS = 20;
/** How long a request to turn on a level waits for the owner's click. */
export const ENABLE_REQUEST_MS = 60_000;
/** The confirm button works only this long after the request was shown (main clock). */
export const ENABLE_ARM_MS = 1_500;
/** Level 3 lasts this long by default and is never renewed by itself. */
export const LEVEL3_DURATION_MS = 3_600_000;
export const LEVEL3_MINUTES_DEFAULT = 60;
/** The owner may choose from 5 minutes to a day, or "no limit". */
export const LEVEL3_MINUTES_MIN = 5;
export const LEVEL3_MINUTES_MAX = 1440;
export const LEVEL3_MINUTES_CHOICES = [15, 30, 60, 120, 240, 480] as const;
export const isLevel3Minutes = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= LEVEL3_MINUTES_MIN && v <= LEVEL3_MINUTES_MAX;

export const LEVEL3_CONSENT_TEXT =
  'Уровень 3 даёт Магнусу доступ ко всем дискам и папкам компьютера. Это опасно: он может прочитать, изменить или удалить любые ваши файлы и управлять программами; содержимое файлов и результаты инструментов отправляются облачным моделям (Gemini, Groq и др.). Магнус может ошибаться, а чужой текст на сайте или в файле может подтолкнуть его к вредным действиям. Включайте на свой страх и риск.';
export const LEVEL3_CONFIRM_LABEL = 'Включить на свой риск';
export const LEVEL3_CANCEL_LABEL = 'Отмена';
export const LEVEL3_UNLIMITED_WARNING = 'Уровень 3 будет включён без лимита времени: он не выключится сам, пока вы не нажмёте «Выключить доступ уровня 3», не нажмёте «Остановить всё» и не перезапустите Магнус.';
export const SYSTEM_WRITE_WARNING =
  'Запись в системные папки (Windows, Program Files, ProgramData) может сломать Windows или установленные программы. Чтение этих папок разрешено и без галочки. Исполняемые файлы (.exe, .dll, .bat и подобные) писать нельзя в любом случае. Галочка снимается сама, когда уровень 3 выключается.';
export const LEVEL3_OFF_HINT = 'Выключает доступ ко всему компьютеру: Магнус снова работает только в песочнице. Файлы и данные не удаляются.';
/**
 * For a live check: MAGNUS_ACCESS_L3_MINUTES (a whole number 1..60, digits only) shortens the hour. Anything else is
 * ignored; the hour can never be made longer than LEVEL3_DURATION_MS.
 */
export function level3DurationFromEnv(env: Record<string, string | undefined>): number {
  const raw = env['MAGNUS_ACCESS_L3_MINUTES'];
  if (typeof raw !== 'string' || !/^[0-9]{1,2}$/.test(raw)) return LEVEL3_DURATION_MS;
  const minutes = Number(raw);
  return minutes >= 1 && minutes <= 60 ? minutes * 60_000 : LEVEL3_DURATION_MS;
}
/** The owner is told this long before level 3 ends. */
export const LEVEL3_WARN_MS = 300_000;

/** What the access window (and the read-only badge of the chat window) gets. */
export interface AccessState {
  level: AccessLevel;
  /** Real paths of the folders the owner chose with the system dialog (used at level 2). */
  folders: string[];
  /** A request to turn a level on that waits for the click. */
  pending: { level: EnableLevel; armedAt: number; expiresAt: number } | null;
  /** Level 3 only: when it ends, on the main clock (the earlier of the wall and the monotonic end). Null at the other levels. */
  until: number | null;
  /** The main process clock, so countdowns do not depend on the page's clock. */
  now: number;
  maxFolders: number;
  /** How long level 3 lasts when it is turned on next: minutes, or null for "no limit". */
  durationMinutes: number | null;
  /** Level 3 is on with no time limit. */
  unlimited: boolean;
  /** Level 3 only: writing into system folders is allowed (the owner's tick). */
  systemWrite: boolean;
  /** Level 3 only: cloud models see files and tool results. Always false below level 3. */
  cloudFiles?: boolean;
}

export type EnableResult = { ok: true } | { ok: false; reason: 'no_request' | 'too_early' | 'expired' | 'no_folders' | 'stopped' | 'journal_failed' | 'code_required' | 'bad_code' | 'locked' };
export type PickResult = { ok: true; added: string } | { ok: false; reason: 'cancelled' | 'rejected'; message?: string };

export const accessRemoveSchema = z.strictObject({ path: z.string().min(1).max(1024) });
export const taintClearSchema = z.strictObject({ path: z.string().min(1).max(1024) });
export type TaintClearInput = z.infer<typeof taintClearSchema>;
export type AccessRemoveInput = z.infer<typeof accessRemoveSchema>;
/** Turning on a level: a page can ask for 2 or 3 only. */
export const accessLevelSchema = z.strictObject({ level: z.union([z.literal(2), z.literal(3)]) });
export type AccessLevelInput = z.infer<typeof accessLevelSchema>;
/** The click on "Включить": with the code the owner reads from the picture (F2) when the service asks for one. */
export const accessConfirmSchema = z.strictObject({ level: z.union([z.literal(2), z.literal(3)]), code: z.string().regex(/^\d{5}$/).optional() });
export type AccessConfirmInput = z.infer<typeof accessConfirmSchema>;
/** Settings of level 3 from the main window. Neither field turns a level on; the system tick works only while level 3 is on. */
export const accessSettingsSchema = z
  .strictObject({ durationMinutes: z.union([z.number().int().min(LEVEL3_MINUTES_MIN).max(LEVEL3_MINUTES_MAX), z.literal('unlimited')]).optional(), systemWrite: z.boolean().optional(), cloudFiles: z.boolean().optional() })
  .refine((v) => v.durationMinutes !== undefined || v.systemWrite !== undefined || v.cloudFiles !== undefined);
export type AccessSettingsInput = z.infer<typeof accessSettingsSchema>;

type Result<T> = Promise<{ ok: true; data: T } | { ok: false; error: string }>;

/** The bridge of the access window (window.magnusAccess). A folder path never comes from the page: main opens the system dialog itself. */
export interface AccessBridge {
  getState(): Result<AccessState>;
  /** Opens the system folder dialog in main; the chosen folder is checked there. */
  pickFolder(): Result<PickResult>;
  removeFolder(input: AccessRemoveInput): Result<AccessState>;
  /** Shows the "what will open" text and starts the 1.5 s timer. Does not turn anything on (also for a renewal of level 3). */
  requestEnable(input: AccessLevelInput): Result<AccessState>;
  /** The click on "Включить". Main checks the timer. */
  confirmEnable(input: AccessConfirmInput): Result<EnableResult>;
  /** F2: the picture of the code for the waiting request (null: no code is needed). Only this window can ask for it. */
  getChallenge(): Result<ChallengeBitmap | null>;
  cancelEnable(): Result<AccessState>;
  /** Back to level 1. */
  disable(): Result<AccessState>;
  /** Files marked as made from personal data: a run that may use the cloud does not read them. */
  listMarked(): Result<string[]>;
  /** Removes one mark (only the owner, only here). */
  clearMark(input: TaintClearInput): Result<string[]>;
  onUpdate(listener: (state: AccessState) => void): () => void;
}

/** The chat window may look at the level, open the access window and lower the level with Stop. */
export interface AccessReadBridge {
  getAccess(): Result<AccessState>;
  showAccess(): Result<Record<string, never>>;
  /** The Stop button of the header: back to level 1. The only change the chat window can make, and it only lowers the level. */
  stopAccess(): Result<AccessState>;
  /** Duration of level 3 and the tick for system folders (Settings). */
  setAccessSettings(input: AccessSettingsInput): Result<AccessState>;
  onAccess(listener: (state: AccessState) => void): () => void;
}
