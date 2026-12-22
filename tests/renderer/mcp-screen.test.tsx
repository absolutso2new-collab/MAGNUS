// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/app/renderer/App.js';
import type { MagnusBridge } from '../../src/app/shared/chat.js';
import type { McpState } from '../../src/app/shared/mcp.js';

// Stage 6: "Инструменты (MCP)": servers, tools with classes, switches that go to main, the confirmation of a changed command.

afterEach(cleanup);

const EMPTY: McpState = { servers: [], presets: [{ id: 'roblox-studio', title: 'Roblox Studio (официальный)', available: true, note: 'C:/x/mcp.bat' }], blockedNow: '' };
const tool = (name: string, cls: 'read' | 'write' | 'code' | 'input', enabled: boolean) => ({ name, cls, enabled, needsApproval: cls !== 'read', offered: true });
const server = (extra: object = {}) => ({
  id: 'roblox',
  name: 'Roblox Studio (официальный)',
  state: 'running' as const,
  enabled: true,
  commandLine: 'cmd.exe /c C:/x/mcp.bat',
  commandChanged: false,
  commandHash: 'a'.repeat(64),
  studioId: '',
  tools: [tool('script_read', 'read', true), tool('multi_edit', 'write', false), tool('execute_luau', 'code', false), tool('user_mouse_input', 'input', false)],
  ...extra,
});

function fakeBridge(mcp: McpState | 'missing' | 'fail') {
  const bridge: Record<string, unknown> = {
    apiVersion: 15,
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
    onChatEvent: () => () => undefined,
    onState: () => () => undefined,
  };
  const data = mcp === 'missing' || mcp === 'fail' ? EMPTY : mcp;
  if (mcp !== 'missing') bridge['getMcp'] = vi.fn(async () => (mcp === 'fail' ? { ok: false, error: 'internal_error' } : { ok: true, data: mcp }));
  for (const k of ['setMcpServer', 'setMcpTool', 'addMcpPreset', 'confirmMcpCommand', 'setMcpStudio']) bridge[k] = vi.fn(async () => ({ ok: true, data }));
  bridge['checkMcp'] = vi.fn(async () => ({ ok: true, data: { ok: true, text: 'Работает. Сервер предлагает 26 инструментов.' } }));
  bridge['listMcpStudios'] = vi.fn(async () => ({ ok: true, data: { ok: true, text: 'Studio A id=abc123' } }));
  return bridge as unknown as MagnusBridge & Record<string, ReturnType<typeof vi.fn>>;
}
async function open(mcp: McpState | 'missing' | 'fail' = EMPTY) {
  const bridge = fakeBridge(mcp);
  render(<App bridge={bridge} />);
  await screen.findByRole('button', { name: /остановить всё/i });
  fireEvent.click(within(screen.getByRole('navigation', { name: 'Разделы' })).getByRole('button', { name: /^Инструменты/ }));
  return bridge;
}
const screenBox = () => screen.getByTestId('mcp-screen');

describe('the empty state', () => {
  it('says that no server is connected, explains MCP and the risk in plain words, and offers the preset', async () => {
    await open();
    await waitFor(() => expect(screenBox().textContent).toMatch(/серверы MCP не подключены/i));
    const t = screenBox().textContent ?? '';
    expect(t).toMatch(/чужой код/i);
    expect(t).toMatch(/автоодобрения нет/i);
    expect(t).toMatch(/в облако не уходят/i);
    expect(screen.getByTestId('mcp-add-roblox')).toBeTruthy();
    expect(screenBox().querySelectorAll('input, textarea')).toHaveLength(0); // no field to type a command
  });
  it('the preset button is disabled when the file is not found and shows why', async () => {
    await open({ ...EMPTY, presets: [{ id: 'roblox-studio', title: 'Roblox Studio (официальный)', available: false, note: 'Файл не найден: C:/x/mcp.bat.' }] });
    await waitFor(() => expect(screen.getByTestId('mcp-add-roblox')).toBeTruthy());
    expect((screen.getByTestId('mcp-add-roblox') as HTMLButtonElement).disabled).toBe(true);
    expect(screenBox().textContent).toMatch(/Файл не найден/);
  });
  it('adding the preset asks main for exactly that preset', async () => {
    const bridge = await open();
    fireEvent.click(await screen.findByTestId('mcp-add-roblox'));
    await waitFor(() => expect(bridge['addMcpPreset']).toHaveBeenCalledWith({ preset: 'roblox-studio' }));
  });
});

describe('a server', () => {
  it('shows the state, the classes with labels, and "требует одобрения" on everything but reading', async () => {
    await open({ ...EMPTY, presets: [], servers: [server()] });
    await waitFor(() => expect(screen.getByTestId('mcp-state-roblox').textContent).toBe('работает'));
    const t = screenBox().textContent ?? '';
    for (const label of ['чтение', 'запись', 'код', 'ввод']) expect(t).toContain(label);
    expect((t.match(/требует одобрения/g) ?? []).length).toBe(3);
    expect(t).toMatch(/без вопросов, только чтение/);
    expect(screen.getByTestId('mcp-tool-script_read').getAttribute('aria-checked')).toBe('true');
    expect(screen.getByTestId('mcp-tool-execute_luau').getAttribute('aria-checked')).toBe('false');
  });
  it('the switches go to main with the server and tool names', async () => {
    const bridge = await open({ ...EMPTY, presets: [], servers: [server()] });
    fireEvent.click(await screen.findByTestId('mcp-tool-multi_edit'));
    await waitFor(() => expect(bridge['setMcpTool']).toHaveBeenCalledWith({ id: 'roblox', tool: 'multi_edit', enabled: true }));
    fireEvent.click(screen.getByTestId('mcp-switch-roblox'));
    await waitFor(() => expect(bridge['setMcpServer']).toHaveBeenCalledWith({ id: 'roblox', enabled: false }));
  });
  it('"Проверить подключение" shows the result', async () => {
    await open({ ...EMPTY, presets: [], servers: [server()] });
    fireEvent.click(await screen.findByTestId('mcp-check-roblox'));
    await waitFor(() => expect(screen.getByTestId('mcp-check-result').textContent).toMatch(/Работает/));
  });
  it('shows a reason when the server is in error, and the owner chooses the Studio (never guessed)', async () => {
    const bridge = await open({ ...EMPTY, presets: [], servers: [server({ state: 'error', reason: 'Процесс сервера завершился (код 1).' })] });
    await waitFor(() => expect(screenBox().textContent).toMatch(/ошибка.*Процесс сервера завершился/));
    fireEvent.click(screen.getByText('Показать подключённые Studio'));
    await waitFor(() => expect(screen.getByTestId('mcp-studios').textContent).toMatch(/abc123/));
    fireEvent.change(screen.getByTestId('mcp-studio-input'), { target: { value: 'abc123' } });
    fireEvent.click(screen.getByTestId('mcp-studio-save'));
    await waitFor(() => expect(bridge['setMcpStudio']).toHaveBeenCalledWith({ id: 'roblox', studioId: 'abc123' }));
  });
  it('a changed command blocks the switches and can be confirmed only after a short pause, with the hash main gave', async () => {
    const bridge = await open({ ...EMPTY, presets: [], servers: [server({ commandChanged: true, state: 'error', reason: 'Команда запуска изменилась.' })] });
    const confirm = await screen.findByTestId('mcp-confirm');
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId('mcp-switch-roblox') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(confirm);
    expect(bridge['confirmMcpCommand']).not.toHaveBeenCalled();
    await waitFor(() => expect((screen.getByTestId('mcp-confirm') as HTMLButtonElement).disabled).toBe(false), { timeout: 3000 });
    fireEvent.click(screen.getByTestId('mcp-confirm'));
    await waitFor(() => expect(bridge['confirmMcpCommand']).toHaveBeenCalledWith({ id: 'roblox', commandHash: 'a'.repeat(64) }));
  });
  it('shows why MCP does not work right now (cloud on, not private)', async () => {
    await open({ ...EMPTY, blockedNow: 'Облако включено, а «Приватно» выключено.' });
    await waitFor(() => expect(screen.getByTestId('mcp-blocked').textContent).toMatch(/Приватно/));
  });
});

describe('the data', () => {
  it('without the function (an old preload) or after a failure says "нет данных"', async () => {
    await open('missing');
    expect(screenBox().textContent).toMatch(/нет данных/);
    cleanup();
    await open('fail');
    await waitFor(() => expect(screenBox().textContent).toMatch(/нет данных/));
  });
});
