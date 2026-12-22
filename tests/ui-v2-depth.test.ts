import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// UI v2 depth (the glass cards and gradients are gone in the redesign; what stays): one focus ring, less motion on request,
// classes only (CSP: style-src 'self'), nothing loaded from outside, the approval and access windows are untouched.

const ROOT = path.resolve('src/app/renderer');
const read = (f: string): string => readFileSync(path.join(ROOT, f), 'utf8');
const css = read('app.css') + read('screens.css');
const tokens = read('tokens.css');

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

describe('focus', () => {
  it('every control shares one visible ring for the keyboard (an outline from the focus colour)', () => {
    expect(rules(css, ':focus-visible')).toMatch(/outline:\s*2px solid var\(--color-focus\)/);
  });
  it('the ring is never removed without a replacement', () => {
    for (const m of css.matchAll(/([^{}]+)\{([^}]*outline:\s*none[^}]*)\}/g)) {
      expect(m[2], m[1]!.trim()).toMatch(/box-shadow/);
    }
  });
  it('the input card and the fields show the focus another way when the field itself has no ring', () => {
    expect(rules(css, '.composer:focus-within')).toMatch(/box-shadow|border-color/);
    expect(rules(css, '.settings input:focus-visible')).toMatch(/box-shadow/);
  });
  it('animations stop for people who asked the system for less motion', () => {
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{[^}]*transition:\s*none/);
  });
});

describe('depth: boundaries', () => {
  it('only classes and tokens: nothing loaded from outside, no inline style in the components', () => {
    expect(css + tokens).not.toMatch(/url\(\s*['"]?(https?:|\/\/)/);
    expect(css + tokens).not.toMatch(/@import\s+(url\()?['"]?https?:/);
    expect(read('components/Sidebar.tsx')).not.toMatch(/\bstyle=/);
  });
  it('the approval and access windows do not use the new tokens and do not load app.css', () => {
    for (const f of ['approval.css', 'access.css']) {
      const t = read(f);
      expect(t, f).not.toMatch(/--glass-|--shadow-raised|--shadow-[12]|--focus-ring|--dur-|--color-user|--color-focus|--col-width/);
      expect(t, f).not.toMatch(/app\.css|screens\.css/);
    }
  });
});
