// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TopBar } from '../../src/app/renderer/components/TopBar.js';
import type { AccessState } from '../../src/app/shared/access.js';
import type { AppState } from '../../src/app/shared/chat.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const idle: AppState = { phase: 'idle', private: false };
const accessState = (over: Partial<AccessState> = {}): AccessState => ({ level: 3, folders: [], pending: null, until: Date.now() + 3_500_000, now: Date.now(), maxFolders: 20, durationMinutes: 60, unlimited: false, systemWrite: false, ...over });
const access = (state: AccessState | null, left: string | null = '58:12') => ({ state, left, open: vi.fn(), stop: vi.fn(), saveSettings: vi.fn() });

/** A bar that is too wide until it has folded `needed` steps (a stand-in for the layout, which jsdom does not have). */
function fakeLayout(needed: number) {
  const stageOf = (el: HTMLElement) => Number(el.getAttribute('data-compact') ?? '0');
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('topbar') ? 1000 : 0;
  });
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('topbar') ? (stageOf(this) >= needed ? 1000 : 1080) : 0;
  });
}

const bar = () => document.querySelector('.topbar') as HTMLElement;

describe('the top bar folds step by step until it fits', () => {
  it('does not fold when everything fits', () => {
    fakeLayout(0);
    render(<TopBar state={idle} access={access(accessState()) as never} onKillAll={() => undefined} />);
    expect(bar().getAttribute('data-compact')).toBe('0');
    expect(bar().className).not.toMatch(/fold-/);
  });

  it.each([1, 3, 6])('folds exactly as far as needed (%i steps) and no further', (needed) => {
    fakeLayout(needed);
    render(<TopBar state={idle} access={access(accessState()) as never} onKillAll={() => undefined} />);
    expect(bar().getAttribute('data-compact')).toBe(String(needed));
    for (let i = 1; i <= needed; i++) expect(bar().classList.contains(`fold-${i}`)).toBe(true);
    expect(bar().classList.contains(`fold-${needed + 1}`)).toBe(false);
  });

  it('stops at the last step even when nothing helps (no endless loop)', () => {
    fakeLayout(99);
    render(<TopBar state={idle} access={access(accessState()) as never} onKillAll={() => undefined} />);
    expect(Number(bar().getAttribute('data-compact'))).toBeLessThanOrEqual(6);
  });

  it('"Остановить всё" keeps its words at every step', () => {
    fakeLayout(6);
    render(<TopBar state={idle} access={access(accessState()) as never} onKillAll={() => undefined} />);
    expect(screen.getByTestId('kill-all').textContent).toContain('Остановить всё');
  });
});

describe('the access part of the bar', () => {
  it('level 3 is marked as dangerous, shows the time left and a clearly named off button', () => {
    render(<TopBar state={idle} access={access(accessState()) as never} onKillAll={() => undefined} />);
    expect(screen.getByTestId('access-badge').className).toContain('pill--danger');
    expect(screen.getByTestId('access-left').textContent).toBe('58:12');
    const off = screen.getByTestId('access-stop');
    expect(off.textContent).toBe('Выключить доступ уровня 3');
    expect(off.getAttribute('title')).toMatch(/Это не «Остановить всё»/);
  });

  it('without a time limit it says so instead of a clock', () => {
    render(<TopBar state={idle} access={access(accessState({ unlimited: true, until: null }), null) as never} onKillAll={() => undefined} />);
    expect(screen.getByTestId('access-left').textContent).toBe('без лимита');
  });

  it('level 1 has no off button and no timer', () => {
    render(<TopBar state={idle} access={access(accessState({ level: 1, until: null }), null) as never} onKillAll={() => undefined} />);
    expect(screen.queryByTestId('access-stop')).toBeNull();
    expect(screen.queryByTestId('access-left')).toBeNull();
  });
});

describe('the status chip does not repeat the feed', () => {
  it('while a task runs the chip is gone, except the mark "Приватно" of a private run', () => {
    const { rerender } = render(<TopBar state={{ phase: 'thinking', private: false }} access={access(null) as never} onKillAll={() => undefined} />);
    expect(screen.queryByTestId('state-chip')).toBeNull();
    rerender(<TopBar state={{ phase: 'thinking', private: true }} access={access(null) as never} onKillAll={() => undefined} />);
    expect(screen.getByTestId('state-chip').textContent).toContain('Приватно');
    expect(screen.getByTestId('state-chip').textContent).not.toMatch(/Думает/);
  });
});
