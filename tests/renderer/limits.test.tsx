// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/app/renderer/App.js';
import type { ChatEvent, LimitsPanel, MagnusBridge } from '../../src/app/shared/chat.js';
import { DEFAULT_LIMITS } from '../../src/security/limits.js';

afterEach(cleanup);

const PANEL: LimitsPanel = {
  ceiling: DEFAULT_LIMITS,
  current: DEFAULT_LIMITS,
  providers: [
    { id: 'gemini', kind: 'cloud', model: 'gemini-flash-lite-latest', available: true, enabled: true },
    { id: 'groq', kind: 'cloud', model: 'openai/gpt-oss-20b', available: false, cooldownKind: 'rate_limit', retryInMs: 30_000, enabled: true },
    { id: 'ollama', kind: 'local', model: 'qwen', available: true, enabled: true },
  ],
};

function fakeBridge(panel: LimitsPanel = PANEL, setResult: { ok: boolean; error?: string } = { ok: true }) {
  let chatListener: (e: ChatEvent) => void = () => undefined;
  let limitsListener: (p: LimitsPanel) => void = () => undefined;
  const bridge = {
    apiVersion: 5,
    sendMessage: vi.fn(),
    stop: vi.fn(),
    loadHistory: vi.fn(async () => ({ ok: true, data: { messages: [] } })),
    getState: vi.fn(async () => ({ ok: true, data: { phase: 'idle', private: false } })),
    openExternal: vi.fn(),
    showApprovals: vi.fn(),
    getPrivateMode: vi.fn(async () => ({ ok: true, data: { value: false } })),
    setPrivateMode: vi.fn(),
    getPermissions: vi.fn(async () => ({ ok: true, data: { read: { value: true, locked: false }, write: { value: false, locked: false }, cloud: { value: true, locked: false } } })),
    setPermission: vi.fn(),
    getKillState: vi.fn(async () => ({ ok: true, data: { stopped: false, hotkey: 'registered' } }) as const),
    killSwitch: vi.fn(async () => ({ ok: true, data: {} }) as const),
    resumeAfterKill: vi.fn(async () => ({ ok: true, data: {} }) as const),
    retryKillHotkey: vi.fn(async () => ({ ok: true, data: {} }) as const),
    continueWithoutKillHotkey: vi.fn(async () => ({ ok: true, data: {} }) as const),
    onKillState: () => () => undefined,
    onPermissions: () => () => undefined,
    getLimits: vi.fn(async () => ({ ok: true, data: panel })),
    setLimits: vi.fn(async () => (setResult.ok ? { ok: true, data: {} } : { ok: false, error: setResult.error })),
    setProviderOrder: vi.fn(async () => (setResult.ok ? { ok: true, data: {} } : { ok: false, error: setResult.error })),
    getConsent: vi.fn(async () => ({ ok: true, data: { deepseek: false, openrouter: false } })),
    getModels: vi.fn(async () => ({ ok: true, data: { chosen: {}, lists: {}, known: {} } })),
    getUsage: vi.fn(async () => ({ ok: true, data: { day: '2026-10-28', today: [], limits: {} } })),
    getConnections: vi.fn(async () => ({ ok: true, data: { apply: 'none', rows: [] } })),
    onConnections: () => () => undefined,
    onLimits: (l: (p: LimitsPanel) => void) => {
      limitsListener = l;
      return () => undefined;
    },
    onChatEvent: (l: (e: ChatEvent) => void) => {
      chatListener = l;
      return () => undefined;
    },
    onState: () => () => undefined,
  };
  return { bridge: bridge as unknown as MagnusBridge & typeof bridge, chat: (e: ChatEvent) => act(() => chatListener(e)), pushLimits: (p: LimitsPanel) => act(() => limitsListener(p)) };
}
const field = (name: RegExp) => screen.findByLabelText(name) as Promise<HTMLInputElement>;
/** Opens the app on one of the screens of the left menu (since UI v2 the limits live in "Настройки", the order of the models in "Модели и ключи"). */
function renderOn(screenName: string, bridge: MagnusBridge) {
  render(<App bridge={bridge} />);
  fireEvent.click(within(screen.getByRole('navigation', { name: 'Разделы' })).getByRole('button', { name: new RegExp(`^${screenName}`) }));
  // the settings are in groups; the limits of a run are in "Модели"
  if (screenName === 'Настройки') fireEvent.click(screen.getByRole('tab', { name: 'Лимиты запуска' }));
}

describe('limits panel', () => {
  it('shows the current values (times in seconds) and the ceiling of each', async () => {
    renderOn("Настройки", fakeBridge().bridge);
    const steps = await field(/сколько действий/i);
    expect(steps.value).toBe('20');
    expect(steps.max).toBe('20');
    expect((await field(/токены/i)).max).toBe('60000');
    expect((await field(/сколько времени/i)).value).toBe('300');
    expect((await field(/облачная.*начала/i)).value).toBe('15');
    expect((await field(/локальная.*полного/i)).value).toBe('180');
  });

  it('Save sends the numbers (seconds turned back into milliseconds); the screen then follows what main reports', async () => {
    const f = fakeBridge();
    renderOn("Настройки", f.bridge);
    fireEvent.change(await field(/сколько действий/i), { target: { value: '8' } });
    fireEvent.change(await field(/сколько времени/i), { target: { value: '120' } });
    fireEvent.click(screen.getByRole('button', { name: /сохранить/i }));
    await waitFor(() => expect(f.bridge.setLimits).toHaveBeenCalledWith({ ...DEFAULT_LIMITS, steps: 8, totalMs: 120_000 }));
  });

  it('a value above the ceiling cannot be saved from the form (main checks again anyway)', async () => {
    const f = fakeBridge();
    renderOn("Настройки", f.bridge);
    const input = await field(/сколько действий/i);
    fireEvent.change(input, { target: { value: '21' } });
    expect(screen.queryByText(/не больше 20/i)).toBeNull();
    fireEvent.blur(input);
    expect(screen.getByText(/не больше 20/i)).toBeTruthy();
    fireEvent.focus(input);
    expect(screen.queryByText(/не больше 20/i)).toBeNull();
    expect((screen.getByRole('button', { name: /сохранить/i }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: /сохранить/i }));
    expect(screen.getByText(/не больше 20/i)).toBeTruthy();
    expect(f.bridge.setLimits).not.toHaveBeenCalled();
  });

  it('empty and non-integer values cannot be saved', async () => {
    const f = fakeBridge();
    renderOn("Настройки", f.bridge);
    fireEvent.change(await field(/сколько действий/i), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: /сохранить/i }));
    expect(screen.getByText(/нужно целое число/)).toBeTruthy();
    fireEvent.change(await field(/сколько действий/i), { target: { value: '2.5' } });
    fireEvent.click(screen.getByRole('button', { name: /сохранить/i }));
    expect(screen.getByText(/нужно целое число/)).toBeTruthy();
    expect(f.bridge.setLimits).not.toHaveBeenCalled();
  });

  it('a refusal from main is shown', async () => {
    const f = fakeBridge(PANEL, { ok: false, error: 'Шаги: допустимо от 1 до 20' });
    renderOn("Настройки", f.bridge);
    fireEvent.change(await field(/сколько действий/i), { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: /сохранить/i }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText(/допустимо от 1 до 20/)).toBeTruthy();
  });

  it('"Сбросить к рекомендуемому" puts the recommended values into the form without saving', async () => {
    const f = fakeBridge({ ...PANEL, current: { ...DEFAULT_LIMITS, steps: 3 } });
    renderOn("Настройки", f.bridge);
    expect((await field(/сколько действий/i)).value).toBe('3');
    fireEvent.click(screen.getByRole('button', { name: /сбросить к рекомендуемому/i }));
    expect((await field(/сколько действий/i)).value).toBe('20');
    expect(f.bridge.setLimits).not.toHaveBeenCalled();
  });

  it('a new panel pushed by main replaces the form values', async () => {
    const f = fakeBridge();
    renderOn("Настройки", f.bridge);
    await field(/сколько действий/i);
    await f.pushLimits({ ...PANEL, current: { ...DEFAULT_LIMITS, steps: 6 } });
    await waitFor(async () => expect((await field(/сколько действий/i)).value).toBe('6'));
  });
});

describe('providers: order, switches and cooldown', () => {
  const applyButton = () => screen.getByRole('button', { name: /применить порядок/i }) as HTMLButtonElement;
  const withRows = (providers: LimitsPanel['providers']): LimitsPanel => ({ ...PANEL, providers });

  it('lists the providers in order with the model, and the cooldown with its reason', async () => {
    renderOn("Модели и ключи", fakeBridge().bridge);
    const list = await screen.findByRole('list', { name: /модели/i });
    const items = within(list).getAllByRole('listitem');
    expect(items.map((i) => i.textContent)).toEqual([
      expect.stringContaining('gemini'),
      expect.stringMatching(/groq.*(пауза|лимит).*30/s),
      expect.stringContaining('ollama'),
    ]);
  });
  it('Ollama has no controls at all: it stays last and cannot be switched off', async () => {
    renderOn("Модели и ключи", fakeBridge().bridge);
    const list = await screen.findByRole('list', { name: /модели/i });
    const ollama = within(list).getAllByRole('listitem')[2]!;
    expect(ollama.textContent).toContain('ollama');
    expect(within(ollama).queryAllByRole('button')).toHaveLength(0);
    expect(within(ollama).queryAllByRole('checkbox')).toHaveLength(0);
    expect(within(list).queryAllByRole('textbox')).toHaveLength(0);
  });

  it('the first cloud provider cannot go up and the last cannot go down', async () => {
    renderOn("Модели и ключи", fakeBridge().bridge);
    await screen.findByRole('list', { name: /модели/i });
    expect((screen.getByRole('button', { name: /gemini: выше/ }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: /groq: ниже/ }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: /gemini: ниже/ }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('moving a provider and applying sends the whole order, Ollama last; without a change the button sends nothing and says so', async () => {
    const f = fakeBridge();
    renderOn("Модели и ключи", f.bridge);
    await screen.findByRole('list', { name: /модели/i });
    expect(applyButton().disabled).toBe(false);
    fireEvent.click(applyButton());
    expect(screen.getByText(/Порядок не менялся/)).toBeTruthy();
    expect(f.bridge.setProviderOrder).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /groq: выше/ }));
    const items = within(screen.getByRole('list', { name: /модели/i })).getAllByRole('listitem');
    expect(items.map((i) => i.textContent)).toEqual([expect.stringContaining('groq'), expect.stringContaining('gemini'), expect.stringContaining('ollama')]);
    expect(applyButton().disabled).toBe(false);
    fireEvent.click(applyButton());
    await waitFor(() => expect(f.bridge.setProviderOrder).toHaveBeenCalledWith({ order: ['groq', 'gemini', 'ollama'], disabled: [] }));
  });

  it('switching a cloud provider off is sent as "disabled"', async () => {
    const f = fakeBridge();
    renderOn("Модели и ключи", f.bridge);
    await screen.findByRole('list', { name: /модели/i });
    fireEvent.click(screen.getByRole('checkbox', { name: /включить gemini/i }));
    fireEvent.click(applyButton());
    await waitFor(() => expect(f.bridge.setProviderOrder).toHaveBeenCalledWith({ order: ['gemini', 'groq', 'ollama'], disabled: ['gemini'] }));
  });

  it('a provider that is not usable is grey with the reason, and has no controls', async () => {
    const f = fakeBridge(withRows([
      { id: 'gemini', kind: 'cloud', model: 'g', available: true, enabled: true },
      { id: 'groq', kind: 'cloud', model: '', available: true, blocked: 'нет ключа' },
      { id: 'ollama', kind: 'local', model: 'qwen', available: true, enabled: true },
    ]));
    renderOn("Модели и ключи", f.bridge);
    const list = await screen.findByRole('list', { name: /модели/i });
    const groq = within(list).getAllByRole('listitem').find((i) => i.textContent?.includes('groq'))!;
    expect(groq.textContent).toContain('нет ключа');
    expect(groq.className).toMatch(/limits__blocked/);
    expect(within(groq).queryAllByRole('button')).toHaveLength(0);
    expect(within(groq).queryAllByRole('checkbox')).toHaveLength(0);
    // the only usable cloud provider has nowhere to move
    expect((screen.getByRole('button', { name: /gemini: ниже/ }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: /gemini: выше/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('MAGNUS_CLOUD=off: all cloud rows are locked with the reason; nothing can be applied', async () => {
    const reason = 'закрыто окружением (MAGNUS_CLOUD=off)';
    const f = fakeBridge(withRows([
      { id: 'gemini', kind: 'cloud', model: '', available: true, blocked: reason },
      { id: 'groq', kind: 'cloud', model: '', available: true, blocked: reason },
      { id: 'ollama', kind: 'local', model: 'qwen', available: true, enabled: true },
    ]));
    renderOn("Модели и ключи", f.bridge);
    const list = await screen.findByRole('list', { name: /модели/i });
    expect(within(list).getAllByText(/MAGNUS_CLOUD=off/)).toHaveLength(2);
    expect(within(list).queryAllByRole('checkbox')).toHaveLength(0);
    expect(within(list).queryAllByRole('button')).toHaveLength(0);
    fireEvent.click(applyButton());
    expect(f.bridge.setProviderOrder).not.toHaveBeenCalled();
  });

  it('a missing proxy for Gemini is a warning, and Gemini can still be switched on and off', async () => {
    const f = fakeBridge(withRows([
      { id: 'gemini', kind: 'cloud', model: 'g', available: true, enabled: true, warning: 'Прокси не задан: Gemini может отвечать ошибкой локации' },
      { id: 'groq', kind: 'cloud', model: 'q', available: true, enabled: true },
      { id: 'ollama', kind: 'local', model: 'qwen', available: true, enabled: true },
    ]));
    renderOn("Модели и ключи", f.bridge);
    await screen.findByRole('list', { name: /модели/i });
    expect(screen.getByText(/ошибкой локации/)).toBeTruthy();
    const box = screen.getByRole('checkbox', { name: /включить gemini/i }) as HTMLInputElement;
    expect(box.disabled).toBe(false);
    expect(box.checked).toBe(true);
  });

  it('says exactly when it applies', async () => {
    renderOn("Модели и ключи", fakeBridge().bridge);
    await screen.findByRole('list', { name: /модели/i });
    expect(screen.getByText(/применяется со следующего запроса/i)).toBeTruthy();
    expect(screen.getByText(/уже идущий запрос не меняется/i)).toBeTruthy();
  });

  it('a refusal from main is shown', async () => {
    const f = fakeBridge(PANEL, { ok: false, error: 'Ollama должна быть последней' });
    renderOn("Модели и ключи", f.bridge);
    await screen.findByRole('list', { name: /модели/i });
    fireEvent.click(screen.getByRole('checkbox', { name: /включить gemini/i }));
    fireEvent.click(applyButton());
    expect(await screen.findByText(/Ollama должна быть последней/)).toBeTruthy();
  });

  it('a new panel from main replaces the draft', async () => {
    const f = fakeBridge();
    renderOn("Модели и ключи", f.bridge);
    await screen.findByRole('list', { name: /модели/i });
    fireEvent.click(screen.getByRole('checkbox', { name: /включить gemini/i }));
    await f.pushLimits(withRows([
      { id: 'groq', kind: 'cloud', model: 'q', available: true, enabled: true },
      { id: 'gemini', kind: 'cloud', model: 'g', available: true, enabled: true },
      { id: 'ollama', kind: 'local', model: 'qwen', available: true, enabled: true },
    ]));
    await waitFor(() => expect((screen.getByRole('checkbox', { name: /включить gemini/i }) as HTMLInputElement).checked).toBe(true));
    fireEvent.click(applyButton());
    expect(f.bridge.setProviderOrder).not.toHaveBeenCalled();
  });
});

describe('usage of the running task', () => {
  it('shows steps, tokens and time against the current limits while the task runs, and clears at the end', async () => {
    const f = fakeBridge();
    render(<App bridge={f.bridge} />);
    await waitFor(() => expect(f.bridge.getLimits).toHaveBeenCalled());
    await f.chat({ type: 'usage', runId: 'r1', steps: 3, tokens: 1200, elapsedMs: 12_000 });
    // the line shows the limits once main's panel has arrived
    await waitFor(() => expect(screen.getByTestId('usage').textContent).toMatch(/3.*20/));
    const line = screen.getByTestId('usage');
    expect(line.textContent).toMatch(/1\s?200.*60\s?000/);
    expect(line.textContent).toMatch(/12.*300/);
    await f.chat({ type: 'done', runId: 'r1', message: { id: 1, ts: 1, role: 'assistant', text: 'ok', private: false, status: 'ok' } });
    await waitFor(() => expect(screen.queryByTestId('usage')).toBeNull());
  });
});
