import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync('src/app/renderer/app.css', 'utf8');

describe('the style sheet of the top bar', () => {
  it('"Остановить всё" is never folded, hidden or cut: no fold step and no media query touches it', () => {
    const rules = css.split('}').filter((r) => /\.topbar__kill(text|mark)?\b/.test(r.split('{')[0] ?? '') && /\.fold-|@media/.test(r.split('{')[0] ?? ''));
    expect(rules).toEqual([]);
    expect(css).not.toMatch(/\.topbar__killtext\s*\{[^}]*(clip|display:\s*none)/);
    expect(/\.topbar__kill\s*\{[^}]*flex-shrink:\s*0/.test(css)).toBe(true);
  });

  it('the labels of the pills are never cut with an ellipsis; only the model chip may be', () => {
    const label = /\.pill__label\s*\{[^}]*\}/.exec(css)?.[0] ?? '';
    expect(label).not.toMatch(/text-overflow/);
    expect(css).toMatch(/\.topbar__model\s*\{[^}]*text-overflow:\s*ellipsis/);
  });

  it('the controls do not shrink, so the bar folds instead of cutting words', () => {
    expect(/\.topbar__controls\s*\{[^}]*flex:\s*none/.test(css)).toBe(true);
    expect(/\.pill\s*\{[^}]*flex:\s*none/.test(css)).toBe(true);
  });

  it('the old width media queries of the pills are gone: the fold is measured, not guessed', () => {
    expect(css).not.toMatch(/@media \(max-width: 1180px\)/);
    expect(css).not.toMatch(/@media \(min-width: 1181px\)/);
  });

  it('the steps fold from the least important to the most important, one class per step', () => {
    for (let i = 1; i <= 6; i++) expect(css, `fold-${i}`).toContain(`.topbar.fold-${i} `);
  });
});
