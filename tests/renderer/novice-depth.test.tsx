// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/app/renderer/App.js';
import type { AccessState } from '../../src/app/shared/access.js';
import type { KillState, MagnusBridge } from '../../src/app/shared/chat.js';

afterEach(cleanup);

const access: AccessState = { level: 1, folders: [], pending: null, until: null, now: Date.now(), maxFolders: 20, durationMinutes: 60, unlimited: false, systemWrite: false };

function fakeBridge(withMessage = false) {
  const kill: KillState = { stopped: false, hotkey: 'registered' };
  const bridge = {
    apiVersion: 9,
    sendMessage: vi.fn(),
    stop: vi.fn(),
    loadHistory: vi.fn(async () => ({ ok: true, data: { messages: withMessage ? [{ id: 1, role: 'user', text: 'привет', private: false, status: 'ok', at: 1 }] : [] } })),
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
    getKillState: vi.fn(async () => ({ ok: true, data: kill })),
    killSwitch: vi.fn(async () => ({ ok: true, data: {} })),
    resumeAfterKill: vi.fn(),
    retryKillHotkey: vi.fn(),
    continueWithoutKillHotkey: vi.fn(),
    onKillState: () => () => undefined,
    getAccess: vi.fn(async () => ({ ok: true, data: access })),
    showAccess: vi.fn(),
    stopAccess: vi.fn(),
    onAccess: () => () => undefined,
    listLogs: vi.fn(async () => ({ ok: true, data: { files: [] } })),
    getConnections: vi.fn(async () => ({ ok: true, data: { apply: 'none', rows: [{ id: 'groq_key', label: 'Ключ Groq', set: false, source: 'none', inKeyring: false, canReplace: true, canRemove: false }] } })),
    onConnections: () => () => undefined,
    getConsent: vi.fn(async () => ({ ok: true, data: { deepseek: false, openrouter: false } })),
    getModels: vi.fn(async () => ({ ok: true, data: { chosen: {}, lists: {}, known: { deepseek: ['deepseek-flash'] } } })),
    getUsage: vi.fn(async () => ({ ok: true, data: { day: '2026-10-28', today: [], limits: {} } })),
    getMemory: vi.fn(async () => ({ ok: true, data: { entries: [], count: 0, maxEntries: 100, maxText: 500, chars: 0 } })),
    setConnection: vi.fn(async () => ({ ok: true, data: { apply: 'none', rows: [] } })),
    newDialog: vi.fn(async () => ({ ok: true, data: {} })),
    onChatEvent: () => () => undefined,
    onState: () => () => undefined,
  };
  return bridge as unknown as MagnusBridge & typeof bridge;
}

let clicks = 0;
const click = (el: HTMLElement) => {
  clicks += 1;
  fireEvent.click(el);
};
const nav = (name: RegExp) => click(within(screen.getByRole('navigation', { name: 'Разделы' })).getByRole('button', { name }));
async function start(withMessage = false) {
  clicks = 0;
  const bridge = fakeBridge(withMessage);
  render(<App bridge={bridge} />);
  await screen.findByRole('button', { name: /остановить всё/i });
  await waitFor(() => expect(bridge.getPermissions).toHaveBeenCalled());
  return bridge;
}

const MAX_CLICKS = 3;

describe('a novice reaches every everyday action in at most 3 clicks from the main screen', () => {
  it('stop-all is visible on every screen and works with one click', async () => {
    const bridge = await start();
    for (const name of [/^Чат/, /^Память/, /^Логи/, /^Настройки/, /^Модели и ключи/, /^Инструменты/, /^Вопросы/]) {
      nav(name);
      expect(document.querySelectorAll('.topbar__kill').length).toBe(1);
    }
    clicks = 0;
    click(document.querySelector('.topbar__kill') as HTMLElement);
    expect(clicks).toBe(1);
    await waitFor(() => expect(bridge.killSwitch).toHaveBeenCalled());
  });

  it('change the voice: Настройки, then the voice choice is on the screen', async () => {
    await start();
    nav(/^Настройки/);
    expect(await screen.findByTestId('voice-name')).toBeTruthy();
    expect(clicks).toBeLessThanOrEqual(MAX_CLICKS);
  });

  it('switch the microphone off: Настройки, then the switch is on the screen', async () => {
    await start();
    nav(/^Настройки/);
    expect((await screen.findAllByText(/Слушать меня/)).length).toBeGreaterThan(0);
    expect(clicks).toBeLessThanOrEqual(MAX_CLICKS);
  });

  it('add the Groq key: Модели и ключи, the field, Сохранить', async () => {
    await start();
    nav(/^Модели и ключи/);
    const field = await screen.findByLabelText('Ключ Groq: новое значение');
    click(field);
    fireEvent.change(field, { target: { value: 'gsk_test_value_1234' } });
    click(within(field.closest('li') as HTMLElement).getByRole('button', { name: /Сохранить/ }));
    expect(clicks).toBeLessThanOrEqual(MAX_CLICKS);
  });

  it('choose a model: Модели и ключи shows the choice at once', async () => {
    await start();
    nav(/^Модели и ключи/);
    expect(await screen.findByRole('heading', { name: /Модели и ключи/ })).toBeTruthy();
    expect(clicks).toBeLessThanOrEqual(MAX_CLICKS);
  });

  it('turn on "Приватно": the mode button, then the option', async () => {
    await start();
    click(screen.getByRole('button', { name: /^Режим:/ }));
    click(screen.getByRole('option', { name: /Приватно/ }));
    expect(clicks).toBeLessThanOrEqual(MAX_CLICKS);
  });

  it('find the help about the launch limits: Вопросы, the search, the topic is open', async () => {
    await start();
    nav(/^Вопросы/);
    const search = screen.getByLabelText('Найти ответ');
    click(search);
    fireEvent.change(search, { target: { value: 'лимиты' } });
    expect(document.querySelectorAll('.help__item').length).toBeGreaterThan(0);
    expect(clicks).toBeLessThanOrEqual(MAX_CLICKS);
  });

  it('clear the dialog: one click on "Новый диалог"', async () => {
    await start(true);
    const button = await screen.findByRole('button', { name: /Новый диалог/ });
    click(button);
    expect(clicks).toBe(1);
  });

  it('the settings search takes a novice to the right tab in three clicks', async () => {
    await start();
    nav(/^Настройки/);
    fireEvent.change(screen.getByLabelText('Найти настройку'), { target: { value: 'шрифт' } });
    click(await screen.findByRole('button', { name: /Размер текста/ }));
    expect(screen.getByRole('tab', { name: 'Внешний вид' }).getAttribute('aria-selected')).toBe('true');
    expect(clicks).toBeLessThanOrEqual(MAX_CLICKS);
  });
});

describe('the first run greeting does not block a returning owner', () => {
  it('shows once on a clean storage and not again after "Пропустить"', async () => {
    localStorage.removeItem('magnus.welcome');
    const { unmount } = render(<App bridge={fakeBridge()} />);
    await screen.findByRole('dialog', { name: /Магнус помогает/ });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Пропустить' }));
    });
    expect(screen.queryByRole('dialog', { name: /Магнус помогает/ })).toBeNull();
    unmount();
    render(<App bridge={fakeBridge()} />);
    await screen.findByRole('button', { name: /остановить всё/i });
    expect(screen.queryByRole('dialog', { name: /Магнус помогает/ })).toBeNull();
    localStorage.setItem('magnus.welcome', 'done');
  });
});
