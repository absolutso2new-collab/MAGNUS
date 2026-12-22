import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { WINDOW_BACKGROUND } from '../src/app/main/web-preferences.js';

const dir = path.resolve('src/app/renderer');
const read = (f: string) => readFileSync(path.join(dir, f), 'utf8');
const ui = read('ui.css');
const design = read('design.css');

const keyframes = (css: string): Array<{ name: string; props: string[] }> =>
  [...css.matchAll(/@keyframes\s+([\w-]+)\s*\{((?:[^{}]|\{[^{}]*\})*)\}/g)].map((m) => ({
    name: m[1]!,
    props: [...new Set([...m[2]!.matchAll(/([a-z-]+)\s*:/g)].map((p) => p[1]!))],
  }));

describe('window colour', () => {
  it('the window background of the main process is the canvas token of the theme', () => {
    const canvas = /--ds-canvas:\s*(#[0-9a-fA-F]{6})/.exec(design)?.[1];
    expect(canvas?.toLowerCase()).toBe(WINDOW_BACKGROUND.toLowerCase());
  });
});

describe('motion: tokens, no layout jump, reduced motion', () => {
  it('every keyframe of the library animates only opacity and transform', () => {
    const frames = keyframes(ui);
    expect(frames.length).toBeGreaterThan(5);
    for (const f of frames) expect(f.props.filter((p) => !['opacity', 'transform'].includes(p)), f.name).toEqual([]);
  });

  it('the durations of every animation and transition of the library come from the tokens (the spinner and the skeleton loop are loaders)', () => {
    const rules = [...ui.matchAll(/([^{}@]+)\{([^{}]*)\}/g)];
    let checked = 0;
    for (const [, selector, body] of rules) {
      if (/spinner|skeleton/.test(selector!)) continue;
      for (const decl of body!.split(';')) {
        if (!/^\s*(animation|transition)\s*:/.test(decl)) continue;
        checked++;
        expect(decl.replace(/var\(--ds-motion-[a-z]+\)/g, '').replace(/\b0s\b/g, ''),`${selector!.trim()}: ${decl.trim()}`).not.toMatch(/\d+m?s\b/);
      }
    }
    expect(checked).toBeGreaterThan(10);
  });

  it('the overlays do not move their neighbours: fixed or absolute, never animated in size', () => {
    expect(ui).toMatch(/\.ds-scrim\s*\{[^}]*position:\s*fixed/);
    expect(read('app.css')).toMatch(/\.status\s*\{[^}]*position:\s*absolute/);
    for (const f of keyframes(ui)) expect(f.props).not.toContain('width');
    for (const f of keyframes(ui)) expect(f.props).not.toContain('height');
  });

  it('prefers-reduced-motion and the owner\'s switch both turn the overlays into an opacity-only fade', () => {
    for (const sel of ['.ds-dialog', '.ds-drawer', '.status']) {
      expect(ui, sel).toMatch(new RegExp(`@media \\(prefers-reduced-motion: reduce\\)[\\s\\S]*${sel.replace('.', '\\.')}`));
      expect(ui, sel).toContain(`html[data-motion='reduced'] ${sel}`);
    }
    expect(ui).toMatch(/\.ds-skeleton__line,\s*\n\s*\.ds-spinner \{ animation: none; \}/);
  });

  it('the exit is faster than the enter', () => {
    const enter = Number(/--ds-motion-slow:\s*(\d+)ms/.exec(design)?.[1]);
    const exit = Number(/--ds-motion-base:\s*(\d+)ms/.exec(design)?.[1]);
    expect(exit).toBeLessThan(enter);
    expect(readFileSync(path.resolve('src/app/renderer/components/ui/index.tsx'), 'utf8')).toMatch(/const EXIT_MS = 150;/);
  });
});

describe('the rebuilt screens use the library, not the old cards', () => {
  const SCREENS = ['VoiceCard', 'VoiceProviderBlock', 'ModelsScreen', 'ProviderCards', 'ModelPickCards', 'ConnectionsBox', 'McpScreen', 'MemoryScreen', 'LogsBox', 'LogsScreen', 'LimitsPanel'];
  for (const name of SCREENS) {
    it(`${name} has no old card markup, no old buttons and no raw placeholder labels`, () => {
      const text = readFileSync(path.join(dir, 'components', `${name}.tsx`), 'utf8');
      expect(text).not.toMatch(/settings__card|className="btn|className=\{[^}]*'btn |perms__note|settings__item/);
      expect(text).toMatch(/from '\.\/ui\/index\.js'/);
    });
  }
});
