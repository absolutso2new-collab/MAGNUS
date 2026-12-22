import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  createAccessWindowOptions,
  createApprovalWindowOptions,
  createMainWindowOptions,
  TITLEBAR_HEIGHT,
  WINDOW_BACKGROUND,
} from '../src/app/main/web-preferences.js';

// UI v2, stage 1: the glass base (tokens + base classes) and the native Windows 11 frame with a dark overlay.

const PRELOAD = path.resolve('out/preload/index.js');
const ROOT = path.resolve('src/app/renderer');
const tokens = readFileSync(path.join(ROOT, 'tokens.css'), 'utf8');
const appCss = readFileSync(path.join(ROOT, 'app.css'), 'utf8') + readFileSync(path.join(ROOT, 'screens.css'), 'utf8');

/** The value of a custom property in :root of tokens.css. */
const token = (name: string): string | undefined => new RegExp(`${name}\\s*:\\s*([^;]+);`).exec(tokens)?.[1]?.trim();
/** The text of every rule whose selector is exactly this one. */
const rules = (css: string, selector: string): string => {
  const out: string[] = [];
  for (const chunk of css.split('}')) {
    const open = chunk.lastIndexOf('{');
    if (open < 0) continue;
    const head = chunk.slice(0, open).split('*/').pop()!.trim();
    if (head === selector) out.push(chunk.slice(open + 1));
  }
  return out.join(' ');
};

describe('the main window has the native Windows 11 frame with a dark title bar overlay', () => {
  const o = createMainWindowOptions({ preloadPath: PRELOAD, iconPath: 'x', devTools: false });
  it('hides the native title but keeps the system buttons (minimise, maximise, close)', () => {
    expect(o.titleBarStyle).toBe('hidden');
    expect(o.titleBarOverlay).toMatchObject({ height: TITLEBAR_HEIGHT });
    expect(o.frame).not.toBe(false); // a frameless window would lose the system buttons and the Windows 11 snap layouts
  });
  it('the overlay is dark like the page, with light symbols', () => {
    const overlay = o.titleBarOverlay as { color: string; symbolColor: string };
    expect(overlay.color.toLowerCase()).toBe(WINDOW_BACKGROUND.toLowerCase());
    expect(overlay.symbolColor).toMatch(/^#[0-9a-f]{6}$/i);
  });
  it('the security values of the window do not change', () => {
    expect(o.webPreferences).toMatchObject({ sandbox: true, contextIsolation: true, nodeIntegration: false });
  });
  it('the approval and the access windows keep their own native frame (they are not changed)', () => {
    for (const w of [createApprovalWindowOptions({ preloadPath: PRELOAD, iconPath: 'x', devTools: false }), createAccessWindowOptions({ preloadPath: PRELOAD, iconPath: 'x', devTools: false })]) {
      expect(w.titleBarStyle).toBeUndefined();
      expect(w.titleBarOverlay).toBeUndefined();
      expect(w.frame).toBeUndefined();
    }
  });
});

describe('tokens', () => {
  it('--color-bg is the colour the window shows before the page is painted', () => {
    expect(token('--color-bg')?.toLowerCase()).toBe(WINDOW_BACKGROUND.toLowerCase());
  });
  it('--titlebar-height is the height of the overlay', () => {
    expect(token('--titlebar-height')).toBe(`${TITLEBAR_HEIGHT}px`);
  });
  it.each(['--glass-bg', '--glass-bg-solid', '--glass-line', '--glass-blur', '--shadow-glass', '--radius-lg', '--color-accent-glow', '--sidebar-width'])('defines %s', (name) => {
    expect(token(name)).toBeDefined();
  });
  it('the colours that the approval and the access windows use are not changed', () => {
    expect(token('--color-surface')).toBe('#111a24');
    expect(token('--color-line')).toBe('#213245');
    expect(token('--color-danger')).toBe('#ff5d6c');
    expect(token('--radius-md')).toBe('8px');
  });
});

describe('the card base', () => {
  it('.glass (the name of the card class is kept in the components) is a flat solid card: a thin line, no blur', () => {
    const r = rules(appCss, '.glass');
    expect(r).toMatch(/border:\s*1px solid var\(--color-line\)/);
    expect(r).toMatch(/background:\s*var\(--color-surface\)/);
    expect(r).not.toMatch(/backdrop-filter|rgba/);
  });
  it('has the drag and no-drag classes for the title bar', () => {
    expect(rules(appCss, '.app-drag')).toMatch(/-webkit-app-region:\s*drag/);
    expect(rules(appCss, '.app-nodrag')).toMatch(/-webkit-app-region:\s*no-drag/);
  });
  it('takes fonts and images only from the package: no remote url() and no remote @import', () => {
    for (const css of [tokens, appCss]) {
      expect(css).not.toMatch(/url\(\s*['"]?(https?:)?\/\//i);
      for (const m of css.matchAll(/@import\s+(?:url\()?['"]([^'"]+)['"]/g)) expect(m[1]).toMatch(/^(\.\/|@fontsource\/)/);
    }
  });
});
