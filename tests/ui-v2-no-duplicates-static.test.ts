import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// "No duplicates": styles and sources. The picture comes from assets\ through the build, nothing from outside.

const ROOT = path.resolve('src/app/renderer');
const read = (f: string): string => readFileSync(path.join(ROOT, f), 'utf8');
const css = read('app.css') + read('screens.css');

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

describe('the picture of the app', () => {
  it('is the file that lies in assets\\ (not a new one) and is imported by the component, so the build bundles it', () => {
    expect(existsSync(path.resolve('assets/icon-tray.png'))).toBe(true);
    const sidebar = read('components/TopBar.tsx'); // the picture is in the bar now, the menu has none
    expect(sidebar).toMatch(/import logoUrl from '\.\.\/\.\.\/\.\.\/\.\.\/assets\/icon-tray\.png'/);
    expect(sidebar).toMatch(/<img[^>]*src=\{logoUrl\}/);
    expect(sidebar).not.toMatch(/https?:\/\//);
    expect(sidebar).not.toMatch(/\bstyle=/);
  });
  it('the build does not turn it into a data: URL (the CSP allows img-src self only)', () => {
    expect(readFileSync(path.resolve('electron.vite.config.ts'), 'utf8')).toMatch(/assetsInlineLimit:\s*0/);
    expect(readFileSync(path.resolve('src/app/main/csp.ts'), 'utf8')).toMatch(/"img-src 'self'"/);
  });
});

describe('the removed duplicates leave no dead styles or sources', () => {
  it('no avatar, no chat title, no status header, no menu name in the styles', () => {
    for (const cls of ['chat__avatar', 'status__sub', 'sidebar__brandname', 'sidebar__brandtext', 'sidebar__brand ', 'sidebar__brandsub']) {
      expect(css, cls).not.toContain(cls);
    }
  });
  it('the name of the app is written in one component only: the bar of the window', () => {
    const files = ['App.tsx', 'components/TopBar.tsx', 'components/Sidebar.tsx', 'components/StatusPanel.tsx', 'components/Composer.tsx', 'components/SettingsScreen.tsx', 'components/ModelsScreen.tsx', 'components/McpScreen.tsx', 'components/LogsScreen.tsx', 'components/MessageCard.tsx'];
    const holders = files.filter((f) => read(f).includes('M.A.G.N.U.S'));
    expect(holders).toEqual(['components/TopBar.tsx']);
  });
});
