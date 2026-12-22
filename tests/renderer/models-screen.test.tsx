// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/app/renderer/App.js';
import type { LimitsPanel, MagnusBridge } from '../../src/app/shared/chat.js';
import type { ConnectionsPanel } from '../../src/app/shared/connections.js';
import { DEFAULT_LIMITS } from '../../src/security/limits.js';

// UI v2, stage 6: "Модели и ключи". Keys are typed in ONE place (this screen); new providers are visible but off.

afterEach(cleanup);

const KEY = 'AIzaSyFAKEKEYFORTESTS1234567890';
const LIMITS: LimitsPanel = {
  ceiling: DEFAULT_LIMITS,
  current: DEFAULT_LIMITS,
  providers: [
    { id: 'gemini', kind: 'cloud', model: 'gemini-flash-lite-latest', available: true, enabled: true },
    { id: 'groq', kind: 'cloud', model: 'openai/gpt-oss-20b', available: true, enabled: true },
    { id: 'ollama', kind: 'local', model: 'qwen3:8b', available: true, enabled: true },
  ],
};
const CONNECTIONS: ConnectionsPanel = {
  apply: 'none',
  rows: [
    { id: 'gemini_key', label: 'Ключ Gemini', set: true, source: 'keyring', inKeyring: true, canReplace: true, canRemove: true },
    { id: 'groq_key', label: 'Ключ Groq', set: false, source: 'none', inKeyring: false, canReplace: true, canRemove: false },
    { id: 'gemini_proxy', label: 'Прокси для Gemini', set: false, source: 'none', inKeyring: false, canReplace: true, canRemove: false },
  ],
};

function fakeBridge() {
  const bridge = {
    apiVersion: 10,
    sendMessage: vi.fn(),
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
    getLimits: vi.fn(async () => ({ ok: true, data: LIMITS })),
    setLimits: vi.fn(async () => ({ ok: true, data: {} })),
    setProviderOrder: vi.fn(async () => ({ ok: true, data: {} })),
    onLimits: () => () => undefined,
    getKillState: vi.fn(async () => ({ ok: true, data: { stopped: false, hotkey: 'registered' } })),
    killSwitch: vi.fn(),
    resumeAfterKill: vi.fn(),
    retryKillHotkey: vi.fn(),
    continueWithoutKillHotkey: vi.fn(),
    onKillState: () => () => undefined,
    getAccess: vi.fn(async () => ({ ok: true, data: { level: 1, folders: [], pending: null, until: null, now: Date.now(), maxFolders: 20 } })),
    showAccess: vi.fn(),
    stopAccess: vi.fn(),
    onAccess: () => () => undefined,
    listLogs: vi.fn(async () => ({ ok: true, data: { files: [] } })),
    getConsent: vi.fn(async () => ({ ok: true, data: { deepseek: false, openrouter: false } })),
    getModels: vi.fn(async () => ({ ok: true, data: { chosen: {}, lists: {}, known: { deepseek: ['deepseek-flash', 'deepseek-v4-pro'] } } })),
    getUsage: vi.fn(async () => ({ ok: true, data: { day: '2026-10-28', today: [], limits: {} } })),
    getConnections: vi.fn(async () => ({ ok: true, data: CONNECTIONS })),
    setConnection: vi.fn(async () => ({ ok: true, data: CONNECTIONS })),
    removeConnection: vi.fn(async () => ({ ok: true, data: CONNECTIONS })),
    probeConnection: vi.fn(async () => ({ ok: true, data: { target: 'gemini', verdict: 'ok', ms: 5, reason: 'Ответ получен', viaProxy: false } })),
    onConnections: () => () => undefined,
    onChatEvent: () => () => undefined,
    onState: () => () => undefined,
  };
  return bridge as unknown as MagnusBridge & typeof bridge;
}
const nav = () => within(screen.getByRole('navigation', { name: 'Разделы' }));
async function open(screenName = 'Модели и ключи') {
  const bridge = fakeBridge();
  render(<App bridge={bridge} />);
  await screen.findByRole('button', { name: /остановить всё/i });
  fireEvent.click(nav().getByRole('button', { name: new RegExp(`^${screenName}`) }));
  return bridge;
}
const card = (name: string) => screen.getByTestId(`models-${name}`);

describe('the keys have one place', () => {
  it('the key fields are on this screen: Gemini, Groq and the proxy, masked', async () => {
    await open();
    for (const label of ['Ключ Gemini', 'Ключ Groq', 'Прокси для Gemini']) {
      const input = (await screen.findByLabelText(`${label}: новое значение`)) as HTMLInputElement;
      expect(input.type).toBe('password');
    }
  });
  it('and nowhere else: not in the chat, not in the logs; the settings hold only the fields of the voice services (their own keys, masked)', async () => {
    const bridge = fakeBridge();
    render(<App bridge={bridge} />);
    await screen.findByRole('button', { name: /остановить всё/i });
    for (const name of ['Чат', 'Настройки', 'Логи', 'Инструменты']) {
      fireEvent.click(nav().getByRole('button', { name: new RegExp(`^${name.replace(/[()]/g, '\\$&')}`) }));
      expect(screen.queryByLabelText(/новое значение/), name).toBeNull();
      const secret = [...document.querySelectorAll('input[type="password"]')];
      if (name === 'Настройки') expect(secret.every((i) => (i.getAttribute('data-testid') ?? '').startsWith('voice-key-input-')), name).toBe(true);
      else expect(secret, name).toHaveLength(0);
    }
    expect(bridge.getConnections).not.toHaveBeenCalled(); // main is asked only when this screen is opened
  });
  it('the old blocks "Подключения" and "Порядок моделей" are gone from the chat', async () => {
    await open('Чат');
    expect(screen.queryByText('Подключения')).toBeNull();
    expect(screen.queryByText('Порядок моделей')).toBeNull();
  });
  it('a typed key goes to main once, the field is empty at once and the value is nowhere on the page', async () => {
    const bridge = await open();
    const input = (await screen.findByLabelText('Ключ Groq: новое значение')) as HTMLInputElement;
    fireEvent.change(input, { target: { value: KEY } });
    fireEvent.click(within(input.closest('li')!).getByRole('button', { name: /Сохранить/ }));
    expect(input.value).toBe('');
    await waitFor(() => expect(bridge.setConnection).toHaveBeenCalledWith({ id: 'groq_key', value: KEY }));
    expect(bridge.setConnection).toHaveBeenCalledTimes(1);
    expect(document.body.innerHTML).not.toContain(KEY);
    expect(document.body.textContent).not.toContain(KEY);
  });
  it('shows only "задан / не задан" and the source, never a value', async () => {
    await open();
    await screen.findByLabelText('Ключ Gemini: новое значение');
    const t = card('keys').textContent ?? '';
    expect(t).toMatch(/задан · связка ключей/);
    expect(t).toMatch(/не задан/);
    expect(t).not.toMatch(/AIza|gsk_|sk-/);
  });
});

describe('the providers and their order', () => {
  it('the order controls are here, with Ollama last and without controls', async () => {
    await open();
    expect(await screen.findByRole('checkbox', { name: /включить gemini/i })).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: /включить ollama/i })).toBeNull();
    expect(card('order').textContent).toMatch(/Порядок моделей/);
  });
  it('says which providers serve a private request: only the local one', async () => {
    await open();
    await screen.findByRole('checkbox', { name: /включить gemini/i });
    const t = card('private').textContent ?? '';
    expect(t).toMatch(/ollama/);
    expect(t).toMatch(/qwen3:8b/);
    expect(t).not.toMatch(/gemini|groq/);
  });
  it('marks the cloud providers: not used in "Приватно"', async () => {
    await open();
    await screen.findByRole('checkbox', { name: /включить gemini/i });
    const t = card('order').textContent ?? '';
    expect(t).toMatch(/облако/);
    expect(card('private').textContent).toMatch(/только локальная/i);
  });
  it('the model of a provider is shown, not changed here (no field, no list)', async () => {
    await open();
    await screen.findByRole('checkbox', { name: /включить gemini/i });
    expect(card('order').textContent).toContain('gemini-flash-lite-latest');
    expect(within(card('order')).queryByRole('combobox')).toBeNull();
  });
});

describe('the providers that come later are visible but off', () => {
  const later = ['Anthropic', 'OpenAI'];
  it('lists the four with the words "подключается отдельным шагом"', async () => {
    await open();
    for (const name of later) expect(within(card('later')).getByText(name)).toBeTruthy();
    expect(card('later').textContent?.match(/подключается отдельным шагом/g)).toHaveLength(2);
  });
  it('has no field, no button and no switch: no key can be typed or saved for them, nothing is sent', async () => {
    const bridge = await open();
    await screen.findByLabelText('Ключ Gemini: новое значение');
    const c = within(card('later'));
    expect(c.queryAllByRole('textbox')).toHaveLength(0);
    expect(card('later').querySelectorAll('input')).toHaveLength(0);
    expect(c.queryAllByRole('button')).toHaveLength(0);
    expect(c.queryAllByRole('switch')).toHaveLength(0);
    expect(bridge.setConnection).not.toHaveBeenCalled();
    expect(bridge.probeConnection).not.toHaveBeenCalled();
  });
});
