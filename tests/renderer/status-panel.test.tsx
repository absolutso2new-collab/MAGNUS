// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/app/renderer/App.js';
import type { AccessState } from '../../src/app/shared/access.js';
import type { AppState, ChatMessage, MagnusBridge, ProviderRow } from '../../src/app/shared/chat.js';
import type { ToolInfo } from '../../src/app/shared/tools.js';

// UI v2, stage 4: the status panel on the right of the chat shows real data only.

afterEach(cleanup);

const THREE: ToolInfo[] = [
  { id: 'read_file', label: 'Читает файл', needs: 'read' },
  { id: 'list_dir', label: 'Показывает список файлов', needs: 'read' },
  { id: 'write_file', label: 'Записывает файл', needs: 'write' },
];
const perm = (value: boolean, locked = false) => ({ value, locked });
const access = (level: 1 | 2 | 3, folders: string[] = [], until: number | null = null): AccessState => ({ level, folders, pending: null, until, now: Date.now(), maxFolders: 20, durationMinutes: 60, unlimited: false, systemWrite: false });

interface Init {
  tools?: ToolInfo[] | 'missing' | 'fail';
  read?: boolean;
  write?: boolean;
  cloud?: boolean;
  providers?: ProviderRow[] | 'none';
  history?: ChatMessage[];
  access?: AccessState;
  privateMode?: boolean;
}

function fakeBridge(init: Init = {}) {
  let permListener: (s: unknown) => void = () => undefined;
  let stateListener: (s: AppState) => void = () => undefined;
  const permissions = () => ({ read: perm(init.read ?? true), write: perm(init.write ?? false), cloud: perm(init.cloud ?? true) });
  const bridge: Record<string, unknown> = {
    apiVersion: 10,
    sendMessage: vi.fn(),
    stop: vi.fn(),
    loadHistory: vi.fn(async () => ({ ok: true, data: { messages: init.history ?? [] } })),
    getState: vi.fn(async () => ({ ok: true, data: { phase: 'idle', private: false } })),
    openExternal: vi.fn(),
    showApprovals: vi.fn(),
    getPrivateMode: vi.fn(async () => ({ ok: true, data: { value: init.privateMode ?? false } })),
    setPrivateMode: vi.fn(async () => ({ ok: true, data: {} })),
    getPermissions: vi.fn(async () => ({ ok: true, data: permissions() })),
    setPermission: vi.fn(),
    onPermissions: (l: (s: unknown) => void) => {
      permListener = l;
      return () => undefined;
    },
    getLimits: vi.fn(async () =>
      init.providers === 'none' ? { ok: false, error: 'internal_error' } : { ok: true, data: { ceiling: {}, current: {}, providers: init.providers ?? [] } },
    ),
    setLimits: vi.fn(),
    onLimits: () => () => undefined,
    getKillState: vi.fn(async () => ({ ok: true, data: { stopped: false, hotkey: 'registered' } })),
    killSwitch: vi.fn(),
    resumeAfterKill: vi.fn(),
    retryKillHotkey: vi.fn(),
    continueWithoutKillHotkey: vi.fn(),
    onKillState: () => () => undefined,
    listLogs: vi.fn(async () => ({ ok: true, data: { files: [] } })),
    getAccess: vi.fn(async () => ({ ok: true, data: init.access ?? access(1) })),
    showAccess: vi.fn(),
    stopAccess: vi.fn(),
    onAccess: () => () => undefined,
    onChatEvent: () => () => undefined,
    onState: (l: (s: AppState) => void) => {
      stateListener = l;
      return () => undefined;
    },
  };
  if (init.tools !== 'missing') bridge['getTools'] = vi.fn(async () => (init.tools === 'fail' ? { ok: false, error: 'internal_error' } : { ok: true, data: { tools: init.tools ?? THREE } }));
  return {
    bridge: bridge as unknown as MagnusBridge,
    permissions: (p: { read: boolean; write: boolean; cloud: boolean }) => act(() => permListener({ read: perm(p.read), write: perm(p.write), cloud: perm(p.cloud) })),
    state: (s: AppState) => act(() => stateListener(s)),
  };
}
async function renderPanel(init?: Init) {
  const f = fakeBridge(init);
  render(<App bridge={f.bridge} />);
  // the panel is closed until the owner opens it with the button of the top bar
  fireEvent.click(await screen.findByTestId('panel-toggle'));
  await screen.findByTestId('status-panel');
  await waitFor(() => expect(f.bridge.getPermissions).toHaveBeenCalled());
  return f;
}
const panel = () => within(screen.getByTestId('status-panel'));
const row = (name: string) => screen.getByTestId(`status-row-${name}`).textContent ?? '';

describe('the tools: from the registry, not from a constant', () => {
  it('shows the number of tools that main sent (3 today)', async () => {
    await renderPanel();
    await waitFor(() => expect(row('tools')).toMatch(/3\b/));
    expect(row('tools')).not.toMatch(/26/);
  });
  it('shows another number when the registry has another (nothing is hard-coded)', async () => {
    const five = [...THREE, { id: 'a', label: 'A', needs: 'read' as const }, { id: 'b', label: 'B', needs: 'read' as const }];
    await renderPanel({ tools: five });
    await waitFor(() => expect(row('tools')).toMatch(/5\b/));
    expect(panel().getAllByRole('listitem').filter((li) => li.getAttribute('data-tool')).length).toBe(5);
  });
  it('lists each tool with its words', async () => {
    await renderPanel();
    await waitFor(() => expect(panel().getByText('write_file')).toBeTruthy());
    expect(panel().getByText('Читает файл')).toBeTruthy();
  });
  it('"доступно сейчас" follows the switches: Чтение on and Запись off gives 2 of 3', async () => {
    await renderPanel({ read: true, write: false });
    await waitFor(() => expect(row('tools')).toMatch(/доступно сейчас: 2/));
    expect(panel().getByText('write_file').closest('li')!.textContent).toMatch(/выключен/);
    expect(panel().getByText('read_file').closest('li')!.textContent).toMatch(/включён/);
  });
  it('follows a switch that main changes while the screen is open', async () => {
    const f = await renderPanel({ read: true, write: false });
    await waitFor(() => expect(row('tools')).toMatch(/доступно сейчас: 2/));
    f.permissions({ read: true, write: true, cloud: true });
    expect(row('tools')).toMatch(/доступно сейчас: 3/);
    f.permissions({ read: false, write: false, cloud: true });
    expect(row('tools')).toMatch(/доступно сейчас: 0/);
  });
  it('a stopped app has no tools available', async () => {
    const f = await renderPanel({ read: true, write: true });
    await waitFor(() => expect(row('tools')).toMatch(/доступно сейчас: 3/));
    f.state({ phase: 'stopped', private: false });
    expect(row('tools')).toMatch(/доступно сейчас: 0/);
  });
  it('without a registry (an old preload, or main failed) says "нет данных" and shows no number', async () => {
    await renderPanel({ tools: 'missing' });
    expect(row('tools')).toMatch(/нет данных/);
    expect(row('tools')).not.toMatch(/\d/);
  });
  it('a failed answer says "нет данных" too', async () => {
    await renderPanel({ tools: 'fail' });
    await waitFor(() => expect(row('tools')).toMatch(/нет данных/));
  });
});

describe('found on the screenshots: a row keeps its words together', () => {
  it('the state of a tool and of a provider is a line inside the text block of the row, not a squeezed column beside it', async () => {
    await renderPanel({
      providers: [{ id: 'gemini', kind: 'cloud', model: 'm', available: true, enabled: true }],
    });
    await waitFor(() => expect(screen.getByTestId('status-providers').textContent).toContain('gemini'));
    const items = screen.getByTestId('status-panel').querySelectorAll('li.status__item');
    expect(items.length).toBeGreaterThanOrEqual(4); // three tools and one provider
    for (const li of Array.from(items)) {
      expect(li.querySelector('.status__itemtext .status__flag'), li.textContent ?? '').not.toBeNull();
      expect(li.querySelector(':scope > .status__flag')).toBeNull();
    }
  });
});

describe('the status', () => {
  it.each([
    [{ phase: 'idle', private: false }, 'Готов'],
    [{ phase: 'thinking', private: false, runId: 'r' }, 'Работает'],
    [{ phase: 'awaiting_approval', private: false, runId: 'r' }, 'Ждёт одобрения'],
    [{ phase: 'stopped', private: false }, 'Остановлено'],
  ] as const)('%j shows %s, the real state that main sent', async (state, word) => {
    const f = await renderPanel();
    f.state(state as AppState);
    expect(row('state')).toContain(word);
  });
  it('the mode says "Приватно" when private mode is on, and what the cloud switch says when it is off', async () => {
    await renderPanel({ privateMode: true });
    await waitFor(() => expect(row('mode')).toMatch(/Приватно/));
    cleanup();
    await renderPanel({ privateMode: false, cloud: true });
    await waitFor(() => expect(row('mode')).toMatch(/Облако разрешено/));
    cleanup();
    await renderPanel({ privateMode: false, cloud: false });
    await waitFor(() => expect(row('mode')).toMatch(/Облако выключено/));
  });
});

describe('the model', () => {
  it('is the model of the last answer, or "нет данных"', async () => {
    await renderPanel();
    expect(row('model')).toMatch(/нет данных/);
    cleanup();
    await renderPanel({ history: [{ id: 1, ts: 1, role: 'assistant', text: 'x', private: false, status: 'ok', provider: 'gemini', model: 'gemini-flash-lite-latest' }] });
    await waitFor(() => expect(row('model')).toContain('gemini · gemini-flash-lite-latest'));
    expect(row('model')).not.toMatch(/GPT/i);
  });
});

describe('the providers', () => {
  const providers: ProviderRow[] = [
    { id: 'gemini', kind: 'cloud', model: 'gemini-flash-lite-latest', available: true, enabled: true },
    { id: 'groq', kind: 'cloud', model: 'openai/gpt-oss-20b', available: false, enabled: true, cooldownKind: 'rate_limit', retryInMs: 60000 },
    { id: 'ollama', kind: 'local', model: 'qwen3:8b', available: true, enabled: true },
  ];
  it('come from the limits panel, with their state in words', async () => {
    await renderPanel({ providers });
    await waitFor(() => expect(screen.getByTestId('status-providers').textContent).toContain('gemini'));
    const t = screen.getByTestId('status-providers').textContent ?? '';
    expect(t).toContain('openai/gpt-oss-20b');
    expect(t).toContain('qwen3:8b');
    expect(t).toMatch(/пауза/);
    expect(t).toMatch(/локальная/);
  });
  it('a provider that cannot be used shows why (no key, off by the environment)', async () => {
    await renderPanel({ providers: [{ id: 'gemini', kind: 'cloud', model: 'm', available: false, blocked: 'нет ключа' }] });
    await waitFor(() => expect(screen.getByTestId('status-providers').textContent).toContain('нет ключа'));
  });
  it('says "нет данных" when the panel could not be read', async () => {
    await renderPanel({ providers: 'none' });
    expect(screen.getByTestId('status-providers').textContent).toMatch(/нет данных/);
  });
  it('shows no key, token or secret value, only the words about the state', async () => {
    await renderPanel({ providers });
    expect(screen.getByTestId('status-panel').textContent).not.toMatch(/AIza|sk-|gsk_|api[_ ]?key/i);
  });
});

describe('the sandbox card', () => {
  it('level 1: only the sandbox; the state of writing is in the card "Права"', async () => {
    await renderPanel({ write: false });
    const t = () => screen.getByTestId('status-sandbox').textContent ?? '';
    expect(t()).toMatch(/sandbox/);
    expect(t()).toMatch(/уровень 1/i);
    await waitFor(() => expect(screen.getByTestId('status-right-write').textContent).toMatch(/Запись[\s\S]*выключено/));
    expect(t()).not.toMatch(/Запись/);
  });
  it('level 2 counts the chosen folders; level 3 shows the countdown', async () => {
    await renderPanel({ access: access(2, ['C:\\Work', 'D:\\Docs']) });
    await waitFor(() => expect(screen.getByTestId('status-sandbox').textContent).toMatch(/уровень 2/i));
    expect(screen.getByTestId('status-sandbox').textContent).toMatch(/2 папки|папок: 2/);
    cleanup();
    await renderPanel({ access: access(3, [], Date.now() + 125_000) });
    await waitFor(() => expect(screen.getByTestId('status-sandbox').textContent).toMatch(/уровень 3/i));
    expect(screen.getByTestId('status-sandbox').textContent).toMatch(/0[12]:\d\d/);
  });
  it('write on: the card "Права" says that every write still needs approval', async () => {
    await renderPanel({ write: true });
    await waitFor(() => expect(screen.getByTestId('status-right-write').textContent).toMatch(/Запись[\s\S]*включено/));
    expect(screen.getByTestId('status-rights').textContent).toMatch(/одобр/);
  });
});

describe('where the panel is', () => {
  it('only on the chat screen', async () => {
    await renderPanel();
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Разделы' })).getByRole('button', { name: /^Логи/ }));
    expect(screen.queryByTestId('status-panel')).toBeNull();
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Разделы' })).getByRole('button', { name: /^Чат/ }));
    expect(screen.getByTestId('status-panel')).toBeTruthy();
  });
  it('invents nothing from the reference picture', async () => {
    await renderPanel();
    const t = screen.getByTestId('status-panel').textContent ?? '';
    expect(t).not.toMatch(/GPT-4o|26 |Сила в знаниях|Изолированная среда/);
  });
});
