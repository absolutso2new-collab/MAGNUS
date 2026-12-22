import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import type { ActionLog } from '../../security/action-log.js';
import { MAX_CODE_ATTEMPTS, codesMatch, newCode, renderChallenge, type ChallengeBitmap, type Rand } from '../../security/owner-challenge.js';
import { isInside, PathGuardError } from '../../security/path-guard.js';
import { forbiddenNameIn, judgePath, type ZoneConfig } from '../../security/zones.js';
import { ENABLE_ARM_MS, ENABLE_REQUEST_MS, isLevel3Minutes, LEVEL3_DURATION_MS, LEVEL3_MINUTES_DEFAULT, LEVEL3_WARN_MS, MAX_ACCESS_FOLDERS, type AccessLevel, type AccessState, type EnableLevel, type EnableResult } from '../shared/access.js';
import type { Logger } from './agent-client.js';

/** Who changed the level (goes to the actions journal): the access window, the one-hour timer, the Stop button, the kill switch, the start of the app. */
export type AccessSource = 'user' | 'timer' | 'button' | 'kill' | 'stop' | 'system' | 'start' | 'folders_changed';

export type FolderRefusal =
  | 'not_absolute'
  | 'not_found'
  | 'not_folder'
  | 'drive_root'
  | 'contains_protected'
  | 'profile'
  | 'forbidden'
  | 'invalid'
  | 'contains_forbidden'
  | 'too_big'
  | 'duplicate'
  | 'too_many';

const FOLDER_MESSAGE: Record<FolderRefusal, string> = {
  not_absolute: 'Нужен полный путь к папке.',
  not_found: 'Такой папки нет.',
  not_folder: 'Это не папка.',
  drive_root: 'Корень диска выбирать нельзя: выберите конкретную папку.',
  contains_protected: 'В этой папке лежат код или данные приложения или системные файлы. Выберите папку поменьше.',
  profile: 'Папку профиля пользователя целиком выбирать нельзя: выберите нужную папку внутри.',
  forbidden: 'Эта папка в запретном списке (ключи, пароли, данные приложения, системные каталоги).',
  invalid: 'Путь выглядит небезопасно и не принят.',
  contains_forbidden: 'Внутри этой папки лежит запретное (ключи, пароли, .git и подобное). Выберите другую папку.',
  too_big: 'В папке слишком много файлов, чтобы проверить её целиком. Выберите папку поменьше.',
  duplicate: 'Эта папка уже в списке.',
  too_many: `Выбрано слишком много папок (не больше ${MAX_ACCESS_FOLDERS}).`,
};

/** The chosen folder is not acceptable. The message is safe to show: it never contains a path. */
export class AccessFolderError extends Error {
  readonly reason: FolderRefusal;
  constructor(reason: FolderRefusal) {
    super(FOLDER_MESSAGE[reason]);
    this.name = 'AccessFolderError';
    this.reason = reason;
  }
}

export type EnableRefusal = 'no_folders' | 'stopped' | 'bad_level' | 'not_level3' | 'bad_value';

const ENABLE_MESSAGE: Record<EnableRefusal, string> = {
  no_folders: 'Сначала выберите хотя бы одну папку.',
  stopped: 'Приложение остановлено кнопкой аварийной остановки. Нажмите «Продолжить».',
  bad_level: 'Этот уровень включить нельзя.',
  not_level3: 'Это можно менять только при включённом уровне 3.',
  bad_value: 'Такое значение нельзя.',
};

export class AccessError extends Error {
  readonly reason: EnableRefusal;
  constructor(reason: EnableRefusal) {
    super(ENABLE_MESSAGE[reason]);
    this.name = 'AccessError';
    this.reason = reason;
  }
}

export interface AccessServiceDeps {
  store: { getRaw(key: string): Promise<string | undefined>; setRaw(key: string, value: string): Promise<void> };
  actionLog: Pick<ActionLog, 'append'>;
  /** Read every time: the zones are the single source of what is forbidden. */
  zones: () => ZoneConfig;
  /** The user's profile folder (C:\Users\name): neither it nor a folder above it may be chosen. */
  profileDir: string;
  /** True while the kill switch holds the app stopped. */
  isStopped: () => boolean;
  /** The wall clock (can jump: sleep, the owner or malware setting the time). */
  now: () => number;
  /** How long level 3 lasts. Never above the hour (anything larger or not a positive number means the hour). */
  level3Ms?: number;
  /** A clock that only runs forward (default `performance.now`). Level 3 ends at the EARLIER of the two ends. */
  monoNow?: () => number;
  onChange: (state: AccessState) => void;
  /** Level 3 ends in about 5 minutes (once per hour that was confirmed). Main shows a Windows notification. */
  onExpiring?: (msLeft: number) => void;
  /** The level changed (from, to, who). Main closes the waiting writes outside the sandbox and tells the agent. */
  onLevelChange?: (from: AccessLevel, to: AccessLevel, source: AccessSource) => void;
  log: Logger;
  /** How many entries the scan of a chosen folder may look at (default 20 000). */
  scanLimit?: number;
  /** F2: while `required()` is true (an agent may have a program running), the click on "Включить" needs the code that only the owner sees. */
  challenge?: { required: () => boolean; rand?: Rand };
}

const FOLDERS_KEY = 'access_folders';
const DURATION_KEY = 'access_l3_minutes';
const CLOUD_FILES_KEY = 'access_cloud_files';
/** Level 3 was turned on at least once: a program of the agent may be left running from then on, whatever the level is now (F2). */
const EVER_L3_KEY = 'access_l3_ever';
const DEFAULT_SCAN_LIMIT = 20_000;

const same = (a: string, b: string) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * Access levels 1, 2 and 3 and the list of folders for level 2. Knows nothing about Electron.
 *
 * The level is kept in memory only: after a restart it is always 1 (the chosen folders are saved, the level is not).
 * Turning level 2 or 3 on is two steps: `requestEnable` (shows the text, starts the 1.5 s timer) and `confirmEnable`
 * (the click). The service only checks time and state; that the click is a real mouse click is the job of the window.
 *
 * Level 3 lasts one hour and is never renewed by itself: a renewal is a new request and a new click. The end is kept
 * on two clocks (wall and monotonic) and the earlier one counts, so a PC that slept or a changed system time cannot
 * make the hour longer. `tick()` (main calls it every second) and every look at the state check the end.
 */
export function createAccessService(deps: AccessServiceDeps) {
  const scanLimit = deps.scanLimit ?? DEFAULT_SCAN_LIMIT;
  const mono = deps.monoNow ?? (() => performance.now());
  const hourMs = typeof deps.level3Ms === 'number' && deps.level3Ms > 0 ? Math.min(deps.level3Ms, LEVEL3_DURATION_MS) : LEVEL3_DURATION_MS;
  let level: AccessLevel = 1;
  let folders: string[] = [];
  let pending: AccessState['pending'] = null;
  /** The hour of level 3: the end on each clock, and whether the 5-minute notice was given. Null at the other levels. */
  let hour: { endWall: number; endMono: number; warned: boolean; unlimited: boolean } | null = null;
  /** How long the next level 3 lasts: minutes, or null for "no limit". Saved. */
  let durationMinutes: number | null = LEVEL3_MINUTES_DEFAULT;
  /** The owner's tick "write to system folders". Only at level 3; any drop of the level clears it. */
  let systemWrite = false;
  /** The owner's switch "cloud models see files and tool results". Saved; it only has a meaning at level 3. */
  let cloudFilesWanted = true;
  let publishedUntil: number | null = null;
  let pendingCode: string | undefined;
  let wrongCodes = 0;
  let everLevel3 = false;
  /** Level 3 was turned on by the switch "Авто" (stage 12, the owner's order): no window, no end, and cloud models see the results. */
  let direct = false;
  const markLevel3 = () => {
    if (everLevel3) return;
    everLevel3 = true;
    void deps.store.setRaw(EVER_L3_KEY, '1').catch(() => undefined);
  };

  /** Milliseconds left of level 3: the smaller of the two clocks' answers. */
  const remaining = (): number => (hour === null ? 0 : hour.unlimited ? Number.POSITIVE_INFINITY : Math.min(hour.endMono - mono(), hour.endWall - deps.now()));

  /** If the hour is over, level 3 ends now (source "timer"). Cheap; called by every reader so the end applies at once. */
  function expireIfDue(): void {
    if (level === 3 && remaining() <= 0) {
      pending = null;
      setLevel(1, 'timer');
      notify();
    }
  }

  const state = (): AccessState => {
    expireIfDue();
    const unlimited = level === 3 && hour?.unlimited === true;
    return {
      level,
      folders: [...folders],
      pending,
      until: level === 3 && !unlimited ? deps.now() + remaining() : null,
      now: deps.now(),
      maxFolders: MAX_ACCESS_FOLDERS,
      durationMinutes,
      unlimited,
      systemWrite: level === 3 && systemWrite,
      ...(level === 3 && (cloudFilesWanted || direct) ? { cloudFiles: true } : {}),
    };
  };
  const notify = () => {
    try {
      const s = state();
      publishedUntil = s.until;
      deps.onChange(s);
    } catch (e) {
      deps.log.warn('access: the window could not be updated', { error: messageOf(e) });
    }
  };
  const levelChanged = (from: AccessLevel, to: AccessLevel, source: AccessSource) => {
    try {
      deps.onLevelChange?.(from, to, source);
    } catch (e) {
      deps.log.warn('access: the level change could not be passed on', { error: messageOf(e) });
    }
  };
  const journalLevel = (from: AccessLevel, to: AccessLevel, source: AccessSource, decision: 'approved' | 'auto', extra: Record<string, unknown> = {}): boolean => {
    try {
      deps.actionLog.append({ tool: 'setting:access_level', args: { from, to, source, ...extra }, decision, result: 'changed' });
      return true;
    } catch (e) {
      deps.log.error('access: the journal could not be written', { error: messageOf(e) }); // never blocks lowering the level (audit N2); raising checks the result (fail-closed)
      return false;
    }
  };
  const saveFolders = (list: string[]) => deps.store.setRaw(FOLDERS_KEY, JSON.stringify(list));

  /** True when `target` is `ancestor` itself or lies below it. */
  const contains = (ancestor: string, target: string) => isInside(ancestor, target);

  /** Looks through the folder for forbidden names. Links are not followed (a link is judged when it is used). */
  function scanForForbidden(root: string): 'ok' | 'forbidden' | 'too_big' {
    const queue = [root];
    let seen = 0;
    while (queue.length > 0) {
      const current = queue.shift()!;
      let entries;
      try {
        entries = readdirSync(current, { withFileTypes: true });
      } catch {
        continue; // unreadable: the agent cannot read it either
      }
      for (const entry of entries) {
        if (++seen > scanLimit) return 'too_big';
        const full = path.join(current, entry.name);
        if (forbiddenNameIn(full) !== undefined) return 'forbidden';
        if (entry.isDirectory() && !entry.isSymbolicLink()) queue.push(full);
      }
    }
    return 'ok';
  }

  /** Returns the real path of an acceptable folder or throws AccessFolderError. */
  function validateFolder(input: string): string {
    if (typeof input !== 'string' || !path.isAbsolute(input)) throw new AccessFolderError('not_absolute');
    const cfg = deps.zones();
    let real: string;
    try {
      real = judgePath(input, 'read', cfg).real;
    } catch (e) {
      if (e instanceof PathGuardError) throw new AccessFolderError(e.reason === 'forbidden' ? 'forbidden' : 'invalid');
      throw e;
    }
    let stat;
    try {
      stat = statSync(real);
    } catch {
      throw new AccessFolderError('not_found');
    }
    if (!stat.isDirectory()) throw new AccessFolderError('not_folder');
    if (same(path.parse(real).root, real)) throw new AccessFolderError('drive_root');
    // application and system folders lying inside the chosen one (the project folder, C:\)
    if ([...cfg.protectedPaths, ...cfg.systemDirs].some((zone) => contains(real, path.resolve(zone)))) throw new AccessFolderError('contains_protected');
    if (contains(real, path.resolve(deps.profileDir))) throw new AccessFolderError('profile');
    const scan = scanForForbidden(real);
    if (scan === 'forbidden') throw new AccessFolderError('contains_forbidden');
    if (scan === 'too_big') throw new AccessFolderError('too_big');
    return real;
  }

  const reject = (input: unknown, reason: FolderRefusal) =>
    deps.actionLog.append({ tool: 'access:folder_rejected', args: { path: typeof input === 'string' ? input : String(input), reason }, decision: 'denied', result: 'rejected' });

  /** A change of level that needs no click (down to 1 from the timer, Stop, the kill switch...). */
  function setLevel(to: AccessLevel, source: AccessSource): void {
    if (level === to) return;
    const from = level;
    level = to;
    if (to !== 3) {
      hour = null;
      systemWrite = false;
      direct = false;
    }
    levelChanged(from, to, source); // the agent and the waiting requests first, the journal after
    journalLevel(from, to, source, 'auto');
  }

  return {
    /** Reads the saved folders. The level is NOT read: it always starts at 1. */
    async load(): Promise<void> {
      let saved: unknown;
      try {
        saved = JSON.parse((await deps.store.getRaw(FOLDERS_KEY)) ?? '[]');
      } catch (e) {
        deps.log.warn('access: the saved folders could not be read, the list is empty', { error: messageOf(e) });
        saved = [];
      }
      const candidates = Array.isArray(saved) ? saved.filter((v): v is string => typeof v === 'string') : [];
      const kept: string[] = [];
      for (const item of candidates) {
        try {
          const real = validateFolder(item);
          if (!kept.some((k) => same(k, real))) kept.push(real);
        } catch (e) {
          if (!(e instanceof AccessFolderError)) throw e;
          reject(item, e.reason); // the folder was valid once; it changed on disk
        }
      }
      folders = kept.slice(0, MAX_ACCESS_FOLDERS);
      if (folders.length !== candidates.length) {
        try {
          await saveFolders(folders);
        } catch (e) {
          deps.log.error('access: the cleaned list could not be saved', { error: messageOf(e) });
        }
      }
      const savedDuration = await deps.store.getRaw(DURATION_KEY).catch(() => undefined);
      durationMinutes = savedDuration === 'unlimited' ? null : isLevel3Minutes(Number(savedDuration)) && /^[0-9]+$/.test(savedDuration ?? '') ? Number(savedDuration) : LEVEL3_MINUTES_DEFAULT;
      cloudFilesWanted = (await deps.store.getRaw(CLOUD_FILES_KEY).catch(() => undefined)) !== 'false';
      everLevel3 = (await deps.store.getRaw(EVER_L3_KEY).catch(() => undefined)) === '1';
      level = 1;
      hour = null;
      systemWrite = false;
      pending = null;
      deps.actionLog.append({ tool: 'setting:access_level', args: { from: null, to: 1, source: 'start' }, decision: 'auto', result: 'changed' });
      notify();
    },

    state,
    /**
     * Called by main every second. Ends level 3 when the hour is over, gives the 5-minute notice once, and refreshes
     * the window when the end moved (the system time was changed).
     */
    tick(): void {
      expireIfDue();
      if (level !== 3 || hour === null || hour.unlimited) return;
      const left = remaining();
      if (!hour.warned && left <= LEVEL3_WARN_MS) {
        hour.warned = true;
        try {
          deps.onExpiring?.(left);
        } catch (e) {
          deps.log.warn('access: the notice before the end of level 3 failed', { error: messageOf(e) });
        }
      }
      const until = deps.now() + left;
      if (publishedUntil === null || Math.abs(until - publishedUntil) > 2000) notify();
    },
    /** The folders the agent may use beyond the sandbox right now: empty unless level 2 is on. */
    /** What every run is given: level 1 with no folders unless level 2 is on. Read at the moment a request is sent. */
    /** What every run is given. At level 3 it carries the wall-clock deadline, so the agent can refuse by itself after it. */
    runAccess: (): { level: AccessLevel; folders: string[]; until?: number; unlimited?: boolean; systemWrite?: boolean; cloudFiles?: boolean } => {
      expireIfDue();
      return {
        level,
        folders: level === 2 ? [...folders] : [],
        ...(level === 3 && hour !== null ? (hour.unlimited ? { unlimited: true } : { until: deps.now() + remaining() }) : {}),
        ...(level === 3 && systemWrite ? { systemWrite: true } : {}),
        ...(level === 3 && (cloudFilesWanted || direct) ? { cloudFiles: true } : {}),
      };
    },
    roots: (): string[] => {
      expireIfDue();
      return level === 2 ? [...folders] : [];
    },

    /** Adds a folder the owner chose with the system dialog. Returns its real path. */
    async addFolder(input: string, source: 'user'): Promise<string> {
      let real: string;
      try {
        real = validateFolder(input);
        if (folders.some((f) => same(f, real))) throw new AccessFolderError('duplicate');
        if (folders.length >= MAX_ACCESS_FOLDERS) throw new AccessFolderError('too_many');
      } catch (e) {
        if (e instanceof AccessFolderError) reject(input, e.reason);
        throw e;
      }
      const next = [...folders, real];
      await saveFolders(next);
      folders = next;
      deps.actionLog.append({ tool: 'setting:access_folders', args: { action: 'add', path: real, source }, decision: 'auto', result: 'changed' });
      pending = null; // the text the owner was shown is out of date
      if (level === 2) setLevel(1, 'folders_changed'); // the new folder needs its own confirmation
      notify();
      return real;
    },

    async removeFolder(folder: string, source: 'user'): Promise<void> {
      const target = folders.find((f) => same(f, folder));
      if (target === undefined) return;
      const next = folders.filter((f) => f !== target);
      await saveFolders(next);
      folders = next;
      deps.actionLog.append({ tool: 'setting:access_folders', args: { action: 'remove', path: target, source }, decision: 'auto', result: 'changed' });
      pending = null;
      if (level === 2 && folders.length === 0) setLevel(1, 'folders_changed');
      notify();
    },

    /** Step one of turning a level on: nothing opens yet. Level 3 needs no folder; asking again while on is a renewal. */
    async requestEnable(wanted: EnableLevel): Promise<AccessState> {
      if (wanted !== 2 && wanted !== 3) throw new AccessError('bad_level');
      if (deps.isStopped()) throw new AccessError('stopped');
      expireIfDue();
      if (wanted === 2 && folders.length === 0) throw new AccessError('no_folders');
      if (wanted === 2 && level === 2) return state();
      const now = deps.now();
      pending = { level: wanted, armedAt: now + ENABLE_ARM_MS, expiresAt: now + ENABLE_REQUEST_MS };
      pendingCode = deps.challenge?.required() ? newCode(deps.challenge.rand) : undefined;
      wrongCodes = 0;
      notify();
      return state();
    },

    /** F2: the picture of the code of the waiting request, for the access window only (never part of the state the chat window gets). */
    challenge(): ChallengeBitmap | undefined {
      if (pending === null || pendingCode === undefined) return undefined;
      return renderChallenge(pendingCode, deps.challenge?.rand);
    },

    /** F2: a program of the agent may be running: level 3 is on now, or it was turned on before. */
    agentMayRun(): boolean {
      return level === 3 || everLevel3;
    },

    /** Step two: the owner's click. Checks the request, the 1.5 s timer and the 60 s limit. */
    async confirmEnable(wanted: EnableLevel, code?: string): Promise<EnableResult> {
      if (wanted !== 2 && wanted !== 3) return { ok: false, reason: 'no_request' };
      if (deps.isStopped()) return { ok: false, reason: 'stopped' };
      expireIfDue();
      if (pending === null || pending.level !== wanted) return { ok: false, reason: 'no_request' };
      const now = deps.now();
      if (now > pending.expiresAt) {
        pending = null;
        notify();
        return { ok: false, reason: 'expired' };
      }
      if (now < pending.armedAt) return { ok: false, reason: 'too_early' };
      if (wanted === 2 && folders.length === 0) {
        pending = null;
        notify();
        return { ok: false, reason: 'no_folders' };
      }
      if (pendingCode === undefined && deps.challenge?.required()) {
        pendingCode = newCode(deps.challenge.rand); // necessary only now: shown now, this click turns nothing on
        notify();
        return { ok: false, reason: 'code_required' };
      }
      if (pendingCode !== undefined) {
        if (code === undefined || code === '') return { ok: false, reason: 'code_required' };
        if (!codesMatch(pendingCode, code)) {
          wrongCodes++;
          if (wrongCodes >= MAX_CODE_ATTEMPTS) {
            pending = null;
            pendingCode = undefined;
            notify();
            return { ok: false, reason: 'locked' };
          }
          return { ok: false, reason: 'bad_code' };
        }
      }
      pendingCode = undefined;
      pending = null;
      const from = level;
      level = wanted;
      systemWrite = false;
      let recorded: boolean;
      if (wanted === 3) {
        markLevel3();
        const unlimited = deps.level3Ms === undefined && durationMinutes === null;
        const ms = deps.level3Ms !== undefined ? hourMs : durationMinutes === null ? 0 : durationMinutes * 60_000;
        hour = { endWall: now + ms, endMono: mono() + ms, warned: false, unlimited };
        recorded = journalLevel(from, 3, 'user', 'approved', unlimited ? { unlimited: true, ...(from === 3 ? { extend: true } : {}) } : { durationMs: ms, expiresAt: now + ms, ...(from === 3 ? { extend: true } : {}) });
      } else {
        hour = null;
        recorded = journalLevel(from, 2, 'user', 'approved', { folders: folders.length });
      }
      if (!recorded) {
        // Fail-closed: a raise nobody can see in the journal does not happen. The level goes to 1 and the owner is told.
        level = 1;
        hour = null;
        if (from !== 1) levelChanged(from, 1, 'system'); // a renewal that failed: the old level is gone too
        notify();
        return { ok: false, reason: 'journal_failed' };
      }
      if (from !== level) levelChanged(from, level, 'user'); // a renewal of level 3 is not a change: waiting approvals stay
      notify();
      return { ok: true };
    },

    /** How long the next level 3 lasts (minutes 5..1440) or "no limit". Does not move the end of a level 3 that is already on. */
    async setDuration(value: number | 'unlimited', source: 'user'): Promise<AccessState> {
      if (value !== 'unlimited' && !isLevel3Minutes(value)) throw new AccessError('bad_value');
      if (deps.isStopped()) throw new AccessError('stopped');
      await deps.store.setRaw(DURATION_KEY, String(value));
      durationMinutes = value === 'unlimited' ? null : value;
      deps.actionLog.append({ tool: 'setting:access_l3_duration', args: { minutes: value === 'unlimited' ? null : value, unlimited: value === 'unlimited', source }, decision: 'auto', result: 'changed' });
      notify();
      return state();
    },

    /** The tick "write to system folders": only while level 3 is on, and gone when it ends. Turning it off is always allowed. */
    async setSystemWrite(value: boolean, source: 'user'): Promise<AccessState> {
      expireIfDue();
      if (typeof value !== 'boolean') throw new AccessError('bad_value');
      if (value) {
        if (deps.isStopped()) throw new AccessError('stopped');
        if (level !== 3) throw new AccessError('not_level3');
      }
      if (systemWrite !== value) {
        systemWrite = value && level === 3;
        deps.actionLog.append({ tool: 'setting:access_system_write', args: { value, source }, decision: 'auto', result: 'changed' });
        notify();
        levelChanged(level, level, source);
      }
      return state();
    },

    /** The switch "cloud models see files and tool results". On by default; it means nothing below level 3 and the owner may turn it off. */
    async setCloudFiles(value: boolean, source: 'user'): Promise<AccessState> {
      if (typeof value !== 'boolean') throw new AccessError('bad_value');
      if (value && deps.isStopped()) throw new AccessError('stopped');
      if (cloudFilesWanted !== value) {
        await deps.store.setRaw(CLOUD_FILES_KEY, String(value));
        cloudFilesWanted = value;
        deps.actionLog.append({ tool: 'setting:access_cloud_files', args: { value, source }, decision: 'auto', result: 'changed' });
        notify();
      }
      return state();
    },

    /**
     * Only for a checkpoint of the restart as administrator that passed its checks (one-time, young, whole): the level the owner had turned on
     * before the restart goes on, with the same end. No other way raises the level without a click.
     */
    restoreLevel3(from: { until?: number | undefined; unlimited?: boolean | undefined }): void {
      if (deps.isStopped() || level === 3) return;
      const n = deps.now();
      const ms = from.unlimited === true ? 0 : (from.until ?? 0) - n;
      if (from.unlimited !== true && ms <= 0) return;
      level = 3;
      markLevel3();
      hour = { endWall: n + ms, endMono: mono() + ms, warned: false, unlimited: from.unlimited === true };
      journalLevel(1, 3, 'system', 'auto', { restored: 'elevated restart' });
      levelChanged(1, 3, 'system');
      notify();
    },

    /**
     * The switch "Авто" (stage 12, the owner's order): level 3 with no end, turned on by the owner's click in the main window, without the
     * access window and its code. The kill switch, the button of the top bar and a restart of the app end it like any level 3.
     */
    enableDirect(): boolean {
      if (deps.isStopped()) return false;
      const from = level;
      const n = deps.now();
      pending = null;
      pendingCode = undefined;
      level = 3;
      direct = true;
      markLevel3();
      hour = { endWall: n, endMono: mono(), warned: true, unlimited: true };
      journalLevel(from, 3, 'user', 'approved', { unlimited: true, auto: true });
      if (from !== 3) levelChanged(from, 3, 'user');
      notify();
      return true;
    },
    /** Level 3 is held by the switch "Авто". */
    isDirect: (): boolean => level === 3 && direct,

    async cancelEnable(): Promise<AccessState> {
      if (pending !== null) {
        pending = null;
        notify();
      }
      return state();
    },

    /** The owner turns the level off in the access window. */
    async disable(source: 'user'): Promise<AccessState> {
      pending = null;
      setLevel(1, source);
      notify();
      return state();
    },

    /** The Stop button of the chat header: level 1. Its source is fixed by main ("button"). */
    async stop(source: 'button'): Promise<AccessState> {
      const changed = level !== 1 || pending !== null;
      pending = null;
      setLevel(1, source);
      if (changed) notify();
      return state();
    },

    /** The kill switch or a restart: level 1 whatever was on. The chosen folders stay. */
    async reset(source: 'kill' | 'stop' | 'system'): Promise<void> {
      const changed = level !== 1 || pending !== null;
      pending = null;
      setLevel(1, source);
      if (changed) notify();
    },
  };
}

export type AccessService = ReturnType<typeof createAccessService>;
