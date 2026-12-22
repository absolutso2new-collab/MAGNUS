// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/app/renderer/App.js';
import type { AppState, MagnusBridge } from '../../src/app/shared/chat.js';

// UI v2, "no duplicates": the name and the state are shown once. The name lives in the window bar, the chip is the
// only state chip, the status panel says the state only in its "Статус" row, the menu has the icon and the caption.

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const NAME = 'M.A.G.N.U.S';
const count = (text: string, re: RegExp): number => (text.match(re) ?? []).length;
const NAME_RE = /M\.A\.G\.N\.U\.S/g;
const READY_RE = /Готов(?![а-яё])/g;

function fakeBridge(messages: unknown[] = []) {
  let stateListener: (s: AppState) => void = () => undefined;
  const bridge = {
    apiVersion: 10,
    sendMessage: vi.fn(async () => ({ ok: true, data: { runId: 'r1' } })),
    stop: vi.fn(),
    loadHistory: vi.fn(async () => ({ ok: true, data: { messages } })),
    getState: vi.fn(async () => ({ ok: true, data: { phase: 'idle', private: false } })),
    openExternal: vi.fn(),
    showApprovals: vi.fn(),
    getPrivateMode: vi.fn(async () => ({ ok: true, data: { value: false } })),
    setPrivateMode: vi.fn(async () => ({ ok: true, data: {} })),
    getPermissions: vi.fn(async () => ({ ok: true, data: { read: { value: true, locked: false }, write: { value: false, locked: false }, cloud: { value: true, locked: false } } })),
    setPermission: vi.fn(),
    onPermissions: () => () => undefined,
    getLimits: vi.fn(async () => ({ ok: true, data: { ceiling: {}, current: {}, providers: [] } })),
    setLimits: vi.fn(),
    onLimits: () => () => undefined,
    getKillState: vi.fn(async () => ({ ok: true, data: { stopped: false, hotkey: 'registered' } })),
    killSwitch: vi.fn(async () => ({ ok: true, data: {} })),
    resumeAfterKill: vi.fn(),
    retryKillHotkey: vi.fn(),
    continueWithoutKillHotkey: vi.fn(),
    onKillState: () => () => undefined,
    getAccess: vi.fn(async () => ({ ok: true, data: { level: 1, folders: [], pending: null, until: null, now: Date.now(), maxFolders: 20 } })),
    showAccess: vi.fn(async () => ({ ok: true, data: {} })),
    stopAccess: vi.fn(),
    onAccess: () => () => undefined,
    listLogs: vi.fn(async () => ({ ok: true, data: { files: [] } })),
    getConnections: vi.fn(async () => ({ ok: true, data: { apply: 'none', rows: [] } })),
    onConnections: () => () => undefined,
    getConsent: vi.fn(async () => ({ ok: true, data: { deepseek: false, openrouter: false } })),
    getModels: vi.fn(async () => ({ ok: true, data: { chosen: {}, lists: {}, known: { deepseek: ['deepseek-flash', 'deepseek-v4-pro'] } } })),
    getUsage: vi.fn(async () => ({ ok: true, data: { day: '2026-10-28', today: [], limits: {} } })),
    getMemory: vi.fn(async () => ({ ok: true, data: { entries: [], count: 0, maxEntries: 100, maxText: 500, chars: 0 } })),
    onChatEvent: () => () => undefined,
    onState: (l: (s: AppState) => void) => {
      stateListener = l;
      return () => undefined;
    },
  };
  return { bridge: bridge as unknown as MagnusBridge & typeof bridge, state: (s: AppState) => act(() => stateListener(s)) };
}

async function renderShell(messages?: unknown[]) {
  const f = fakeBridge(messages);
  render(<App bridge={f.bridge} />);
  await screen.findByRole('button', { name: /остановить всё/i });
  await waitFor(() => expect(f.bridge.getPermissions).toHaveBeenCalled());
  await waitFor(() => expect(f.bridge.loadHistory).toHaveBeenCalled());
  return f;
}
const nav = () => within(screen.getByRole('navigation', { name: 'Разделы' }));
const open = (name: RegExp) => fireEvent.click(nav().getByRole('button', { name }));

describe('the name', () => {
  it('is shown once on the chat screen: in the window bar, not in the menu, the chat header, the status panel or the input', async () => {
    await renderShell();
    expect(count(document.body.textContent ?? '', NAME_RE)).toBe(1);
    expect(within(document.querySelector('.topbar') as HTMLElement).getByText(NAME)).toBeTruthy();
    const placeholders = Array.from(document.querySelectorAll('[placeholder]')).map((e) => e.getAttribute('placeholder') ?? '');
    expect(placeholders.join(' ')).not.toContain(NAME);
    const titles = Array.from(document.querySelectorAll('[title]')).map((e) => e.getAttribute('title') ?? '');
    expect(titles.join(' ')).not.toContain(NAME);
  });

  it.each([
    ['Настройки', /^Настройки/],
    ['Модели и ключи', /^Модели и ключи/],
    ['Инструменты', /^Инструменты/],
    ['Логи', /^Логи/],
    ['Вопросы', /^Вопросы/],
    ['Память', /^Память/],
  ])('is shown once on the screen "%s" too', async (_name, re) => {
    await renderShell();
    open(re);
    expect(count(document.body.textContent ?? '', NAME_RE)).toBe(1);
  });
});

const openPanel = () => fireEvent.click(screen.getByTestId('panel-toggle'));

describe('the state', () => {
  it('"Готов" is in the chip once; the panel, once the owner opens it, says it once in the row "Статус", nowhere else', async () => {
    await renderShell();
    const chip = screen.getByTestId('state-chip');
    expect(count(chip.textContent ?? '', READY_RE)).toBe(1);
    expect(count(document.body.textContent ?? '', READY_RE)).toBe(1); // the panel is closed by default
    openPanel();
    expect(count(within(screen.getByTestId('status-row-state')).getByText(READY_RE).textContent ?? '', READY_RE)).toBe(1);
    expect(count(document.body.textContent ?? '', READY_RE)).toBe(2);
    expect(count(screen.getByTestId('status-panel').textContent ?? '', READY_RE)).toBe(1);
  });

  it('the state chip exists once (role status with the chip class)', async () => {
    await renderShell();
    expect(document.querySelectorAll('.chip-state[role="status"]')).toHaveLength(1);
    expect(screen.getAllByTestId('state-chip')).toHaveLength(1);
  });

  it('on the other screens the state is only in the chip', async () => {
    await renderShell();
    for (const re of [/^Настройки/, /^Модели и ключи/, /^Инструменты/, /^Логи/, /^Вопросы/, /^Память/]) {
      open(re);
      expect(count(document.body.textContent ?? '', READY_RE), String(re)).toBe(1);
    }
  });

  it('the panel header holds only its title and the close button, no state line of its own', async () => {
    await renderShell();
    openPanel();
    const panel = screen.getByTestId('status-panel');
    const head = panel.querySelector('.status__head') as HTMLElement;
    expect(head.textContent).toBe('Состояние');
    expect(head.textContent).not.toMatch(READY_RE);
    expect(within(head).getByRole('button', { name: 'Закрыть панель' })).toBeTruthy();
    expect(screen.getByTestId('status-row-state').textContent).toContain('Статус');
    expect(screen.getByTestId('status-row-mode')).toBeTruthy();
    expect(screen.getByTestId('status-row-model')).toBeTruthy();
    expect(screen.getByTestId('status-row-tools')).toBeTruthy();
  });

  it('the panel closes with its button and with the button of the top bar', async () => {
    await renderShell();
    openPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Закрыть панель' }));
    expect(screen.queryByTestId('status-panel')).toBeNull();
    openPanel();
    expect(screen.getByTestId('status-panel')).toBeTruthy();
    openPanel();
    expect(screen.queryByTestId('status-panel')).toBeNull();
  });

  it('a working state is also shown once in the chip and once in the panel', async () => {
    const f = await renderShell();
    openPanel();
    await f.state({ phase: 'thinking', private: false, runId: 'r1' });
    expect(screen.queryByTestId('state-chip')).toBeNull();
    expect(count(document.body.textContent ?? '', /Думает|думает/g)).toBe(0);
    expect(count(screen.getByTestId('steps-status').textContent ?? '', /Думаю/g)).toBe(1);
    expect(count(screen.getByTestId('status-row-state').textContent ?? '', /Работает/g)).toBe(1);
    expect(count(screen.getByTestId('status-panel').textContent ?? '', /Работает/g)).toBe(1);
    expect(count(document.body.textContent ?? '', READY_RE)).toBe(0);
  });
});

describe('the round letter "М"', () => {
  it('there is no avatar with a letter anywhere: not in the bar, not in the status panel', async () => {
    await renderShell();
    openPanel();
    expect(document.querySelector('.chat__avatar')).toBeNull();
    const letters = Array.from(document.querySelectorAll('[aria-hidden="true"]')).filter((e) => (e.textContent ?? '').trim() === 'M');
    expect(letters).toHaveLength(0);
  });
});

describe('the top bar (the old chat header is gone: its title, button and badge moved here)', () => {
  const answer = { id: 1, ts: 1, role: 'assistant', text: 'готово', private: false, status: 'ok', provider: 'ollama', model: 'test-model' };

  it('holds the real model badge (provider · model), the "Новый диалог" button once there is something to clear; the chat is a labelled region', async () => {
    await renderShell([answer]);
    expect(document.querySelector('.chat__head')).toBeNull();
    const bar = document.querySelector('.topbar') as HTMLElement;
    expect(within(bar).getByTestId('model-badge').textContent).toBe('ollama · test-model');
    expect(within(bar).getByRole('button', { name: 'Новый диалог' })).toBeTruthy();
    // the name of the dialog is not repeated in the bar once the first message is in the thread
    expect(bar.querySelector('.topbar__title')?.textContent).toBe('');
    expect(screen.getByRole('region', { name: 'Чат' })).toBeTruthy();
  });

  it('a new dialog is called "Новый диалог"; without an answer yet the badge says there is no data', async () => {
    await renderShell();
    const bar = document.querySelector('.topbar') as HTMLElement;
    expect(bar.querySelector('.topbar__title')?.textContent).toBe('Новый диалог');
    expect(within(bar).getByTestId('model-badge').textContent).toBe('модель: нет данных');
  });

  it('has no button "Новый диалог" in a new dialog (the title already says it)', async () => {
    await renderShell();
    expect(document.querySelector('.topbar [data-slot="new-dialog"]')).toBeNull();
  });

  it('the model badge is only on the chat screen', async () => {
    await renderShell([answer]);
    open(/^Логи/);
    expect(screen.queryByTestId('model-badge')).toBeNull();
    expect(screen.queryByTestId('panel-toggle')).toBeNull();
  });
});

describe('the menu', () => {
  it('has no second brand block: the picture and the name are in the top bar only, and the menu keeps the labels for screen readers', async () => {
    await renderShell();
    expect(screen.queryByTestId('sidebar-brand')).toBeNull();
    expect(document.querySelector('.sidebar img')).toBeNull();
    const img = document.querySelector('.topbar img') as HTMLImageElement;
    expect(img).not.toBeNull();
    const src = img.getAttribute('src') ?? '';
    expect(src).toMatch(/icon-tray.*\.png$/);
    expect(src).not.toMatch(/^(https?:|data:|\/\/)/);
    expect(img.getAttribute('alt')).toBe(''); // decorative: the name beside it is the text
    expect(screen.getByRole('navigation', { name: 'Разделы' })).toBeTruthy();
  });

  it('the status panel (once opened), the log and the input keep their labels for screen readers', async () => {
    await renderShell();
    openPanel();
    expect(screen.getByRole('complementary', { name: 'Статус' })).toBeTruthy();
    expect(screen.getByRole('log')).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Сообщение' })).toBeTruthy();
  });
});
