import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve('src/app/renderer');
const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)]));
const sources = files(ROOT).filter((f) => /\.(tsx?|html|css)$/.test(f));

describe('renderer source: nothing that could run model text as code or markup', () => {
  it('has source files to check', () => expect(sources.length).toBeGreaterThan(3));

  for (const [name, re] of [
    ['dangerouslySetInnerHTML', /dangerouslySetInnerHTML/],
    ['innerHTML / outerHTML / insertAdjacentHTML', /\b(innerHTML|outerHTML|insertAdjacentHTML)\b/],
    ['document.write', /document\.write/],
    ['eval / new Function', /\beval\s*\(|new\s+Function\s*\(/],
    ['inline style attribute (blocked by the CSP)', /style=\{\{|style="/],
    ['inline script or handler in html', /<script(?![^>]*\bsrc=)|\son\w+="/],
    ['remote url', /https?:\/\/(?!localhost)/],
    ['ipcRenderer used directly', /ipcRenderer/],
  ] as const) {
    it(`no ${name}`, () => {
      const offenders = sources.filter((f) => {
        const text = readFileSync(f, 'utf8');
        // the markdown link handler legitimately mentions https only inside a protocol check, not as a URL
        return re.test(text);
      });
      expect(offenders.map((f) => path.relative(ROOT, f))).toEqual([]);
    });
  }
});

describe('the red "stopped" banner keeps its button away from the text', () => {
  const css = readFileSync(path.join(ROOT, 'app.css'), 'utf8');
  /** The text of every rule whose selector is exactly this one (no regular expressions: selectors hold dots and arrows). */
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

  it('the danger banner is a flex row with a gap, the text may shrink and wrap, the button does not shrink', () => {
    const banner = rules('.banner--danger');
    expect(banner).toMatch(/display:\s*flex/);
    expect(banner).toMatch(/align-items:\s*center/);
    expect(banner).toMatch(/gap:\s*var\(--space-\d\)/);
    expect(rules('.banner--danger > span')).toMatch(/flex:\s*1\s+1\s+0|min-width:\s*0/);
    expect(rules('.banner--danger > .btn')).toMatch(/flex-shrink:\s*0/);
  });
});
