import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// UI v2 round 2, styles: stop-all never hides, the capsule, the cards fill the panel, grey modes look grey.

const ROOT = path.resolve('src/app/renderer');
const css = readFileSync(path.join(ROOT, 'app.css'), 'utf8') + readFileSync(path.join(ROOT, 'screens.css'), 'utf8');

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

/** The text of every @media block (the closing brace at the start of a line). */
const mediaBlocks = (): string[] => {
  const blocks: string[] = [];
  const re = /@media[^{]*\{/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(css)) !== null) {
    const end = css.slice(m.index).search(/\r?\n\}/);
    blocks.push(css.slice(m.index, end < 0 ? undefined : m.index + end));
  }
  return blocks;
};

describe('"Остановить всё" is never hidden, at any window width', () => {
  it('no media block hides, clips or shrinks the window bar, the group of its controls or the red button', () => {
    for (const b of mediaBlocks()) {
      for (const sel of ['.topbar', '.topbar__controls', '.topbar__capsule', '.topbar__kill']) {
        const re = new RegExp(`${sel.replace('.', '\.')}(?![\w-])[^{]*\{[^}]*(display:\s*none|visibility:\s*hidden|overflow:\s*hidden|flex-shrink:\s*1)`);
        expect(b, sel).not.toMatch(re);
      }
      expect(b).not.toMatch(/\.header__[^{]*\{[^}]*display:\s*none/);
    }
  });
  it('the red button is a pill that does not shrink and nothing clips the group it sits in', () => {
    expect(rules(css, '.topbar__kill')).toMatch(/flex-shrink:\s*0/);
    expect(rules(css, '.topbar__kill')).toMatch(/border-radius:\s*var\(--radius-pill\)/);
    expect(rules(css, '.topbar__capsule')).not.toMatch(/overflow/);
  });
  it('the bar leaves the system buttons and 16 px free at the right; it is one row, the other items shorten themselves instead of wrapping', () => {
    const bar = rules(css, '.topbar');
    expect(bar).toMatch(/flex-wrap:\s*nowrap/);
    expect(bar).toMatch(/padding-right:\s*calc\(var\(--titlebar-reserve\)\s*\+\s*var\(--space-4\)\)/);
  });
});

describe('the status panel', () => {
  it('scrolls inside itself when short (it is a drawer over the chat)', () => {
    expect(rules(css, '.status')).toMatch(/overflow-y:\s*auto/);
  });
});

describe('the modes list', () => {
  it('a grey mode is dimmed and has no pointer cursor; the list is solid, not see-through', () => {
    const later = rules(css, '.mode__item--later');
    expect(later).toMatch(/opacity:\s*0\.\d/);
    expect(later).toMatch(/cursor:\s*default/);
    expect(rules(css, '.mode__list')).toMatch(/background:\s*var\(--color-surface-2\)/);
  });
  it('opens upward: the input is at the bottom of the window', () => {
    expect(rules(css, '.mode__list')).toMatch(/bottom:\s*calc\(100%/);
  });
});

describe('only classes and local things', () => {
  it('the new components use no inline style and no outside address', () => {
    for (const f of ['ModeSelector.tsx', 'HelpScreen.tsx', 'EmptyChat.tsx', 'TopBar.tsx', 'PermissionsBar.tsx', 'Composer.tsx', 'StatusPanel.tsx', 'MessageCard.tsx', 'Markdown.tsx', 'CopyButton.tsx', 'Sidebar.tsx', 'SettingsScreen.tsx', 'VoiceIndicator.tsx']) {
      const t = readFileSync(path.join(ROOT, 'components', f), 'utf8');
      expect(t, f).not.toMatch(/\bstyle=/);
      expect(t, f).not.toMatch(/https?:\/\//);
    }
  });
});
