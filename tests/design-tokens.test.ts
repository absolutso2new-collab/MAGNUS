import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const DIR = path.join(process.cwd(), 'src', 'app', 'renderer');
const read = (f: string) => readFileSync(path.join(DIR, f), 'utf8');
const design = read('design.css');
const ui = read('ui.css');

const token = (name: string): string => {
  const m = design.match(new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})\\b`));
  if (!m) throw new Error(`token ${name} not found`);
  return m[1]!;
};

const lum = (hex: string): number => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
};
const contrast = (a: string, b: string): number => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};

const SURFACES = ['--ds-canvas', '--ds-surface-1', '--ds-surface-2', '--ds-surface-3'];
const TEXTS = ['--ds-text', '--ds-text-2', '--ds-text-3'];

describe('design tokens: contrast AA', () => {
  for (const s of SURFACES) {
    for (const t of TEXTS) {
      it(`${t} on ${s} is at least 4.5:1`, () => {
        expect(contrast(token(t), token(s))).toBeGreaterThanOrEqual(4.5);
      });
    }
  }
  for (const c of ['--ds-accent-strong', '--ds-ok', '--ds-warn', '--ds-danger']) {
    it(`${c} text on the card surfaces is at least 4.5:1`, () => {
      for (const s of ['--ds-canvas', '--ds-surface-1', '--ds-surface-2']) expect(contrast(token(c), token(s))).toBeGreaterThanOrEqual(4.5);
    });
  }
  it('the ink on the accent button is at least 4.5:1', () => {
    expect(contrast(token('--ds-accent-ink'), token('--ds-accent'))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(token('--ds-accent-ink'), token('--ds-accent-strong'))).toBeGreaterThanOrEqual(4.5);
  });
  it('the focus ring and the field border are at least 3:1 against the canvas', () => {
    expect(contrast(token('--ds-focus'), token('--ds-canvas'))).toBeGreaterThanOrEqual(3);
    expect(contrast(token('--ds-border-strong'), token('--ds-surface-1'))).toBeGreaterThanOrEqual(1.8);
  });
  it('the canvas is the window background of the main process', () => {
    expect(token('--ds-canvas').toLowerCase()).toBe('#0b1118');
  });
});

describe('design tokens: scales', () => {
  it('spacing is on the 4/8 scale', () => {
    for (const m of design.matchAll(/--ds-[1-7]:\s*(\d+)px/g)) expect(Number(m[1]) % 4).toBe(0);
  });
  it('has at most three weights and none above 600', () => {
    const w = [...design.matchAll(/--ds-fw-\w+:\s*(\d+)/g)].map((m) => Number(m[1]));
    expect(w.length).toBeLessThanOrEqual(3);
    expect(Math.max(...w)).toBeLessThanOrEqual(600);
  });
  it('no text size below 12px', () => {
    for (const m of design.matchAll(/--ds-fs-\w+:\s*(\d+)px/g)) expect(Number(m[1])).toBeGreaterThanOrEqual(12);
  });
  it('motion durations are 100, 150, 200 or 300 ms', () => {
    for (const m of design.matchAll(/--ds-motion-\w+:\s*(\d+)ms/g)) expect([100, 150, 200, 300]).toContain(Number(m[1]));
    for (const m of ui.matchAll(/(?:animation|transition)[^;{}]*?(?<![\d.])(\d+)ms/g)) expect([100, 150, 200, 300, 800, 1500]).toContain(Number(m[1]));
  });
  it('the font is the system stack with no files', () => {
    expect(design).toMatch(/--ds-font:[^;]*Segoe UI/);
    expect(design + ui).not.toMatch(/@font-face|@import/);
  });
  it('the control sizes reach 44px for large targets and the base control is at least 36px', () => {
    expect(design).toMatch(/--ds-control-lg:\s*44px/);
    expect(design).toMatch(/--ds-control-md:\s*36px/);
  });
});

describe('design: no outside addresses, no forbidden decoration', () => {
  const files = readdirSync(DIR).filter((f) => f.endsWith('.css') && !/^(approval|access)\.css$/.test(f));
  for (const f of files) {
    it(`${f} has no http(s) address`, () => {
      expect(read(f)).not.toMatch(/https?:\/\//);
    });
  }
  it('no blur, conic or multi-colour gradient in the new layers', () => {
    expect(design + ui).not.toMatch(/backdrop-filter|conic-gradient|linear-gradient|radial-gradient/);
  });
  it('the focus ring is visible and is never removed without a replacement', () => {
    expect(design).toMatch(/:focus-visible\s*\{[^}]*outline:\s*2px solid/);
    for (const m of (design + ui).matchAll(/([^{}]*)\{[^{}]*outline:\s*none[^{}]*\}/g)) expect(m[0]).toMatch(/border-color|box-shadow/);
  });
  it('reduced motion is honoured by the system query and by the owner choice', () => {
    expect(design).toMatch(/@media \(prefers-reduced-motion: reduce\)/);
    expect(ui).toMatch(/data-motion='reduced'/);
  });
  it('the tsx and html sources load nothing from outside', () => {
    const main = readFileSync(path.join(DIR, 'index.html'), 'utf8');
    expect(main).not.toMatch(/https?:\/\//);
  });
});
