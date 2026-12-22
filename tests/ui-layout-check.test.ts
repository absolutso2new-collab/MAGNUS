import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { analyzeRects, COLLECT_SOURCE } = require('../scripts/ui-shot/layout-check.cjs') as {
  analyzeRects: (items: Array<Record<string, unknown>>, tolerance?: number) => Array<{ type: string; a?: string; b?: string; id?: string }>;
  COLLECT_SOURCE: string;
};

const box = (id: string, left: number, top: number, right: number, bottom: number, extra: Record<string, unknown> = {}) => ({ id, group: 'g0', left, top, right, bottom, scrollWidth: right - left, clientWidth: right - left, scrolls: false, ...extra });

describe('the layout check of ui-shot', () => {
  it('finds two boxes of one card that overlap', () => {
    const problems = analyzeRects([box('text', 0, 0, 300, 40), box('checkbox', 280, 10, 320, 50)]);
    expect(problems).toEqual([{ type: 'overlap', a: 'text', b: 'checkbox' }]);
  });
  it('does not complain about boxes that only touch, are one pixel apart in a corner, or are in different cards', () => {
    expect(analyzeRects([box('a', 0, 0, 100, 40), box('b', 100, 0, 200, 40)])).toEqual([]);
    expect(analyzeRects([box('a', 0, 0, 100, 40), box('b', 99.5, 39.5, 200, 80)])).toEqual([]);
    expect(analyzeRects([box('a', 0, 0, 100, 40), box('b', 50, 10, 200, 80, { group: 'g1' })])).toEqual([]);
  });
  it('finds a text that is wider than its box (clipped or sticking out), but not a field that scrolls on purpose', () => {
    expect(analyzeRects([box('note', 0, 0, 200, 20, { scrollWidth: 340 })])).toEqual([{ type: 'clipped', id: 'note' }]);
    expect(analyzeRects([box('code', 0, 0, 200, 20, { scrollWidth: 340, scrolls: true })])).toEqual([]);
    expect(analyzeRects([box('hidden', 0, 0, 0, 0, { scrollWidth: 50, clientWidth: 0 })])).toEqual([]);
  });
  it('the page script carries the same function (what is tested is what runs in the window)', () => {
    expect(COLLECT_SOURCE).toContain('function analyzeRects');
    expect(COLLECT_SOURCE).toContain('.app__screen');
    expect(() => new Function(`return ${COLLECT_SOURCE}`)).not.toThrow();
  });
  it('the harness runs it for the screens at every size and turns a problem into a failure of the run', () => {
    const h = readFileSync('scripts/ui-shot/harness.cjs', 'utf8');
    expect(h).toContain("require('./layout-check.cjs')");
    expect(h).toMatch(/layoutRun/);
    expect(h).toMatch(/failures\.push\(label \+ ' ' \+ key \+ ': ' \+ \(p\.type === 'overlap'/);
    for (const size of ['720x560', '1000x700', '1280x800', '1920x1080', 'dsf1.25', 'dsf1.5']) expect(h).toContain(size);
    for (const name of ['Настройки', 'Модели и ключи', 'Инструменты', 'Память', 'Логи', 'Вопросы']) expect(h).toContain(name);
    const run = readFileSync('scripts/ui-shot/run.mjs', 'utf8');
    expect(run).toContain("cpSync(path.join(here, 'layout-check.cjs')");
    expect(run).toContain('ui-layout');
  });
});

describe('the symmetry check of framed containers', () => {
  const { analyzeSymmetry } = require('../scripts/ui-shot/layout-check.cjs') as { analyzeSymmetry: (b: Array<Record<string, unknown>>, t?: number) => Array<{ type: string; id: string; above: number; below: number }> };
  const frame = (id: string, top: number, bottom: number, textTop: number, textBottom: number) => ({ id, top, bottom, textTop, textBottom });
  it('accepts equal spaces and a difference of 2 px', () => {
    expect(analyzeSymmetry([frame('a', 0, 100, 16, 84), frame('b', 0, 100, 16, 82)])).toEqual([]);
  });
  it('fails when the text sticks to the bottom border', () => {
    const problems = analyzeSymmetry([frame('card', 0, 100, 16, 98)]);
    expect(problems).toEqual([{ type: 'asymmetry', id: 'card', above: 16, below: 2 }]);
  });
  it('fails when the space below is much larger than above', () => {
    expect(analyzeSymmetry([frame('card', 0, 100, 10, 60)])).toHaveLength(1);
  });
  it('the page script and the harness carry the check and turn a violation into a failure of the run', () => {
    expect(COLLECT_SOURCE).toContain('function analyzeSymmetry');
    const h = readFileSync('scripts/ui-shot/harness.cjs', 'utf8');
    expect((h.match(/uneven padding/g) ?? []).length).toBeGreaterThanOrEqual(2);
  });
});
