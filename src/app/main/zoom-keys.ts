export type ZoomAction = 'in' | 'out' | 'reset';

export interface ZoomKeyInput {
  type: string;
  control: boolean;
  shift: boolean;
  alt: boolean;
  meta: boolean;
  key: string;
  code: string;
}

export const ZOOM_MIN = -3;
export const ZOOM_MAX = 5;
const ZOOM_STEP = 0.5;

const IN_CODES = new Set(['Equal', 'NumpadAdd']);
const OUT_CODES = new Set(['Minus', 'NumpadSubtract']);
const RESET_CODES = new Set(['Digit0', 'Numpad0']);

/**
 * What Ctrl + key means for the page zoom. The built-in Electron menu wants Ctrl + Shift + = for "zoom in", so plain Ctrl + =
 * did nothing while Ctrl + - worked. The physical key code is used, so the Russian layout behaves the same.
 */
export function zoomAction(input: ZoomKeyInput): ZoomAction | undefined {
  if (input.type !== 'keyDown' || !input.control || input.alt || input.meta) return undefined;
  if (IN_CODES.has(input.code) || input.key === '+') return 'in';
  if (OUT_CODES.has(input.code) || input.key === '-') return 'out';
  if (RESET_CODES.has(input.code)) return 'reset';
  return undefined;
}

/** The saved level from the settings. A damaged or missing value is the normal size, never an error. */
export function parseZoomLevel(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') return 0;
  const n = Number(raw);
  if (!Number.isFinite(n)) return 0;
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, n));
}

export function nextZoomLevel(level: number, action: ZoomAction): number {
  if (action === 'reset') return 0;
  const next = level + (action === 'in' ? ZOOM_STEP : -ZOOM_STEP);
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, next));
}
