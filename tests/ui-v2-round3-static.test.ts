import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// UI v2, round 3 (styles), adapted to the redesign: the chat grows from the bottom, the brand in the bar, the menu, widths of the screens.

const ROOT = path.resolve('src/app/renderer');
const css = readFileSync(path.join(ROOT, 'app.css'), 'utf8') + readFileSync(path.join(ROOT, 'screens.css'), 'utf8');
const read = (f: string): string => readFileSync(path.join(ROOT, f), 'utf8');

const rules = (text: string, selector: string): string => {
  const out: string[] = [];
  for (const chunk of text.split('}')) {
    const open = chunk.lastIndexOf('{');
    if (open < 0) continue;
    const head = chunk.slice(0, open).split('*/').pop()!.trim();
    if (head.split(',').map((s) => s.trim()).includes(selector)) out.push(chunk.slice(open + 1));
  }
  return out.join(' ');
};

describe('the chat grows from the bottom, like a messenger', () => {
  it('a short thread sits against the input: the column is at least as tall as the area and pushes its messages down; the scroll is one container', () => {
    expect(rules(css, '.thread__col')).toMatch(/min-height:\s*100%/);
    expect(rules(css, '.thread__col')).toMatch(/justify-content:\s*flex-end/);
    expect(rules(css, '.thread')).toMatch(/overflow-y:\s*auto/);
  });
  it('a running tool line does not take free room away from the messages', () => {
    expect(rules(css, '.toolline--live')).not.toMatch(/margin:\s*auto/);
  });
  it('an empty chat is one block in the middle of the area (room above and below it), no hole at the bottom', () => {
    expect(rules(css, '.empty')).toMatch(/margin:\s*auto 0|margin-block:\s*auto/);
  });
});

describe('the name in the bar is a mark', () => {
  it('the local picture stands left of the name, decorative, on a light round tile', () => {
    const t = read('components/TopBar.tsx');
    expect(t).toMatch(/import logoUrl from '\.\.\/\.\.\/\.\.\/\.\.\/assets\/icon-tray\.png'/);
    expect(t).toMatch(/<img className="topbar__logo" src=\{logoUrl\} alt=""/);
    expect(t).not.toMatch(/\bstyle=|https?:\/\//);
    const r = rules(css, '.topbar__logo');
    expect(r).toMatch(/background:\s*#[0-9a-f]{6}/i); // the black picture does not vanish on the dark bar
    expect(r).toMatch(/border-radius:\s*50%/);
  });
  it('the letters are drawn in the accent colour, with no animation', () => {
    expect(rules(css, '.topbar__brand')).toMatch(/color:\s*var\(--color-accent\)/);
    expect(rules(css, '.topbar__brand') + rules(css, '.topbar__logo')).not.toMatch(/animation|@keyframes/);
  });
});

describe('the menu', () => {
  it('the version comes from package.json through the build (and the test run), not from a number written in the code', () => {
    for (const f of ['electron.vite.config.ts', 'vitest.config.ts']) {
      const t = readFileSync(path.resolve(f), 'utf8');
      expect(t, f).toMatch(/__APP_VERSION__/);
      expect(t, f).toMatch(/package\.json/);
    }
    expect(read('components/Sidebar.tsx')).not.toMatch(/\d+\.\d+\.\d+/);
  });
  it('the service group sits at the bottom of the menu; in a narrow window the menu keeps only the icons', () => {
    expect(rules(css, '.sidebar__group--bottom')).toMatch(/margin-top:\s*auto/);
    const from = css.lastIndexOf('@media (max-width: 900px)');
    const block = css.slice(from, from + css.slice(from).search(/\r?\n\}\r?\n/));
    expect(block).toMatch(/\.sidebar\s*\{[^}]*width:\s*var\(--sidebar-width-collapsed\)/);
    expect(block).toMatch(/\.sidebar \.sidebar__label/);
  });
  it('the harness of the screenshots checks the top bar at every size (stop-all, overlaps, sideways scroll)', () => {
    const h = readFileSync(path.resolve('scripts/ui-shot/harness.cjs'), 'utf8');
    expect(h).toMatch(/topbarOverlaps/);
    expect(h).toMatch(/horizontalOverflow/);
    expect(h).toMatch(/stop-all is hidden or outside the window/);
  });
});

describe('the content does not stretch on a wide screen (1920 px and more)', () => {
  const px = (text: string): number => Number(/max-width:\s*(\d+)px/.exec(text)?.[1] ?? Number.NaN);
  it('the screens with cards (settings, models, memory, questions) stop at a readable width and stand in the middle', () => {
    const r = rules(css, '.settings');
    const w = px(r);
    expect(w).toBeGreaterThanOrEqual(800);
    expect(w).toBeLessThanOrEqual(1100);
    expect(r).toMatch(/margin:\s*0 auto|margin-inline:\s*auto/);
    expect(r).toMatch(/width:\s*100%/);
  });
  it('the cap is a maximum only: below it the content takes the whole width', () => {
    expect(rules(css, '.settings')).not.toMatch(/(^|[^-])width:\s*\d+px/);
  });
  it('the logs screen opts out of the cap: the whole width', () => {
    expect(rules(css, '.settings--wide')).toMatch(/max-width:\s*none/);
    expect(read('components/LogsScreen.tsx')).toMatch(/<Page\b[^>]*\bwide\b/);
    expect(read('components/ui/index.tsx')).toMatch(/'settings settings--wide ds-page'/);
    for (const f of ['SettingsScreen', 'ModelsScreen', 'McpScreen', 'MemoryScreen', 'HelpScreen']) expect(read(`components/${f}.tsx`), f).not.toMatch(/settings--wide/);
  });
  it('the chat keeps its own column (820 px) and does not use the cap of the screens', () => {
    expect(rules(css, '.thread__col')).toMatch(/max-width:\s*var\(--col-width\)/);
    expect(rules(css, '.chat')).not.toMatch(/max-width/);
  });
});
