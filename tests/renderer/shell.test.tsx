// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/app/renderer/App.js';
import type { AccessState } from '../../src/app/shared/access.js';
import type { AppState, KillState, MagnusBridge } from '../../src/app/shared/chat.js';

// UI v2, stage 2: the left menu, the top bar that stays on every screen, switching screens.

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const access = (level: 1 | 2 | 3, until: number | null = null): AccessState => ({ level, folders: [], pending: null, until, now: Date.now(), maxFolders: 20, durationMinutes: 60, unlimited: false, systemWrite: false });

function fakeBridge(init: { access?: AccessState; kill?: KillState } = {}) {
  let stateListener: (s: AppState) => void = () => undefined;
  let killListener: (s: KillState) => void = () => undefined;
  const bridge = {
    apiVersion: 9,
    sendMessage: vi.fn(async () => ({ ok: true, data: { runId: 'r1' } })),
    stop: vi.fn(),
    loadHistory: vi.fn(async () => ({ ok: true, data: { messages: [] } })),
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
    getKillState: vi.fn(async () => ({ ok: true, data: init.kill ?? { stopped: false, hotkey: 'registered' } })),
    killSwitch: vi.fn(async () => ({ ok: true, data: {} })),
    resumeAfterKill: vi.fn(),
    retryKillHotkey: vi.fn(),
    continueWithoutKillHotkey: vi.fn(),
    onKillState: (l: (s: KillState) => void) => {
      killListener = l;
      return () => undefined;
    },
    getAccess: vi.fn(async () => ({ ok: true, data: init.access ?? access(1) })),
    showAccess: vi.fn(async () => ({ ok: true, data: {} })),
    stopAccess: vi.fn(async () => ({ ok: true, data: access(1) })),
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
  return {
    bridge: bridge as unknown as MagnusBridge & typeof bridge,
    state: (s: AppState) => act(() => stateListener(s)),
    kill: (s: KillState) => act(() => killListener(s)),
  };
}

async function renderShell(init?: Parameters<typeof fakeBridge>[0]) {
  const f = fakeBridge(init);
  render(<App bridge={f.bridge} />);
  await screen.findByRole('button', { name: /остановить всё/i });
  await waitFor(() => expect(f.bridge.getPermissions).toHaveBeenCalled());
  return f;
}
const nav = () => within(screen.getByRole('navigation', { name: 'Разделы' }));

const READY = ['Чат', 'Браузер', 'Автомат', 'Память', 'Логи', 'Настройки', 'Модели и ключи', 'Инструменты'];

describe('the left menu', () => {
  it('has the nine working sections, all enabled', async () => {
    await renderShell();
    for (const name of READY) expect((nav().getByRole('button', { name: new RegExp(`^${name.replace(/[()]/g, '\\$&')}`) }) as HTMLButtonElement).disabled).toBe(false);
    expect(nav().getAllByRole('button').filter((b) => b.classList.contains('sidebar__item'))).toHaveLength(9); // the eight of READY and "Вопросы"
  });
  it('has no grey "позже" buttons: what does not exist yet is not offered', async () => {
    await renderShell();
    expect(nav().queryByRole('button', { name: /^Файлы/ })).toBeNull();
    expect(nav().queryByRole('button', { name: /^Задачи/ })).toBeNull();
    expect(screen.getByRole('navigation', { name: 'Разделы' }).textContent).not.toContain('позже');
  });
  it('shows the chat first and marks the current section', async () => {
    await renderShell();
    expect(screen.getByRole('textbox', { name: 'Сообщение' })).toBeTruthy();
    expect(nav().getByRole('button', { name: /^Чат/ }).getAttribute('aria-current')).toBe('page');
    expect(nav().getByRole('button', { name: /^Логи/ }).getAttribute('aria-current')).toBeNull();
  });
  it('switches the screen and back to the chat', async () => {
    await renderShell();
    fireEvent.click(nav().getByRole('button', { name: /^Настройки/ }));
    expect(screen.queryByRole('textbox', { name: 'Сообщение' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Настройки' })).toBeTruthy();
    expect(nav().getByRole('button', { name: /^Настройки/ }).getAttribute('aria-current')).toBe('page');
    fireEvent.click(nav().getByRole('button', { name: /^Чат/ }));
    expect(screen.getByRole('textbox', { name: 'Сообщение' })).toBeTruthy();
  });
  it('the chat keeps its history and draft state while another screen is open (the state lives above the screens)', async () => {
    const f = await renderShell();
    fireEvent.click(nav().getByRole('button', { name: /^Логи/ }));
    fireEvent.click(nav().getByRole('button', { name: /^Чат/ }));
    expect(f.bridge.loadHistory).toHaveBeenCalledTimes(1);
  });
});

describe('the top bar stays on every screen', () => {
  const screens = [...READY, 'Вопросы'];
  for (const name of screens) {
    it(`${name}: stop-all (enabled, clickable), access level with the lock and the status chip are all there`, async () => {
      await renderShell();
      fireEvent.click(nav().getByRole('button', { name: new RegExp(`^${name.replace(/[()]/g, '\\$&')}`) }));
      const kill = screen.getByRole('button', { name: /^■ Остановить всё$/ }) as HTMLButtonElement;
      expect(kill.disabled).toBe(false);
      expect(kill.closest('[hidden], [aria-hidden="true"]')).toBeNull();
      expect(screen.getByTestId('access-badge').textContent).toContain('уровень 1');
      expect(screen.getByTestId('access-badge').querySelector('svg.header__lock')).not.toBeNull();
      expect(screen.getByTestId('state-chip')).toBeTruthy();
      // the red button and the access level are one capsule
      expect(kill.closest('.topbar__capsule')).toBe(screen.getByTestId('access-badge').closest('.topbar__capsule'));
    });
  }
  it('the three permission switches and the mode are under the input of the chat, not in the bar', async () => {
    await renderShell();
    const bar = document.querySelector('.composer__bar') as HTMLElement;
    for (const p of ['Чтение', 'Запись', 'Облако']) expect(within(bar).getByRole('switch', { name: p })).toBeTruthy();
    expect(within(bar).getByRole('button', { name: /^Режим:/ })).toBeTruthy();
    expect(within(document.querySelector('.topbar') as HTMLElement).queryAllByRole('switch')).toHaveLength(0);
  });
  it('stop-all calls the kill switch from any screen', async () => {
    const f = await renderShell();
    fireEvent.click(nav().getByRole('button', { name: /^Логи/ }));
    fireEvent.click(screen.getByRole('button', { name: /^■ Остановить всё$/ }));
    await waitFor(() => expect(f.bridge.killSwitch).toHaveBeenCalledTimes(1));
  });
  it('the "stopped" banner shows on every screen', async () => {
    const f = await renderShell();
    fireEvent.click(nav().getByRole('button', { name: /^Модели и ключи/ }));
    f.kill({ stopped: true, hotkey: 'registered' });
    expect(await screen.findByTestId('stopped-banner')).toBeTruthy();
  });
  it('the "hotkey is not registered" banner shows on every screen', async () => {
    const f = await renderShell();
    fireEvent.click(nav().getByRole('button', { name: /^Настройки/ }));
    f.kill({ stopped: false, hotkey: 'unavailable' });
    expect(await screen.findByTestId('hotkey-banner')).toBeTruthy();
  });
  it('level 3 shows its countdown and "Стоп уровня" in the capsule on another screen too', async () => {
    await renderShell({ access: access(3, Date.now() + 125_000) });
    fireEvent.click(nav().getByRole('button', { name: /^Настройки/ }));
    expect((await screen.findByTestId('access-left')).textContent).toMatch(/^0[12]:\d\d$/);
    expect(screen.getByTestId('access-stop').textContent).toBe('Выключить доступ уровня 3');
    expect(screen.getByTestId('access-stop').closest('.topbar__capsule')).not.toBeNull();
  });
  it('the mode "Приватно" is the one stored setting: choosing it calls the same bridge method as the old switch', async () => {
    const f = await renderShell();
    const mode = await screen.findByRole('button', { name: /^Режим:/ });
    await waitFor(() => expect((mode as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(mode);
    fireEvent.click(screen.getByRole('option', { name: /^Приватно/ }));
    await waitFor(() => expect(f.bridge.setPrivateMode).toHaveBeenCalledWith(true));
  });
});

describe('the status chip shows the real state, nothing else', () => {
  it('idle: ready', async () => {
    await renderShell();
    expect(screen.getByTestId('state-chip').textContent).toContain('Готов');
  });
  it('no chip "Ждёт одобрения" without a waiting request', async () => {
    const f = await renderShell();
    f.state({ phase: 'thinking', private: false, runId: 'r1' });
    expect(screen.queryByTestId('state-chip')?.textContent ?? '').not.toContain('Ждёт одобрения');
  });
  it('the state that main sends for a waiting approval request shows "Ждёт одобрения", and it goes away when main says so', async () => {
    const f = await renderShell();
    f.state({ phase: 'awaiting_approval', private: false, runId: 'r1' });
    expect(screen.getByTestId('state-chip').textContent).toContain('Ждёт одобрения');
    f.state({ phase: 'thinking', private: false, runId: 'r1' });
    expect(screen.queryByTestId('state-chip')?.textContent ?? '').not.toContain('Ждёт одобрения');
    f.state({ phase: 'idle', private: false });
    expect(screen.getByTestId('state-chip').textContent).toContain('Готов');
  });
  it('a private run that works shows both the work and "Приватно"', async () => {
    const f = await renderShell();
    f.state({ phase: 'thinking', private: true, runId: 'r1' });
    const t = screen.getByTestId('state-chip').textContent ?? '';
    expect(t).not.toContain('Думает');
    expect(t).toContain('Приватно');
    expect(screen.getByTestId('steps-status').textContent).toContain('Думаю');
  });
  it('stopped: shows "Остановлено"', async () => {
    const f = await renderShell();
    f.state({ phase: 'stopped', private: false });
    expect(screen.getByTestId('state-chip').textContent).toContain('Остановлено');
  });
  it('the same chip on every screen', async () => {
    const f = await renderShell();
    fireEvent.click(nav().getByRole('button', { name: /^Логи/ }));
    f.state({ phase: 'awaiting_approval', private: false, runId: 'r1' });
    expect(screen.getByTestId('state-chip').textContent).toContain('Ждёт одобрения');
  });
});
