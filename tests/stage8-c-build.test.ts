import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (p: string) => readFileSync(p, 'utf8');

describe('the warning at the button "Перезапустить Магнус от администратора"', () => {
  it('shows until the build says it has the fuses on, and sits right above the button', () => {
    const src = read('src/app/renderer/components/AutomatScreen.tsx');
    const warn = src.indexOf('buildHardened !== true');
    const button = src.indexOf('automat.restartAsAdmin()');
    expect(warn).toBeGreaterThan(-1);
    expect(button).toBeGreaterThan(warn);
    expect(src).toContain('automat-fuses-warning');
  });
  it('the mark is read from the package.json of the packaged app only; a development run has no mark', () => {
    const idx = read('src/app/main/index.ts');
    expect(idx).toMatch(/roots\.packaged && .*magnusFuses === true/s);
    expect(read('src/app/main/computer/stack.ts')).toContain('buildHardened: o.buildHardened?.() === true');
  });
});
