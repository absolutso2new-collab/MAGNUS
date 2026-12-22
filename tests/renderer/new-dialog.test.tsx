// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/app/renderer/App.js';
import type { AppState, ChatEvent, MagnusBridge } from '../../src/app/shared/chat.js';

// N1 in the window: the button, its states, what the window does on the reset event.

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const message = (over: Record<string, unknown> = {}) => ({ id: 1, ts: 1, role: 'user', text: 'старый вопрос', private: false, status: 'ok', ...over });

function fakeBridge(opts: { history?: unknown[]; newDialog?: unknown; phase?: AppState['phase'] } = {}) {
  let chatListener: (e: ChatEvent) => void = () => undefined;
  let stateListener: (s: AppState) => void = () => undefined;
  const bridge = {
    apiVersion: 11,
    sendMessage: vi.fn(async () => ({ ok: true, data: { runId: 'r1' } })),
    stop: vi.fn(),
    loadHistory: vi.fn(async () => ({ ok: true, data: { messages: opts.history ?? [message()] } })),
    newDialog: vi.fn(async () => opts.newDialog ?? { ok: true, data: {} }),
    getState: vi.fn(async () => ({ ok: true, data: { phase: opts.phase ?? 'idle', private: false } })),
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
    getConnections: vi.fn(async () => ({ ok: true, data: { apply: 'none', rows: [] } })),
    onConnections: () => () => undefined,
    getMemory: vi.fn(async () => ({ ok: true, data: { entries: [], count: 0, maxEntries: 100, maxText: 500, chars: 0 } })),
    onChatEvent: (l: (e: ChatEvent) => void) => {
      chatListener = l;
      return () => undefined;
    },
    onState: (l: (s: AppState) => void) => {
      stateListener = l;
      return () => undefined;
    },
  };
  return { bridge: bridge as unknown as MagnusBridge & typeof bridge, chatEvent: (e: ChatEvent) => act(() => chatListener(e)), state: (s: AppState) => act(() => stateListener(s)) };
}

async function renderShell(opts?: Parameters<typeof fakeBridge>[0]) {
  const f = fakeBridge(opts);
  render(<App bridge={f.bridge} />);
  await screen.findByRole('button', { name: /^■ Остановить всё$/ });
  await waitFor(() => expect(f.bridge.loadHistory).toHaveBeenCalled());
  return f;
}
const button = () => screen.queryByRole('button', { name: 'Новый диалог' }) as HTMLButtonElement | null;

describe('the button "Новый диалог"', () => {
  it('is in the chat header once there is something to clear, and calls the bridge once per click', async () => {
    const f = await renderShell();
    await screen.findByText('старый вопрос');
    expect(button()).not.toBeNull();
    expect(button()!.closest('.topbar')).not.toBeNull(); // the button is in the top bar
    fireEvent.click(button()!);
    await waitFor(() => expect(f.bridge.newDialog).toHaveBeenCalledTimes(1));
  });

  it('is not shown in an empty chat (the title already says "Новый диалог")', async () => {
    await renderShell({ history: [] });
    await waitFor(() => expect(document.querySelector('.topbar__title')?.textContent).toBe('Новый диалог'));
    expect(button()).toBeNull();
  });

  it('is disabled while a request runs, while it waits for approval and while the app is stopped', async () => {
    const f = await renderShell();
    await screen.findByText('старый вопрос');
    for (const phase of ['thinking', 'awaiting_approval', 'stopped'] as const) {
      await f.state({ phase, private: false });
      expect(button()!.disabled, phase).toBe(true);
      fireEvent.click(button()!);
    }
    expect(f.bridge.newDialog).not.toHaveBeenCalled();
    await f.state({ phase: 'idle', private: false });
    expect(button()!.disabled).toBe(false);
  });

  it('has a hint that says nothing is deleted and that memory and settings stay', async () => {
    await renderShell();
    await screen.findByText('старый вопрос');
    const hint = button()!.getAttribute('title') ?? '';
    expect(hint).toMatch(/остаются в базе/);
    expect(hint).toMatch(/Память и настройки не меняются/);
  });

  it('shows the reason when main refuses, and keeps the messages', async () => {
    await renderShell({ newDialog: { ok: false, error: 'Агент ещё работает. Дождитесь ответа или нажмите «Стоп».' } });
    await screen.findByText('старый вопрос');
    fireEvent.click(button()!);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText(/Агент ещё работает/)).toBeTruthy();
    expect(screen.getByText('старый вопрос')).toBeTruthy();
  });
});

describe('the reset event', () => {
  it('clears the messages, the answer that streams and the usage line, and shows the empty chat with its examples', async () => {
    const f = await renderShell();
    await screen.findByText('старый вопрос');
    await f.chatEvent({ type: 'delta', runId: 'r9', text: 'часть ответа' });
    await f.chatEvent({ type: 'usage', runId: 'r9', steps: 1, tokens: 10, elapsedMs: 100 });
    await f.chatEvent({ type: 'dialog-reset' });
    expect(screen.queryByText('старый вопрос')).toBeNull();
    expect(screen.queryByText('часть ответа')).toBeNull();
    expect(screen.queryByTestId('usage')).toBeNull();
    expect(screen.getByTestId('empty-chat')).toBeTruthy();
    expect(document.querySelector('.topbar__title')?.textContent).toBe('Новый диалог');
    expect(button()).toBeNull();
  });

  it('does not touch the mode, the permissions or the text typed in the input', async () => {
    const f = await renderShell();
    await screen.findByText('старый вопрос');
    fireEvent.change(screen.getByRole('textbox', { name: 'Сообщение' }), { target: { value: 'черновик' } });
    await f.chatEvent({ type: 'dialog-reset' });
    expect((screen.getByRole('textbox', { name: 'Сообщение' }) as HTMLTextAreaElement).value).toBe('черновик');
    expect(f.bridge.setPrivateMode).not.toHaveBeenCalled();
    expect(f.bridge.setPermission).not.toHaveBeenCalled();
  });

  it('a new message after the reset is shown again', async () => {
    const f = await renderShell();
    await screen.findByText('старый вопрос');
    await f.chatEvent({ type: 'dialog-reset' });
    await f.chatEvent({ type: 'user-message', message: message({ id: 5, text: 'новая тема' }) as never });
    expect(await screen.findByText('новая тема')).toBeTruthy();
    expect(screen.queryByTestId('empty-chat')).toBeNull();
  });
});
