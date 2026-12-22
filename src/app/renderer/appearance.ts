export type TextScale = 'md' | 'lg' | 'xl';
export type MotionChoice = 'system' | 'reduced';
export interface Appearance {
  scale: TextScale;
  motion: MotionChoice;
}

export const DEFAULT_APPEARANCE: Appearance = { scale: 'md', motion: 'system' };
const KEY = 'magnus.appearance';

const isScale = (v: unknown): v is TextScale => v === 'md' || v === 'lg' || v === 'xl';
const isMotion = (v: unknown): v is MotionChoice => v === 'system' || v === 'reduced';

/** The owner's choice from this window's storage; anything unreadable gives the defaults (the page works without it). */
export function loadAppearance(): Appearance {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    if (raw && typeof raw === 'object') {
      const o = raw as Record<string, unknown>;
      return { scale: isScale(o.scale) ? o.scale : DEFAULT_APPEARANCE.scale, motion: isMotion(o.motion) ? o.motion : DEFAULT_APPEARANCE.motion };
    }
  } catch {
    // no storage, or a broken value: the defaults
  }
  return DEFAULT_APPEARANCE;
}

/** Puts the choice on the page as data attributes (the page CSP forbids style attributes; the CSS reads these). */
export function applyAppearance(a: Appearance, root: HTMLElement = document.documentElement): void {
  root.dataset.scale = a.scale;
  root.dataset.motion = a.motion === 'reduced' ? 'reduced' : 'system';
}

export function saveAppearance(a: Appearance): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(a));
  } catch {
    // not saved: it still applies until the window is closed
  }
}
