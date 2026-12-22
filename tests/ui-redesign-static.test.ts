import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// UI redesign: the rules of the new interface that must hold in the styles and in the components.
// Static checks only: the real look is checked with scripts\ui-shot (docs\ui-after).

const ROOT = path.resolve('src/app/renderer');
const read = (name: string) => readFileSync(path.join(ROOT, name), 'utf8');
const cssFiles = ['app.css', 'screens.css'].filter((f) => existsSync(path.join(ROOT, f)));
const css = cssFiles.map(read).join('\n');
const tokens = read('tokens.css');
const tsxFiles = (dir: string): string[] =>
  readdirSync(path.join(ROOT, dir)).filter((f) => f.endsWith('.tsx')).map((f) => path.join(dir, f));
const components = [...tsxFiles('components'), 'App.tsx'];

/** The text of every rule whose selector list contains exactly this selector. */
const rules = (selector: string, text = css): string => {
  const out: string[] = [];
  for (const chunk of text.split('}')) {
    const open = chunk.lastIndexOf('{');
    if (open < 0) continue;
    const head = chunk.slice(0, open).split('*/').pop()!.trim();
    if (head.split(',').map((s) => s.trim()).includes(selector)) out.push(chunk.slice(open + 1));
  }
  return out.join(' ');
};
const token = (name: string): string | undefined => new RegExp(`${name}\\s*:\\s*([^;]+);`).exec(tokens)?.[1]?.trim();

// WCAG contrast of two #rrggbb colours
const lum = (hex: string): number => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string): number => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};

describe('tokens: one system', () => {
  it('has the scales: font sizes, spacing, radii, shadows, durations', () => {
    for (const n of ['--fs-xs', '--fs-sm', '--fs-base', '--fs-md', '--fs-lg', '--space-1', '--space-2', '--space-3', '--space-4', '--radius-sm', '--radius-md', '--radius-lg', '--radius-pill', '--shadow-1', '--shadow-2', '--dur-fast', '--dur-base', '--dur-slow', '--col-width']) {
      expect(token(n), n).toBeDefined();
    }
  });
  it('animations last 120 to 200 ms', () => {
    for (const n of ['--dur-fast', '--dur-base', '--dur-slow']) {
      const ms = Number(/(\d+)ms/.exec(token(n) ?? '')?.[1]);
      expect(ms, n).toBeGreaterThanOrEqual(120);
      expect(ms, n).toBeLessThanOrEqual(200);
    }
  });
  it('every transition in the styles uses those durations (or a value in 120-200 ms)', () => {
    for (const m of css.matchAll(/transition[^;{}]*;/g)) {
      const ok = /var\(--dur-(fast|base|slow)\)/.test(m[0]) || [...m[0].matchAll(/(\d+)ms/g)].every((d) => Number(d[1]) >= 120 && Number(d[1]) <= 200);
      expect(ok, m[0]).toBe(true);
    }
  });
  it('the thread column is about 820 px wide', () => {
    expect(token('--col-width')).toBe('820px');
    expect(rules('.thread__col')).toMatch(/max-width:\s*var\(--col-width\)/);
    expect(rules('.thread__col')).toMatch(/margin:\s*0 auto|margin-inline:\s*auto/);
  });
  it('text colours reach WCAG AA (4.5:1) on the colours they stand on', () => {
    const bg = token('--color-bg')!;
    const surface = token('--color-surface')!;
    const surface2 = token('--color-surface-2')!;
    for (const fg of ['--color-text', '--color-text-dim', '--color-text-muted', '--color-accent', '--color-ok', '--color-warn', '--color-danger']) {
      const c = token(fg)!;
      for (const on of [bg, surface, surface2]) expect(contrast(c, on), `${fg} on ${on}`).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrast(token('--color-user-text')!, token('--color-user-bubble')!)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(token('--color-accent-ink')!, token('--color-accent')!)).toBeGreaterThanOrEqual(4.5);
  });
  it('the dark theme is the main one: the dark scheme is declared', () => {
    expect(css + tokens).toMatch(/color-scheme:\s*dark/);
  });
});

describe('motion and focus', () => {
  it('a visible focus ring for keyboard users, never removed without a replacement', () => {
    expect(css).toMatch(/:focus-visible/);
    for (const m of css.matchAll(/([^{}]*)\{[^{}]*outline:\s*none[^{}]*\}/g)) {
      expect(m[0], m[1]).toMatch(/box-shadow|border-color|outline-color|background/);
    }
  });
  it('people who asked for less motion get none (the system setting and our own switch)', () => {
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)/);
    expect(css).toMatch(/data-motion=['"]?reduced/);
  });
});

describe('chat: messages', () => {
  it('my bubble is on the right, as wide as its text, at most 70% of the column, no min-width', () => {
    const body = rules('.msg--user .msg__body');
    expect(body).toMatch(/width:\s*fit-content/);
    expect(body).toMatch(/max-width:\s*70%/);
    expect(body).not.toMatch(/min-width/);
    expect(rules('.msg--user')).toMatch(/justify-content:\s*flex-end|align-items:\s*flex-end/);
  });
  it('an answer of Magnus is plain text over the whole column: no card, no border, no shadow', () => {
    const r = rules('.msg--assistant') + rules('.msg--assistant .msg__body');
    expect(r).not.toMatch(/box-shadow|border:\s*1px|background:\s*(?!transparent|none)/);
  });
  it('the service line (model, time, copy, remember) is hidden until hover or focus, and always visible when there is no hover (touch)', () => {
    expect(rules('.msg__actions')).toMatch(/opacity:\s*0/);
    expect(css).toMatch(/\.msg:hover \.msg__actions/);
    expect(css).toMatch(/\.msg:focus-within \.msg__actions/);
    expect(css).toMatch(/@media \(hover: none\)/);
  });
  it('the code block has a header with the language and "Копировать", and wraps long lines', () => {
    expect(rules('.code__pre')).toMatch(/white-space:\s*pre-wrap/);
    expect(rules('.code__pre')).toMatch(/overflow-wrap:\s*(anywhere|break-word)/);
    const md = read('components/Markdown.tsx');
    expect(md).toMatch(/Копировать/);
    expect(md).toMatch(/highlightCode/);
  });
  it('the markdown is still sanitised and builds no raw HTML (no dangerouslySetInnerHTML anywhere)', () => {
    const md = read('components/Markdown.tsx');
    expect(md).toMatch(/rehypeSanitize/);
    expect(md).toMatch(/skipHtml/);
    for (const f of components) expect(read(f), f).not.toMatch(/dangerouslySetInnerHTML|innerHTML/);
  });
  it('the steps of an answer are one foldable line under it, not a card', () => {
    expect(read('components/MessageCard.tsx')).toMatch(/StepsSummary/);
    const s = read('components/StepsFeed.tsx');
    expect(s).toMatch(/aria-expanded/);
    expect(s).toMatch(/aria-controls/);
  });
  it('while a task runs the chat shows the feed of steps with the status line and the Stop button (no second "thinking" line)', () => {
    const app = read('App.tsx');
    expect(app).toMatch(/<StepsFeed/);
    expect(app).not.toMatch(/Магнус думает/);
    expect(read('components/StepsFeed.tsx')).toMatch(/role="status"/);
  });
  it('the thread scrolls down by itself unless the owner scrolled up, and then there is a "down" button', () => {
    const app = read('App.tsx');
    expect(app).toMatch(/isNearBottom/);
    expect(app).toMatch(/data-testid="scroll-down"/);
  });
});

describe('chat: empty and input', () => {
  it('the empty chat has a greeting and four quick actions; the dock has none once messages exist', () => {
    const e = read('components/EmptyChat.tsx');
    expect((e.match(/title:\s*'/g) ?? []).length).toBe(4);
    expect(read('App.tsx')).not.toMatch(/<QuickActions/);
  });
  it('the quick actions only fill the input: they never call the bridge and never ask for a search or a download', () => {
    const e = read('components/EmptyChat.tsx');
    expect(e).not.toMatch(/bridge|sendMessage|send\(/);
    expect(e).not.toMatch(/интернет|поиск|скачай|http/i);
  });
  it('the input is one card with the field, the chips and the send button inside; Enter sends, Shift+Enter is a new line', () => {
    const c = read('components/Composer.tsx');
    expect(c).toMatch(/composer__card|className="composer"/);
    expect(c).toMatch(/e\.key === 'Enter' && !e\.shiftKey/);
    expect(c).toMatch(/clampComposerHeight/);
    expect(rules('.composer__input')).toMatch(/resize:\s*none/);
    expect(rules('.composer__input')).not.toMatch(/border:\s*1px/);
  });
  it('the switches are compact chips with a tooltip; "Запись" off is visible but quiet', () => {
    const p = read('components/PermissionsBar.tsx');
    expect(p).toMatch(/role="switch"/);
    expect(p).toMatch(/title=/);
    expect(css).toMatch(/\.chip--off/);
  });
});

describe('top bar', () => {
  it('is one row; only the model chip and the dialog title are cut with an ellipsis, never over a button; the pills fold instead', () => {
    expect(rules('.pill__label')).not.toMatch(/text-overflow/);
    for (const sel of ['.topbar__model', '.topbar__title']) {
      const r = rules(sel);
      expect(r, sel).toMatch(/text-overflow:\s*ellipsis/);
      expect(r, sel).toMatch(/overflow:\s*hidden/);
      expect(r, sel).toMatch(/white-space:\s*nowrap/);
    }
    expect(rules('.topbar')).toMatch(/flex-wrap:\s*nowrap|display:\s*flex/);
  });
  it('the red stop-all never shrinks and is never hidden', () => {
    const r = rules('.topbar__kill');
    expect(r).toMatch(/flex-shrink:\s*0/);
    expect(css).not.toMatch(/\.topbar__kill(?![\w-])[^{]*\{[^}]*display:\s*none/);
  });
  it('the voice pill takes its words from voicePill (short label, reason in the tooltip)', () => {
    const v = read('components/VoiceIndicator.tsx');
    expect(v).toMatch(/voicePill\(/);
    expect(v).toMatch(/title=\{/);
    expect(v).not.toMatch(/Запасной: голос Windows \(причина/);
  });
  it('the right panel is closed by default and opens with a button', () => {
    const app = read('App.tsx');
    expect(app).toMatch(/useState\(false\)/);
    expect(read('components/TopBar.tsx')).toMatch(/data-testid="panel-toggle"/);
  });
});

describe('side menu', () => {
  it('has no greyed-out "позже" buttons among the sections', () => {
    const s = read('components/Sidebar.tsx');
    expect(s).not.toMatch(/later:\s*true/);
    expect(s).not.toMatch(/disabled=\{it\.later/);
  });
  it('folds to icons (by hand or in a narrow window) and keeps the names for screen readers', () => {
    expect(read('components/Sidebar.tsx')).toMatch(/sidebar--collapsed/);
    expect(css).toMatch(/\.sidebar--collapsed \.sidebar__label/);
  });
});

describe('only local things', () => {
  it('no remote url, no @import of a remote file, no font or image from outside', () => {
    expect(css + tokens).not.toMatch(/https?:\/\//);
    expect(css).not.toMatch(/@import\s+(url\()?['"]?(https?:)?\/\//);
  });
  it('icons are inline SVG: no icon file is loaded by the components (only the logo from assets)', () => {
    for (const f of components) {
      const t = read(f);
      expect(t, f).not.toMatch(/\.svg['"]|\.ico['"]|\.woff2?['"]/);
      for (const m of t.matchAll(/<img[^>]*>/g)) expect(m[0], f).toMatch(/logoUrl|\{/);
    }
  });
  it('no inline style attribute in the components (the page CSP forbids them)', () => {
    for (const f of components) expect(read(f), f).not.toMatch(/\sstyle=\{/);
  });
});
