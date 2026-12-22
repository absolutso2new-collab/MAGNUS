import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// The right panel is a drawer that the owner opens (UI redesign): it lies OVER the chat and never takes room from the message column,
// so there is no width at which the column gets too narrow because of it.

const ROOT = path.resolve('src/app/renderer');
const css = readFileSync(path.join(ROOT, 'app.css'), 'utf8');
const rules = (selector: string): string => {
  const out: string[] = [];
  for (const chunk of css.split('}')) {
    const open = chunk.lastIndexOf('{');
    if (open < 0) continue;
    const head = chunk.slice(0, open).split('*/').pop()!.trim();
    if (head.split(',').map((s) => s.trim()).includes(selector)) out.push(chunk.slice(open + 1));
  }
  return out.join(' ');
};

describe('the status panel is a drawer', () => {
  it('lies over the chat at the right edge, scrolls inside and has a fixed width that is never wider than the window', () => {
    const r = rules('.status');
    expect(r).toMatch(/position:\s*absolute/);
    expect(r).toMatch(/right:\s*0/);
    expect(r).toMatch(/width:\s*var\(--panel-width\)/);
    expect(r).toMatch(/max-width:\s*100%/);
    expect(r).toMatch(/overflow-y:\s*auto/);
  });
  it('the chat column does not depend on it: no grid or flex share is given to the panel', () => {
    expect(rules('.app__split')).not.toMatch(/grid-template-columns/);
    expect(rules('.chat')).toMatch(/flex:\s*1/);
    expect(rules('.chat')).toMatch(/min-width:\s*0/);
  });
  it('is closed until the owner opens it', () => {
    const app = readFileSync(path.join(ROOT, 'App.tsx'), 'utf8');
    expect(app).toMatch(/const \[panelOpen, setPanelOpen\] = useState\(false\)/);
    expect(app).toMatch(/usePresence\(panelOpen\)/);
    expect(app).toMatch(/\{panelPresence\.mounted \? <StatusPanel closing=\{panelPresence\.closing\}/);
  });
});
