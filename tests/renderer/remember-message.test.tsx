// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/app/renderer/App.js';
import type { MagnusBridge } from '../../src/app/shared/chat.js';

// M4 in the window: "Запомнить" only under the owner's own, non-private messages; the text is shown and editable; nothing is stored without the click.

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const msg = (over: Record<string, unknown>) => ({ ts: 1, role: 'user', text: 't', private: false, status: 'ok', ...over });
const HISTORY = [
  msg({ id: 1, text: 'Я люблю короткие ответы.' }),
  msg({ id: 2, role: 'assistant', text: 'Хорошо, буду краток.', provider: 'ollama', model: 'm' }),
  msg({ id: 3, text: 'ТАЙНЫЙ вопрос', private: true }),
  msg({ id: 4, role: 'assistant', text: 'ТАЙНЫЙ ответ', private: true, provider: 'ollama', model: 'm' }),
  msg({ id: 5, role: 'system', text: 'Уведомление приложения' }),
];

function fakeBridge(remember?: unknown) {
  const bridge = {
    apiVersion: 11,
    sendMessage: vi.fn(async () => ({ ok: true, data: { runId: 'r1' } })),
    stop: vi.fn(),
    loadHistory: vi.fn(async () => ({ ok: true, data: { messages: HISTORY } })),
    newDialog: vi.fn(),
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
    onChatEvent: () => () => undefined,
    onState: () => () => undefined,
    getMemory: vi.fn(async () => ({ ok: true, data: { entries: [], count: 0, maxEntries: 100, maxText: 500, chars: 0 } })),
    rememberMessage: vi.fn(async () => remember ?? { ok: true, data: { entries: [], count: 1, maxEntries: 100, maxText: 500, chars: 10 } }),
  };
  return bridge as unknown as MagnusBridge & typeof bridge;
}

async function renderChat(remember?: unknown) {
  const bridge = fakeBridge(remember);
  render(<App bridge={bridge} />);
  await screen.findByText('Я люблю короткие ответы.');
  return bridge;
}
const rememberButtons = () => screen.queryAllByRole('button', { name: 'Запомнить' });

describe('where the button is', () => {
  it('only under the owner\'s own message that is not private: not under answers, private messages or notices', async () => {
    await renderChat();
    expect(rememberButtons()).toHaveLength(1);
    expect(rememberButtons()[0]!.closest('article')!.textContent).toContain('Я люблю короткие ответы.');
    for (const text of ['Хорошо, буду краток.', 'ТАЙНЫЙ вопрос', 'ТАЙНЫЙ ответ']) {
      expect(within(screen.getByText(text).closest('article') as HTMLElement).queryByRole('button', { name: 'Запомнить' }), text).toBeNull();
    }
  });

  it('has a hint that says the owner sees and confirms the text', async () => {
    await renderChat();
    expect(rememberButtons()[0]!.getAttribute('title')).toMatch(/Вы увидите текст и подтвердите/);
  });
});

describe('saving', () => {
  it('opening only shows the text that would be stored; nothing is sent until "Сохранить в память"', async () => {
    const bridge = await renderChat();
    fireEvent.click(rememberButtons()[0]!);
    const box = screen.getByTestId('remember-box');
    expect((within(box).getByRole('textbox') as HTMLTextAreaElement).value).toBe('Я люблю короткие ответы.');
    expect(box.textContent).toMatch(/ровно этот текст/);
    expect(bridge.rememberMessage).not.toHaveBeenCalled();
  });

  it('sends the id of the message, the text the owner confirmed (edited) and the cloud flag (off)', async () => {
    const bridge = await renderChat();
    fireEvent.click(rememberButtons()[0]!);
    fireEvent.change(screen.getByRole('textbox', { name: 'Текст заметки из сообщения' }), { target: { value: 'короткие ответы' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить в память' }));
    await waitFor(() => expect(bridge.rememberMessage).toHaveBeenCalledWith({ messageId: 1, text: 'короткие ответы', cloudOk: false }));
    expect(await screen.findByText('Сохранено в память')).toBeTruthy();
    expect(rememberButtons()).toHaveLength(0);
  });

  it('the cloud switch is off by default and is sent as chosen', async () => {
    const bridge = await renderChat();
    fireEvent.click(rememberButtons()[0]!);
    const sw = screen.getByRole('switch', { name: 'Видна облаку: заметка из сообщения' });
    expect(sw.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(sw);
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить в память' }));
    await waitFor(() => expect(bridge.rememberMessage).toHaveBeenCalledWith({ messageId: 1, text: 'Я люблю короткие ответы.', cloudOk: true }));
  });

  it('"Отмена" stores nothing and closes the box', async () => {
    const bridge = await renderChat();
    fireEvent.click(rememberButtons()[0]!);
    fireEvent.click(screen.getByRole('button', { name: 'Отмена' }));
    expect(screen.queryByTestId('remember-box')).toBeNull();
    expect(bridge.rememberMessage).not.toHaveBeenCalled();
    expect(rememberButtons()).toHaveLength(1);
  });

  it('a refusal of main (a key-like text, the stopped app, a private message) is shown in words and the box stays open', async () => {
    const bridge = await renderChat({ ok: false, error: 'Похоже на ключ, токен или пароль. Такое в память не сохраняется' });
    fireEvent.click(rememberButtons()[0]!);
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить в память' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/ключ, токен или пароль/);
    expect(screen.getByTestId('remember-box')).toBeTruthy();
    expect(bridge.rememberMessage).toHaveBeenCalledTimes(1);
  });

  it('a blank text cannot be sent; the field takes at most 500 characters', async () => {
    const bridge = await renderChat();
    fireEvent.click(rememberButtons()[0]!);
    const box = screen.getByRole('textbox', { name: 'Текст заметки из сообщения' }) as HTMLTextAreaElement;
    expect(box.maxLength).toBe(500);
    fireEvent.change(box, { target: { value: '   ' } });
    const save = screen.getByRole('button', { name: 'Сохранить в память' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.click(save);
    expect(bridge.rememberMessage).not.toHaveBeenCalled();
  });
});

describe('while a request runs', () => {
  it('the button is hidden (the running request may still mark the question private) and comes back when it is over', async () => {
    const bridge = fakeBridge();
    let setState: (s: { phase: string; private: boolean }) => void = () => undefined;
    (bridge as unknown as { onState: (l: (s: { phase: string; private: boolean }) => void) => () => void }).onState = (l) => {
      setState = l;
      return () => undefined;
    };
    render(<App bridge={bridge} />);
    await screen.findByText('Я люблю короткие ответы.');
    expect(rememberButtons()).toHaveLength(1);
    act(() => setState({ phase: 'thinking', private: false }));
    expect(rememberButtons()).toHaveLength(0);
    act(() => setState({ phase: 'idle', private: false }));
    expect(rememberButtons()).toHaveLength(1);
  });
});
