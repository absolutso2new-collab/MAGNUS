import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// UI v2, stage 2: what cannot be seen in jsdom is held by the source: the title bar drag area must not swallow
// clicks, the stop button must never be pushed out of the window, the narrow window collapses the menu only.

const ROOT = path.resolve('src/app/renderer');
const css = readFileSync(path.join(ROOT, 'app.css'), 'utf8') + readFileSync(path.join(ROOT, 'screens.css'), 'utf8');
const topBar = readFileSync(path.join(ROOT, 'components', 'TopBar.tsx'), 'utf8');
const sidebar = readFileSync(path.join(ROOT, 'components', 'Sidebar.tsx'), 'utf8');

const rules = (selector: string): string => {
  const out: string[] = [];
  for (const chunk of css.split('}')) {
    const open = chunk.lastIndexOf('{');
    if (open < 0) continue;
    const head = chunk.slice(0, open).split('*/').pop()!.trim();
    if (head === selector) out.push(chunk.slice(open + 1));
  }
  return out.join(' ');
};

describe('the title bar', () => {
  it('is the drag area, leaves the part under the system buttons free and has the height of the overlay', () => {
    expect(topBar).toMatch(/className="[^"]*\btopbar\b[^"]*\bapp-drag\b|className="[^"]*\bapp-drag\b[^"]*\btopbar\b|className=\{`topbar app-drag/);
    const r = rules('.topbar');
    expect(r).toMatch(/padding-right:\s*calc\(var\(--titlebar-reserve\)/);
    expect(r).toMatch(/height:\s*var\(--titlebar-height\)/);
  });
  it('every control in the bar sits in a no-drag group, so a click is a click and not a window drag', () => {
    expect(topBar).toMatch(/app-nodrag/);
    // no button or switch outside a component that is itself no-drag
    expect(rules('.topbar__controls')).toMatch(/-webkit-app-region:\s*no-drag/);
    expect(rules('.topbar__brand')).not.toMatch(/no-drag/);
  });
  it('the stop-all button never shrinks and is never hidden by overflow', () => {
    expect(rules('.topbar__kill')).toMatch(/flex-shrink:\s*0/);
    expect(rules('.topbar')).not.toMatch(/overflow:\s*hidden/);
  });
  it('a narrow window folds the other controls step by step (words become icons), it does not cut their words and does not push the stop button out', () => {
    expect(rules('.topbar__controls')).toMatch(/flex:\s*none/);
    expect(rules('.pill')).toMatch(/flex:\s*none/);
    expect(rules('.pill__label')).not.toMatch(/text-overflow/);
    expect(css).toMatch(/\.topbar\.fold-2 \.pill--action \.pill__label/);
    expect(css).toMatch(/\.topbar\.fold-6 \.topbar__model/);
  });
});

describe('the left menu', () => {
  it('collapses to icons in a narrow window and keeps the names for screen readers', () => {
    expect(css).toMatch(/@media \(max-width: 900px\)/);
    expect(sidebar).toMatch(/aria-label=\{?['"]?Разделы/);
    expect(sidebar).toMatch(/sidebar__label/);
  });
  it('has no text or image from the network', () => {
    expect(sidebar).not.toMatch(/https?:\/\//);
    expect(topBar).not.toMatch(/https?:\/\//);
  });
});

describe('the status chip', () => {
  it('is made from the state that main sends (state.phase) and from nothing else', () => {
    expect(topBar).toMatch(/PHASE_LABEL\[state\.phase\]/);
    expect(topBar).not.toMatch(/awaiting_approval|pending|approvals\./); // it does not draw its own "waiting" state
  });
});
