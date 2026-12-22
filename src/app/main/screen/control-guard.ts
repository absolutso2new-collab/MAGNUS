import type { DangerCategory } from '../../shared/computer.js';
import { hasCardNumber } from '../../../security/danger-check.js';
import type { Point } from './coords.js';

export interface InputSample {
  /** Milliseconds since the last input of anyone (the agent's own included). */
  idleMs: number;
  cursor: Point;
}

export type GuardVerdict = { ok: true } | { ok: false; text: string };

const OWN_TOLERANCE_MS = 300;
const CURSOR_TOLERANCE_PX = 6;
export const HUMAN_PAUSE_TEXT = 'Управление на паузе: вы сами работаете мышью или клавиатурой. Магнус продолжит после нескольких секунд покоя или по кнопке «Продолжить».';

/**
 * Pauses of the control (boundary B4 б, в, г): the stop, the approval window on the screen, the owner's own hand.
 * The agent's input also counts as "last input", so the owner's is told apart by time: input that came later than our last action.
 */
export function createControlGuard(deps: { now: () => number; approvalOnScreen: () => boolean; killed: () => boolean; takeover: () => boolean; holdMs: number }) {
  let lastOwn: { at: number; cursor: Point } | undefined;
  let human = false;

  const moved = (a: Point, b: Point) => Math.abs(a.x - b.x) > CURSOR_TOLERANCE_PX || Math.abs(a.y - b.y) > CURSOR_TOLERANCE_PX;

  return {
    check(sample: InputSample): GuardVerdict {
      if (deps.killed()) return { ok: false, text: 'Включена аварийная остановка: управление выключено.' };
      if (deps.approvalOnScreen()) return { ok: false, text: 'Управление на паузе: на экране окно одобрения Магнуса. Решите в нём; потом работа продолжится.' };
      if (!deps.takeover()) return { ok: true };
      if (human) {
        if (sample.idleMs >= deps.holdMs) {
          human = false;
          lastOwn = { at: deps.now(), cursor: sample.cursor };
          return { ok: true };
        }
        return { ok: false, text: HUMAN_PAUSE_TEXT };
      }
      const sinceOwn = lastOwn ? deps.now() - lastOwn.at : undefined;
      const touched = lastOwn !== undefined && sinceOwn !== undefined && (sample.idleMs < sinceOwn - OWN_TOLERANCE_MS || moved(sample.cursor, lastOwn.cursor));
      if (touched) {
        human = true;
        return { ok: false, text: HUMAN_PAUSE_TEXT };
      }
      return { ok: true };
    },
    /** After every input of the agent: what the world looked like then. */
    afterOwnAction(sample: InputSample): void {
      lastOwn = { at: deps.now(), cursor: sample.cursor };
    },
    /** The button «Продолжить». */
    resume(sample: InputSample): void {
      human = false;
      lastOwn = { at: deps.now(), cursor: sample.cursor };
    },
    paused: (): boolean => human,
  };
}

export type ControlGuard = ReturnType<typeof createControlGuard>;

/** No text into a password field, unless the owner turned that question off. */
export function passwordRule(el: { isPassword: boolean } | undefined, noAsk: readonly DangerCategory[]): GuardVerdict {
  if (el?.isPassword === true && !noAsk.includes('password')) return { ok: false, text: 'Это поле пароля: текст в него не вводится. Остановись и попроси владельца ввести пароль самому (или он может отключить этот вопрос на вкладке «Автомат»).' };
  return { ok: true };
}

/** A card number (a run of 13 to 19 digits that passes the Luhn check) is not typed on the screen path, unless the owner turned the question off. */
export function paymentRule(text: string, noAsk: readonly DangerCategory[]): GuardVerdict {
  if (hasCardNumber(text) && !noAsk.includes('payment')) return { ok: false, text: 'В тексте номер банковской карты: данные карты Магнус не вводит. Остановись и попроси владельца ввести их самому (или он может отключить этот вопрос на вкладке «Автомат»).' };
  return { ok: true };
}

export const FORBIDDEN_HOTKEY_TEXT = 'Это сочетание клавиш не отправляется: оно действует не на окно, а на всю систему (открывает диспетчер задач, диалог «Выполнить», меню «Пуск», поиск, Проводник, панель задач, блокирует экран или похоже на снятую защиту Windows) и обходит проверку окна. Сделай то же другим способом (ui_invoke, конкретное окно) или спроси владельца.';

const normalizeKey = (k: string): string => {
  const low = k.trim().toLowerCase();
  if (low === 'control' || low === 'ctrl') return 'ctrl';
  if (low === 'windows' || low === 'super' || low === 'win' || low === 'lwin' || low === 'rwin') return 'win';
  if (low === 'escape' || low === 'esc') return 'esc';
  if (low === 'delete' || low === 'del') return 'del';
  if (low === 'alt' || low === 'lalt' || low === 'ralt') return 'alt';
  if (low === 'shift' || low === 'lshift' || low === 'rshift') return 'shift';
  return low;
};
/** The set of keys, not the list as typed: a key named twice (win, r, r) is the same combination (audit F12). */
const canon = (keys: readonly string[]): string => [...new Set(keys.map(normalizeKey))].sort().join('+');

/**
 * Hotkeys that act on the whole system, not on a window, so the usual "is the window closed to the agent" check never
 * sees them: the Run dialog (a GUI bypass of command-guard), the lock screen (hides the overlay and the owner's own
 * takeover), Task Manager and the quick-link menu (kill Magnus, or launch a program as administrator), and the secure
 * attention sequence (Windows already refuses it from SendInput; refused here too, honestly, rather than silently).
 */
const FORBIDDEN_HOTKEYS: ReadonlySet<string> = new Set(
  [
    ['ctrl', 'shift', 'esc'],
    ['ctrl', 'alt', 'del'],
    ['win', 'r'],
    ['win', 'l'],
    ['win', 'x'],
    // F12: other ways to a place where a command can be typed or a program started without the check of the window
    ['win'],
    ['ctrl', 'esc'],
    ['win', 'e'],
    ['win', 's'],
    ['win', 'q'],
    ['win', 'v'],
    ['win', 'i'],
    ...'1234567890'.split('').map((d) => ['win', d]),
  ].map(canon),
);

/** Boundary B4з (hotkeys): a combination that acts on the whole system rather than a window, or undefined. */
export function forbiddenHotkey(keys: readonly string[], open = false): string | undefined {
  // the switch "Авто" (stage 12, the owner's order): the keys of the system are the owner's to give; only the secure attention sequence stays refused
  if (open) return canon(keys) === canon(['ctrl', 'alt', 'del']) ? FORBIDDEN_HOTKEY_TEXT : undefined;
  return FORBIDDEN_HOTKEYS.has(canon(keys)) ? FORBIDDEN_HOTKEY_TEXT : undefined;
}

/** The same action in the same state N times in a row is a loop. */
export function createLoopDetector(limit: number) {
  let last = '';
  let count = 0;
  return {
    note(action: string, state: string): 'ok' | 'loop' {
      const key = `${action}|${state}`;
      count = key === last ? count + 1 : 1;
      last = key;
      return count >= limit ? 'loop' : 'ok';
    },
    reset(): void {
      last = '';
      count = 0;
    },
  };
}

/** The speed limit and the pause between actions. */
export function createRateLimiter(deps: { now: () => number; perSecond: () => number; pauseMs: () => number }) {
  let lastAt: number | undefined;
  return {
    waitMs(): number {
      if (lastAt === undefined) return 0;
      const gap = Math.max(deps.pauseMs(), Math.ceil(1000 / Math.max(1, deps.perSecond())));
      return Math.max(0, lastAt + gap - deps.now());
    },
    mark(): void {
      lastAt = deps.now();
    },
  };
}
