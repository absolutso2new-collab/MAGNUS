import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// UI v2, after checkpoint 1: dark scrollbars and a gap between "Остановить всё" and the system window buttons.

const ROOT = path.resolve('src/app/renderer');
const css = readFileSync(path.join(ROOT, 'app.css'), 'utf8') + readFileSync(path.join(ROOT, 'screens.css'), 'utf8');
const tokens = readFileSync(path.join(ROOT, 'tokens.css'), 'utf8');

const rules = (text: string, selector: string): string => {
  const out: string[] = [];
  for (const chunk of text.split('}')) {
    const open = chunk.lastIndexOf('{');
    if (open < 0) continue;
    const head = chunk.slice(0, open).split('*/').pop()!.trim();
    if (head === selector) out.push(chunk.slice(open + 1));
  }
  return out.join(' ');
};
const token = (name: string): string | undefined => new RegExp(`${name}\\s*:\\s*([^;]+);`).exec(tokens)?.[1]?.trim();
const px = (value: string | undefined): number => Number(/^(\d+)px$/.exec(value ?? '')?.[1] ?? NaN);

describe('found on the screenshots: the list of providers looks like the other cards', () => {
  it('is a list of bordered rows, not bullet lines in a monospace font', () => {
    const list = rules(css, '.limits__providers');
    expect(list).toMatch(/list-style:\s*none/);
    expect(list).toMatch(/display:\s*flex/);
    const row = rules(css, '.limits__providers li');
    expect(row).toMatch(/border:\s*1px solid var\(--glass-line\)/);
    expect(row).toMatch(/border-radius:\s*var\(--radius-md\)/);
    expect(row).toMatch(/display:\s*flex/);
  });
  it('a provider that cannot be used stays grey', () => {
    expect(rules(css, '.limits__providers li.limits__blocked')).toMatch(/opacity/);
  });
});

describe('dark scrollbars (the white bar in the message area)', () => {
  it('the page declares a dark colour scheme, so the system scrollbars and form controls are dark', () => {
    expect(rules(css, ':root') + rules(css, 'html')).toMatch(/color-scheme:\s*dark/);
  });
  it('the scrolling areas take their scrollbar colours from the tokens (classes only, no inline style)', () => {
    for (const selector of ['.thread', '.sidebar', '.logs__list']) {
      expect(rules(css, selector), selector).toMatch(/scrollbar-color:\s*var\(--color-[a-z-]+\)\s+transparent/);
    }
  });
});

describe('"Остановить всё" keeps clear of the system window buttons', () => {
  it('the width taken by the system buttons is a token made from the title bar area', () => {
    const reserve = token('--titlebar-reserve') ?? '';
    expect(reserve).toMatch(/env\(titlebar-area-x/);
    expect(reserve).toMatch(/env\(titlebar-area-width/);
    expect(reserve).toMatch(/100vw/);
  });
  it('the bar leaves that width and at least 16 px more free on the right', () => {
    const r = rules(css, '.topbar');
    const m = /padding-right:\s*calc\(var\(--titlebar-reserve\)\s*\+\s*var\(--space-(\d)\)\)/.exec(r);
    expect(m, 'padding-right of .topbar').not.toBeNull();
    expect(px(token(`--space-${m![1]}`))).toBeGreaterThanOrEqual(16);
  });
  it('the bar reaches both edges of the window (the grid of the page has no outer padding), so the padding is measured from the system buttons', () => {
    expect(rules(css, '.app')).not.toMatch(/padding/);
    expect(rules(css, '.topbar')).toMatch(/grid-column:\s*1 \/ -1/);
  });
  it('without the overlay (the variable is not defined) the reserve is zero and the bar keeps its normal padding', () => {
    // env(titlebar-area-x, 0px) and env(titlebar-area-width, 100vw) fall back to 0 and the full width
    expect(token('--titlebar-reserve')).toMatch(/env\(titlebar-area-x,\s*0px\)/);
    expect(token('--titlebar-reserve')).toMatch(/env\(titlebar-area-width,\s*100vw\)/);
  });
  it('the stop-all button stays whole: it does not shrink and nothing clips it', () => {
    expect(rules(css, '.topbar__kill')).toMatch(/flex-shrink:\s*0/);
    expect(rules(css, '.topbar')).not.toMatch(/overflow/);
    expect(rules(css, '.topbar__controls')).not.toMatch(/overflow/);
  });
});
