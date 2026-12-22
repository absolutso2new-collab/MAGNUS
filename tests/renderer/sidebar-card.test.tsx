// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/app/renderer/App.js';
import { Sidebar, type SidebarInfo } from '../../src/app/renderer/components/Sidebar.js';
import type { MagnusBridge } from '../../src/app/shared/chat.js';

// Round 3: the menu in two groups and the small card with real data only.

afterEach(cleanup);

const names = (el: HTMLElement) => Array.from(el.querySelectorAll('.sidebar__item .sidebar__label')).map((e) => e.textContent);
const EMPTY: SidebarInfo = { notes: null };

describe('the two groups', () => {
  it('the working sections on top, the service ones below in their own group; no grey "позже" items', () => {
    render(<Sidebar current="chat" onSelect={vi.fn()} info={EMPTY} />);
    const nav = screen.getByRole('navigation', { name: 'Разделы' });
    const main = nav.querySelector('.sidebar__group--main') as HTMLElement;
    const bottom = nav.querySelector('.sidebar__group--bottom') as HTMLElement;
    expect(names(main)).toEqual(['Чат', 'Браузер', 'Автомат', 'Память', 'Логи']);
    expect(names(bottom)).toEqual(['Модели и ключи', 'Инструменты', 'Настройки', 'Вопросы']);
    expect(within(bottom).getByTestId('sidebar-card')).toBeTruthy(); // the small foot sits last in the bottom group
    expect(bottom.lastElementChild).toBe(within(bottom).getByTestId('sidebar-card'));
    expect(nav.textContent).not.toContain('позже');
    expect(Array.from(nav.children).map((c) => c.className.split(' ')[0])).toEqual(['sidebar__group', 'sidebar__group']);
  });

  it('every section is one enabled button (and the fold button), the current one is marked', () => {
    render(<Sidebar current="memory" onSelect={vi.fn()} info={EMPTY} />);
    const items = screen.getAllByRole('button').filter((b) => b.classList.contains('sidebar__item'));
    expect(items).toHaveLength(9);
    for (const b of items) expect((b as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByRole('button', { name: /^Память/ }).getAttribute('aria-current')).toBe('page');
  });

  it('folds to icons by the button at the bottom; the names stay in the page for screen readers', () => {
    render(<Sidebar current="chat" onSelect={vi.fn()} info={EMPTY} />);
    const nav = screen.getByRole('navigation', { name: 'Разделы' });
    expect(nav.classList.contains('sidebar--collapsed')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Свернуть меню' }));
    expect(nav.classList.contains('sidebar--collapsed')).toBe(true);
    expect(screen.getByRole('button', { name: /^Чат/ })).toBeTruthy(); // the name is still the accessible name
    fireEvent.click(screen.getByRole('button', { name: 'Развернуть меню' }));
    expect(nav.classList.contains('sidebar--collapsed')).toBe(false);
  });

  it('a click on a section calls onSelect with its id', () => {
    const onSelect = vi.fn();
    render(<Sidebar current="chat" onSelect={onSelect} info={EMPTY} />);
    fireEvent.click(screen.getByRole('button', { name: /^Логи/ }));
    expect(onSelect).toHaveBeenCalledWith('logs');
  });
});

describe('the menu shows what is real and nothing else', () => {
  it('no number of notes without data: no badge, nothing made up', () => {
    render(<Sidebar current="chat" onSelect={vi.fn()} info={EMPTY} />);
    expect(screen.queryByTestId('sidebar-card-notes')).toBeNull();
  });

  it('the number of notes is a badge on "Память"; zero notes shows no badge', () => {
    render(<Sidebar current="chat" onSelect={vi.fn()} info={{ notes: 7 }} />);
    expect(within(screen.getByRole('button', { name: /^Память/ })).getByTestId('sidebar-card-notes').textContent).toBe('7');
    cleanup();
    render(<Sidebar current="chat" onSelect={vi.fn()} info={{ notes: 0 }} />);
    expect(screen.queryByTestId('sidebar-card-notes')).toBeNull();
  });

  it('the version is the one the build put in from package.json (a semantic version, shown as it is)', () => {
    render(<Sidebar current="chat" onSelect={vi.fn()} info={EMPTY} />);
    expect(__APP_VERSION__).toMatch(/^\d+\.\d+\.\d+/);
    expect(screen.getByTestId('sidebar-card-version').textContent).toContain(__APP_VERSION__);
  });

  it('the foot holds no link or picture and no outside address', () => {
    render(<Sidebar current="chat" onSelect={vi.fn()} info={EMPTY} />);
    const foot = screen.getByTestId('sidebar-card');
    expect(foot.querySelector('a, img, [href], [src]')).toBeNull();
    expect(foot.innerHTML).not.toMatch(/https?:/);
  });
});

function fakeBridge(over: { memory?: unknown; privateMode?: boolean; level?: 1 | 2 | 3 } = {}) {
  const bridge = {
    apiVersion: 11,
    sendMessage: vi.fn(),
    stop: vi.fn(),
    loadHistory: vi.fn(async () => ({ ok: true, data: { messages: [] } })),
    newDialog: vi.fn(),
    getState: vi.fn(async () => ({ ok: true, data: { phase: 'idle', private: false } })),
    openExternal: vi.fn(),
    showApprovals: vi.fn(),
    getPrivateMode: vi.fn(async () => ({ ok: true, data: { value: over.privateMode ?? false } })),
    setPrivateMode: vi.fn(),
    getPermissions: vi.fn(async () => ({ ok: true, data: { read: { value: true, locked: false }, write: { value: false, locked: false }, cloud: { value: true, locked: false } } })),
    setPermission: vi.fn(),
    onPermissions: () => () => undefined,
    getLimits: vi.fn(async () => ({ ok: true, data: { ceiling: {}, current: {}, providers: [] } })),
    setLimits: vi.fn(),
    onLimits: () => () => undefined,
    getKillState: vi.fn(async () => ({ ok: true, data: { stopped: false, hotkey: 'registered' } })),
    killSwitch: vi.fn(),
    resumeAfterKill: vi.fn(),
    retryKillHotkey: vi.fn(),
    continueWithoutKillHotkey: vi.fn(),
    onKillState: () => () => undefined,
    getAccess: vi.fn(async () => ({ ok: true, data: { level: over.level ?? 1, folders: [], pending: null, until: null, now: Date.now(), maxFolders: 20 } })),
    showAccess: vi.fn(),
    stopAccess: vi.fn(),
    onAccess: () => () => undefined,
    listLogs: vi.fn(async () => ({ ok: true, data: { files: [] } })),
    getConnections: vi.fn(async () => ({ ok: true, data: { apply: 'none', rows: [] } })),
    onConnections: () => () => undefined,
    onChatEvent: () => () => undefined,
    onState: () => () => undefined,
    getMemory: vi.fn(async () => over.memory ?? { ok: true, data: { entries: [], count: 4, maxEntries: 100, maxText: 500, chars: 10 } }),
  };
  return bridge as unknown as MagnusBridge & typeof bridge;
}

describe('in the app the badge follows the real state', () => {
  it('the count of notes comes from the same source as the memory screen', async () => {
    render(<App bridge={fakeBridge({ privateMode: true, level: 3 })} />);
    await waitFor(() => expect(screen.getByTestId('sidebar-card-notes').textContent).toMatch(/\b4\b/));
  });

  it('a memory that cannot be read gives no badge, not a number', async () => {
    render(<App bridge={fakeBridge({ memory: { ok: false, error: 'internal_error' } })} />);
    await screen.findByTestId('sidebar-card');
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByTestId('sidebar-card-notes')).toBeNull();
  });
});
