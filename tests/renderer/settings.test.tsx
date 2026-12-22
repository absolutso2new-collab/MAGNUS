// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/app/renderer/App.js';
import type { AccessState } from '../../src/app/shared/access.js';
import type { LimitsPanel, MagnusBridge } from '../../src/app/shared/chat.js';
import { DEFAULT_LIMITS } from '../../src/security/limits.js';

// UI v2, stage 5: the "Настройки" screen. The three switches stay in the strip over every screen; here they are explained.

afterEach(cleanup);

const perm = (value: boolean, locked = false, reason?: string) => ({ value, locked, ...(reason ? { reason } : {}) });
const access = (level: 1 | 2 | 3, folders: string[] = [], until: number | null = null): AccessState => ({ level, folders, pending: null, until, now: Date.now(), maxFolders: 20, durationMinutes: 60, unlimited: false, systemWrite: false });
const PANEL: LimitsPanel = { ceiling: DEFAULT_LIMITS, current: DEFAULT_LIMITS, providers: [] };

function fakeBridge(init: { read?: ReturnType<typeof perm>; write?: ReturnType<typeof perm>; cloud?: ReturnType<typeof perm>; access?: AccessState } = {}) {
  let permListener: (s: unknown) => void = () => undefined;
  const bridge = {
    apiVersion: 10,
    sendMessage: vi.fn(),
    stop: vi.fn(),
    loadHistory: vi.fn(async () => ({ ok: true, data: { messages: [] } })),
    getState: vi.fn(async () => ({ ok: true, data: { phase: 'idle', private: false } })),
    openExternal: vi.fn(),
    showApprovals: vi.fn(),
    getPrivateMode: vi.fn(async () => ({ ok: true, data: { value: true } })),
    setPrivateMode: vi.fn(async () => ({ ok: true, data: {} })),
    getPermissions: vi.fn(async () => ({ ok: true, data: { read: init.read ?? perm(true), write: init.write ?? perm(false), cloud: init.cloud ?? perm(true) } })),
    setPermission: vi.fn(async () => ({ ok: true, data: {} })),
    onPermissions: (l: (s: unknown) => void) => {
      permListener = l;
      return () => undefined;
    },
    getLimits: vi.fn(async () => ({ ok: true, data: PANEL })),
    setLimits: vi.fn(async () => ({ ok: true, data: {} })),
    onLimits: () => () => undefined,
    getKillState: vi.fn(async () => ({ ok: true, data: { stopped: false, hotkey: 'registered' } })),
    killSwitch: vi.fn(),
    resumeAfterKill: vi.fn(),
    retryKillHotkey: vi.fn(),
    continueWithoutKillHotkey: vi.fn(),
    onKillState: () => () => undefined,
    getAccess: vi.fn(async () => ({ ok: true, data: init.access ?? access(1) })),
    showAccess: vi.fn(async () => ({ ok: true, data: {} })),
    stopAccess: vi.fn(async () => ({ ok: true, data: access(1) })),
    onAccess: () => () => undefined,
    onChatEvent: () => () => undefined,
    onState: () => () => undefined,
  };
  return { bridge: bridge as unknown as MagnusBridge & typeof bridge, permissions: (p: unknown) => act(() => permListener(p)) };
}
async function openSettings(init?: Parameters<typeof fakeBridge>[0], tab: string = 'Безопасность') {
  const f = fakeBridge(init);
  render(<App bridge={f.bridge} />);
  await screen.findByRole('button', { name: /остановить всё/i });
  fireEvent.click(within(screen.getByRole('navigation', { name: 'Разделы' })).getByRole('button', { name: /^Настройки/ }));
  await waitFor(() => expect(f.bridge.getPermissions).toHaveBeenCalled());
  // the settings are in four groups (Голос, Безопасность, Модели, Внешний вид)
  fireEvent.click(screen.getByRole('tab', { name: tab }));
  return f;
}
const card = (name: string) => screen.getByTestId(`settings-${name}`);

describe('the rights card', () => {
  it('explains each of the three rights and says whether it is on', async () => {
    await openSettings({ read: perm(true), write: perm(false), cloud: perm(true) });
    await waitFor(() => expect(card('rights').textContent).toMatch(/Чтение[\s\S]*включено/));
    const t = card('rights').textContent ?? '';
    expect(t).toMatch(/Запись[\s\S]*выключено/);
    expect(t).toMatch(/Облако[\s\S]*включено/);
    expect(t).toMatch(/одобр/); // every write still needs the owner's approval
  });
  it('follows what main reports', async () => {
    const f = await openSettings({ write: perm(false) });
    await waitFor(() => expect(card('rights').textContent).toMatch(/Запись[\s\S]*выключено/));
    f.permissions({ read: perm(true), write: perm(true), cloud: perm(true) });
    expect(within(card('rights')).getByTestId('right-write').textContent).toMatch(/включено/);
  });
  it('a right locked by the environment says why', async () => {
    await openSettings({ write: perm(false, true, 'Запись запрещена переменной MAGNUS_ALLOW_WRITE') });
    await waitFor(() => expect(card('rights').textContent).toMatch(/MAGNUS_ALLOW_WRITE/));
  });
  it('has no switches of its own: the three switches live in the input of the chat, not on this screen', async () => {
    await openSettings();
    for (const name of ['Чтение', 'Запись', 'Облако']) expect(screen.queryAllByRole('switch', { name })).toHaveLength(0);
    expect(within(card('rights')).queryAllByRole('switch')).toHaveLength(0);
    expect(card('rights').textContent).toMatch(/под полем ввода/);
  });
});

describe('the limits card', () => {
  it('holds the numbers of a run, and the chat screen does not', async () => {
    await openSettings(undefined, 'Лимиты запуска');
    expect(await screen.findByLabelText(/сколько действий/i)).toBeTruthy();
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Разделы' })).getByRole('button', { name: /^Чат/ }));
    expect(screen.queryByLabelText(/сколько действий/i)).toBeNull();
  });
  it('does not hold the order of the models: that is the screen "Модели и ключи"', async () => {
    await openSettings(undefined, 'Лимиты запуска');
    await screen.findByLabelText(/сколько действий/i);
    expect(screen.queryByText('Порядок моделей')).toBeNull();
  });
});

describe('the file access card', () => {
  it('says the level and opens the access window (the only thing it does)', async () => {
    const f = await openSettings({ access: access(2, ['C:\\Work']) });
    await waitFor(() => expect(card('access').textContent).toMatch(/уровень 2/i));
    fireEvent.click(within(card('access')).getByRole('button', { name: /Открыть окно доступа/ }));
    await waitFor(() => expect(f.bridge.showAccess).toHaveBeenCalledTimes(1));
    expect(within(card('access')).queryByRole('button', { name: /включить уровень|подтвердить/i })).toBeNull();
  });
  it('at level 3 shows the countdown and a way back to level 1', async () => {
    const f = await openSettings({ access: access(3, [], Date.now() + 125_000) });
    await waitFor(() => expect(card('access').textContent).toMatch(/0[12]:\d\d/));
    fireEvent.click(within(card('access')).getByRole('button', { name: /Выключить доступ уровня 3/ }));
    await waitFor(() => expect(f.bridge.stopAccess).toHaveBeenCalledTimes(1));
  });
});

describe('the private mode card', () => {
  it('explains the mode and points to the mode selector of the chat; it has no switch itself', async () => {
    await openSettings();
    expect(card('private').textContent).toMatch(/локальн/);
    expect(within(card('private')).queryAllByRole('switch')).toHaveLength(0);
    expect(card('private').textContent).toMatch(/под полем ввода/);
    expect(screen.queryAllByRole('switch', { name: /Приватно/ })).toHaveLength(0);
  });
});
