import { describe, expect, it } from 'vitest';
import { ZOOM_MAX, ZOOM_MIN, nextZoomLevel, parseZoomLevel, zoomAction } from '../src/app/main/zoom-keys.js';

const key = (over: Partial<{ type: string; control: boolean; shift: boolean; alt: boolean; meta: boolean; key: string; code: string }>) => ({
  type: 'keyDown',
  control: true,
  shift: false,
  alt: false,
  meta: false,
  key: '',
  code: '',
  ...over,
});

describe('zoom keys', () => {
  it('Ctrl + = zooms in without Shift', () => {
    expect(zoomAction(key({ key: '=', code: 'Equal' }))).toBe('in');
  });

  it('Ctrl + Shift + = and the numpad plus zoom in', () => {
    expect(zoomAction(key({ key: '+', code: 'Equal', shift: true }))).toBe('in');
    expect(zoomAction(key({ key: '+', code: 'NumpadAdd' }))).toBe('in');
  });

  it('works on the Russian layout (the key is a letter, the code is the same)', () => {
    expect(zoomAction(key({ key: 'ю', code: 'Equal' }))).toBe('in');
    expect(zoomAction(key({ key: 'ъ', code: 'Minus' }))).toBe('out');
  });

  it('Ctrl + - and the numpad minus zoom out', () => {
    expect(zoomAction(key({ key: '-', code: 'Minus' }))).toBe('out');
    expect(zoomAction(key({ key: '-', code: 'NumpadSubtract' }))).toBe('out');
  });

  it('Ctrl + 0 resets', () => {
    expect(zoomAction(key({ key: '0', code: 'Digit0' }))).toBe('reset');
    expect(zoomAction(key({ key: '0', code: 'Numpad0' }))).toBe('reset');
  });

  it('ignores key up, other modifiers and keys without Ctrl', () => {
    expect(zoomAction(key({ key: '=', code: 'Equal', type: 'keyUp' }))).toBeUndefined();
    expect(zoomAction(key({ key: '=', code: 'Equal', control: false }))).toBeUndefined();
    expect(zoomAction(key({ key: '=', code: 'Equal', alt: true }))).toBeUndefined();
    expect(zoomAction(key({ key: '=', code: 'Equal', meta: true }))).toBeUndefined();
    expect(zoomAction(key({ key: 'a', code: 'KeyA' }))).toBeUndefined();
  });

  it('reads the saved level back: a number inside the limits, anything else is the normal size', () => {
    expect(parseZoomLevel('1.5')).toBe(1.5);
    expect(parseZoomLevel('-1')).toBe(-1);
    expect(parseZoomLevel('99')).toBe(ZOOM_MAX);
    expect(parseZoomLevel('-99')).toBe(ZOOM_MIN);
    expect(parseZoomLevel(undefined)).toBe(0);
    expect(parseZoomLevel('abc')).toBe(0);
    expect(parseZoomLevel('NaN')).toBe(0);
    expect(parseZoomLevel('Infinity')).toBe(0);
    expect(parseZoomLevel('')).toBe(0);
  });

  it('steps the level by 0.5 and stays inside the limits', () => {
    expect(nextZoomLevel(0, 'in')).toBe(0.5);
    expect(nextZoomLevel(0, 'out')).toBe(-0.5);
    expect(nextZoomLevel(1.5, 'reset')).toBe(0);
    expect(nextZoomLevel(ZOOM_MAX, 'in')).toBe(ZOOM_MAX);
    expect(nextZoomLevel(ZOOM_MIN, 'out')).toBe(ZOOM_MIN);
  });
});
