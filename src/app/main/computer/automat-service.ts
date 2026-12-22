import type { ActionEntry } from '../../../security/action-log.js';
import { AUTOMAT_CONSENT_TEXT, automatSettingsSchema, DANGER_CATEGORIES, DANGER_LABEL, DEFAULT_AUTOMAT_SETTINGS, type AutomatSettings, type DangerCategory } from '../../shared/computer.js';
import type { OwnerAnswer } from './owner-ask.js';

const SETTINGS_KEY = 'automat_settings';
/** Within this time after the end of a session the button goes on without a new window. */
const EXTEND_WINDOW_MS = 10 * 60_000;
/** Pictures of the screen in a session of the switch "Авто": the top of what the settings allow. */
const FREE_CAPTURES = 5000;

export type SessionEnd = 'time' | 'steps' | 'owner' | 'kill' | 'level' | 'restart';
export const END_TEXT: Readonly<Record<SessionEnd, string>> = {
  time: 'Сеанс «Автомата» закончился: вышло время. Продлить можно кнопкой.',
  steps: 'Сеанс «Автомата» закончился: израсходован бюджет шагов. Продлить можно кнопкой.',
  owner: 'Сеанс «Автомата» остановлен вами.',
  kill: 'Сеанс «Автомата» остановлен кнопкой «Остановить всё».',
  level: 'Сеанс «Автомата» закончился: уровень доступа 3 выключен.',
  restart: 'Сеанс «Автомата» продолжится после перезапуска от администратора.',
};

interface Session {
  startedAt: number;
  endsAt: number | null;
  stepsUsed: number;
  claudeUsed: number;
  capturesUsed: number;
}

/** What survives the restart as administrator. */
export interface SessionState extends Session {
  stepsLimit: number | null;
}

export type StartRefusal = { ok: false; reason: 'stopped' | 'level3' | 'write' | 'declined'; text: string };

/**
 * The session of the "Автомат" mode: one consent window, a budget of time, steps, Claude Code calls and pictures. Lives in main and only here.
 * The agent has no tool or message that reaches this object. Knows nothing about Electron.
 *
 * Stage 12 (the owner's order): the switch "Авто" starts a session with `startDirect`, with no window, no budget and no questions about the
 * dangerous categories. The saved settings are not changed by it: they apply again to a session started the old way.
 */
export function createAutomatService(deps: {
  store: { getRaw(k: string): Promise<string | undefined>; setRaw(k: string, v: string): Promise<void> };
  actionLog: { append(e: ActionEntry): void };
  now: () => number;
  isStopped: () => boolean;
  level3: () => boolean;
  writeOn: () => boolean;
  askOwner: (req: { tool: string; args: Record<string, unknown> }) => Promise<OwnerAnswer>;
  onChange: () => void;
  onEnded: (why: SessionEnd) => void;
}) {
  let saved: AutomatSettings = { ...DEFAULT_AUTOMAT_SETTINGS };
  let session: Session | undefined;
  let free = false;
  let endedAt: number | undefined;
  let endedWhy = '';

  /** What is in force right now: the saved settings, or the same without budgets and questions while the switch "Авто" holds the session. */
  const current = (): AutomatSettings => (free ? { ...saved, minutes: null, steps: null, claudeCalls: null, noAsk: [...DANGER_CATEGORIES], captureBudget: FREE_CAPTURES } : saved);

  const journal = (tool: string, args: Record<string, unknown>) => {
    try {
      deps.actionLog.append({ tool, args, decision: 'auto', result: 'changed' });
    } catch {
      // the journal never blocks a stop
    }
  };
  const save = () => deps.store.setRaw(SETTINGS_KEY, JSON.stringify(saved));
  const begin = (): void => {
    const now = deps.now();
    const minutes = current().minutes;
    session = { startedAt: now, endsAt: minutes === null ? null : now + minutes * 60_000, stepsUsed: 0, claudeUsed: 0, capturesUsed: 0 };
    endedAt = undefined;
    endedWhy = '';
  };
  const end = (why: SessionEnd): void => {
    if (!session) return;
    session = undefined;
    free = false;
    endedAt = deps.now();
    endedWhy = END_TEXT[why];
    journal('automat:stop', { why });
    deps.onEnded(why);
    deps.onChange();
  };
  const refusal = (): StartRefusal | undefined => {
    if (deps.isStopped()) return { ok: false, reason: 'stopped', text: 'Включена аварийная остановка. Сначала нажмите «Продолжить».' };
    if (!deps.level3()) return { ok: false, reason: 'level3', text: 'Режиму нужен уровень доступа 3. Включите его в окне доступа.' };
    if (!deps.writeOn()) return { ok: false, reason: 'write', text: 'Включите право «Запись»: без него режим не сможет действовать.' };
    return undefined;
  };

  return {
    async load(): Promise<void> {
      const raw = await deps.store.getRaw(SETTINGS_KEY).catch(() => undefined);
      if (raw === undefined) return;
      try {
        saved = automatSettingsSchema.parse({ ...DEFAULT_AUTOMAT_SETTINGS, ...(JSON.parse(raw) as object) });
      } catch {
        saved = { ...DEFAULT_AUTOMAT_SETTINGS }; // damaged: every question is back
      }
    },
    settings: (): AutomatSettings => current(),
    active: (): boolean => session !== undefined,
    /** The session is held by the switch "Авто". */
    isFree: (): boolean => session !== undefined && free,
    /** Called every second; also at every look at the state from a tool. */
    tick(): void {
      if (session && session.endsAt !== null && deps.now() >= session.endsAt) end('time');
    },
    /** One unit of the budget. False: it is spent (for steps the session ends with it). */
    spend(what: 'step' | 'claude' | 'capture'): boolean {
      this.tick();
      if (!session) return false;
      const s = current();
      if (what === 'step') {
        if (s.steps !== null && session.stepsUsed >= s.steps) {
          end('steps');
          return false;
        }
        session.stepsUsed += 1;
      } else if (what === 'claude') {
        if (s.claudeCalls !== null && session.claudeUsed >= s.claudeCalls) return false;
        session.claudeUsed += 1;
      } else {
        if (session.capturesUsed >= s.captureBudget) return false;
        session.capturesUsed += 1;
      }
      deps.onChange();
      return true;
    },
    panelPart() {
      return { active: session !== undefined, auto: session !== undefined && free, startedAt: session?.startedAt ?? null, endsAt: session?.endsAt ?? null, now: deps.now(), stepsUsed: session?.stepsUsed ?? 0, claudeUsed: session?.claudeUsed ?? 0, capturesUsed: session?.capturesUsed ?? 0, endedWhy, settings: current() };
    },
    async start(): Promise<{ ok: true } | StartRefusal> {
      const no = refusal();
      if (no) return no;
      if (session) return { ok: true };
      const answer = await deps.askOwner({ tool: 'automat_enable', args: { consent: AUTOMAT_CONSENT_TEXT } });
      if (answer !== 'allow') return { ok: false, reason: 'declined', text: 'Режим не включён.' };
      if (deps.isStopped() || !deps.level3()) return { ok: false, reason: 'level3', text: 'Пока вы решали, уровень 3 выключился. Режим не включён.' };
      begin();
      journal('automat:start', { minutes: saved.minutes, steps: saved.steps, claudeCalls: saved.claudeCalls });
      deps.onChange();
      return { ok: true };
    },
    /** The switch "Авто": the owner's own click in the main window is the consent. A session that is already on becomes a free one. */
    startDirect(): { ok: true } | StartRefusal {
      const no = refusal();
      if (no) return no;
      free = true;
      begin();
      journal('automat:start', { auto: true });
      deps.onChange();
      return { ok: true };
    },
    /** The button "Продлить": a session on, or one that ended a moment ago, starts its counters again. Later it is a new start. */
    async extend(): Promise<{ ok: boolean; text?: string }> {
      if (deps.isStopped()) return { ok: false, text: 'Включена аварийная остановка.' };
      const recent = session !== undefined || (endedAt !== undefined && deps.now() - endedAt <= EXTEND_WINDOW_MS);
      if (!recent || !deps.level3()) return this.start();
      begin();
      journal('automat:extend', {});
      deps.onChange();
      return { ok: true };
    },
    stop: (why: SessionEnd): void => end(why),
    levelDropped: (): void => end('level'),
    /** The state to keep across the restart as administrator. */
    snapshot: (): SessionState | undefined => (session ? { ...session, stepsLimit: current().steps } : undefined),
    /** Used only with a checkpoint that passed its checks. */
    restore(s: SessionState): void {
      session = { startedAt: s.startedAt, endsAt: s.endsAt, stepsUsed: s.stepsUsed, claudeUsed: s.claudeUsed, capturesUsed: s.capturesUsed };
      journal('automat:restore', {});
      deps.onChange();
    },
    async setSettings(patch: Partial<Omit<AutomatSettings, 'noAsk'>>): Promise<void> {
      saved = automatSettingsSchema.parse({ ...saved, ...patch });
      await save();
      journal('setting:automat', { keys: Object.keys(patch) });
      deps.onChange();
    },
    /** A question about one dangerous category. Turning it off takes one warning in the window of the owner; turning it on takes nothing. */
    async setNoAsk(category: DangerCategory, noAsk: boolean): Promise<void> {
      if (noAsk) {
        if (saved.noAsk.includes(category)) return;
        const answer = await deps.askOwner({ tool: 'automat_no_ask', args: { category, label: DANGER_LABEL[category] } });
        if (answer !== 'allow') return;
      }
      saved = { ...saved, noAsk: noAsk ? [...saved.noAsk.filter((c) => c !== category), category] : saved.noAsk.filter((c) => c !== category) };
      await save();
      journal('setting:automat_no_ask', { category, noAsk });
      deps.onChange();
    },
  };
}

export type AutomatService = ReturnType<typeof createAutomatService>;
