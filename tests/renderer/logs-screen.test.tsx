// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/app/renderer/App.js';
import type { MagnusBridge } from '../../src/app/shared/chat.js';

// UI v2, stage 8: the logs are their own screen; the old blocks of the chat are gone.

afterEach(cleanup);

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
    listLogs: vi.fn(async () => ({ ok: true, data: { files: [{ name: 'actions.jsonl', size: 10 }] } })),
    readLogs: vi.fn(async () => ({
      ok: true,
      data: { entries: [{ file: 'actions.jsonl', offset: 0, level: 'info', ts: '2026-10-28T10:00:00.000Z', title: 'read_file · auto', details: [], causes: [] }], nextCursor: null, scannedBytes: 10, skipped: 0, fileSize: 10 },
    })),
    onChatEvent: () => () => undefined,
    onState: () => () => undefined,
  };
  return bridge as unknown as MagnusBridge & typeof bridge;
}
const nav = () => within(screen.getByRole('navigation', { name: 'Разделы' }));

describe('the logs screen', () => {
  it('reads the log files only when the screen is opened', async () => {
    const bridge = fakeBridge();
    render(<App bridge={bridge} />);
    await screen.findByRole('button', { name: /остановить всё/i });
    expect(bridge.listLogs).not.toHaveBeenCalled();
    fireEvent.click(nav().getByRole('button', { name: /^Логи/ }));
    await waitFor(() => expect(bridge.listLogs).toHaveBeenCalledTimes(1));
    expect(await screen.findByText(/read_file · auto/)).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Логи' })).toBeTruthy();
  });
  it('leaves the screen without reading again and comes back to a fresh read', async () => {
    const bridge = fakeBridge();
    render(<App bridge={bridge} />);
    await screen.findByRole('button', { name: /остановить всё/i });
    fireEvent.click(nav().getByRole('button', { name: /^Логи/ }));
    await waitFor(() => expect(bridge.listLogs).toHaveBeenCalledTimes(1));
    fireEvent.click(nav().getByRole('button', { name: /^Чат/ }));
    expect(screen.queryByText(/read_file · auto/)).toBeNull();
    fireEvent.click(nav().getByRole('button', { name: /^Логи/ }));
    await waitFor(() => expect(bridge.listLogs).toHaveBeenCalledTimes(2));
  });
});

describe('the old blocks of the chat are gone', () => {
  it('no <details> with "Логи", "Подключения" or "Лимиты и модели" is left in the chat', async () => {
    const bridge = fakeBridge();
    render(<App bridge={bridge} />);
    await screen.findByRole('button', { name: /остановить всё/i });
    expect(document.querySelectorAll('details')).toHaveLength(0);
    for (const name of ['Логи', 'Подключения', 'Лимиты и модели', 'Порядок моделей']) expect(document.querySelector('summary')?.textContent ?? '').not.toContain(name);
    expect(bridge.listLogs).not.toHaveBeenCalled();
  });
});
