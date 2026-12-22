// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/app/renderer/App.js';
import type { AppState, ChatEvent, ChatMessage, MagnusBridge } from '../../src/app/shared/chat.js';

afterEach(cleanup);

const msg = (over: Partial<ChatMessage> = {}): ChatMessage => ({ id: 1, ts: 1, role: 'assistant', text: 'текст', private: false, status: 'ok', ...over });

function fakeBridge(history: ChatMessage[] = []) {
  let chatListener: (e: ChatEvent) => void = () => undefined;
  let stateListener: (s: AppState) => void = () => undefined;
  const ok = { ok: true, data: {} } as const;
  const bridge = {
    apiVersion: 5,
    getPermissions: vi.fn(async () => ({ ok: true, data: { read: { value: true, locked: false }, write: { value: false, locked: false }, cloud: { value: true, locked: false } } }) as const),
    setPermission: vi.fn(async () => ({ ok: true, data: {} }) as const),
    getLimits: vi.fn(async () => ({ ok: true, data: { ceiling: {}, current: {}, providers: [] } }) as never),
    setLimits: vi.fn(async () => ({ ok: true, data: {} }) as const),
    onLimits: () => () => undefined,
    getKillState: vi.fn(async () => ({ ok: true, data: { stopped: false, hotkey: 'registered' } }) as const),
    killSwitch: vi.fn(async () => ({ ok: true, data: {} }) as const),
    resumeAfterKill: vi.fn(async () => ({ ok: true, data: {} }) as const),
    retryKillHotkey: vi.fn(async () => ({ ok: true, data: {} }) as const),
    continueWithoutKillHotkey: vi.fn(async () => ({ ok: true, data: {} }) as const),
    onKillState: () => () => undefined,
    onPermissions: () => () => undefined,
    sendMessage: vi.fn(async () => ({ ok: true, data: { runId: 'r' } }) as const),
    stop: vi.fn(async () => ok),
    loadHistory: vi.fn(async () => ({ ok: true, data: { messages: history } }) as const),
    getState: vi.fn(async () => ({ ok: true, data: { phase: 'idle', private: false } }) as const),
    openExternal: vi.fn(async () => ok),
    showApprovals: vi.fn(async () => ok),
    getPrivateMode: vi.fn(async () => ({ ok: true, data: { value: false } }) as const),
    setPrivateMode: vi.fn(async () => ok),
    onChatEvent: (l: (e: ChatEvent) => void) => ((chatListener = l), () => undefined),
    onState: (l: (s: AppState) => void) => ((stateListener = l), () => undefined),
  };
  return { bridge: bridge as unknown as MagnusBridge & typeof bridge, chat: (e: ChatEvent) => act(() => chatListener(e)), state: (s: AppState) => act(() => stateListener(s)) };
}

async function renderApp(history: ChatMessage[] = []) {
  const f = fakeBridge(history);
  render(<App bridge={f.bridge} />);
  await screen.findByRole('textbox');
  await waitFor(() => expect(f.bridge.loadHistory).toHaveBeenCalled());
  return f;
}

describe('notices from the app', () => {
  it('a saved notice is shown as a plain note, without a model badge and not as a chat bubble of the user or the model', async () => {
    await renderApp([msg({ role: 'system', text: 'Запрос на запись файла «a.txt» отклонён: вы не ответили за 5 минут. Действие не выполнено.' })]);
    const note = (await screen.findByText(/не ответили за 5 минут/)).closest('article')!;
    expect(note.className).toContain('msg--system');
    expect(note.className).not.toContain('msg--assistant');
    expect(note.className).not.toContain('msg--user');
    expect(note.textContent).not.toMatch(/ollama|gemini|groq/i);
  });

  it('a live notice appears at once', async () => {
    const f = await renderApp();
    f.chat({ type: 'notice', message: msg({ id: 9, role: 'system', text: 'Аварийная остановка: запрос отклонён. Действие не выполнено.' }) });
    expect(await screen.findByText(/Аварийная остановка/)).toBeTruthy();
  });

  it('a notice of a private task keeps the private marker in words', async () => {
    await renderApp([msg({ role: 'system', private: true, text: 'Приложение было перезапущено. Действие не выполнено.' })]);
    const note = (await screen.findByText(/перезапущено/)).closest('article')!;
    expect(note.textContent).toMatch(/приватно/i);
  });

  it('notice text is plain text (no markup)', async () => {
    await renderApp([msg({ role: 'system', text: '<b>жирный</b> **звёзды**' })]);
    expect(document.querySelector('b')).toBeNull();
    expect(document.querySelector('strong')).toBeNull();
    expect(screen.getByText('<b>жирный</b> **звёзды**')).toBeTruthy();
  });
});

describe('waiting for the owner', () => {
  it('says that the decision is in the approval window and has a button to bring it forward', async () => {
    const f = await renderApp();
    f.state({ phase: 'awaiting_approval', private: false, runId: 'r' });
    expect(await screen.findByText(/ждёт вашего решения в окне одобрения/i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /показать окно одобрения/i }));
    expect(f.bridge.showApprovals).toHaveBeenCalledTimes(1);
  });

  it('the banner is only there while a request waits', async () => {
    const f = await renderApp();
    expect(screen.queryByText(/ждёт вашего решения/i)).toBeNull();
    f.state({ phase: 'awaiting_approval', private: false, runId: 'r' });
    await screen.findByText(/ждёт вашего решения/i);
    f.state({ phase: 'thinking', private: false, runId: 'r' });
    await waitFor(() => expect(screen.queryByText(/ждёт вашего решения/i)).toBeNull());
  });

  it('the chat itself has no Allow or Decline buttons (decisions are only possible in the approval window)', async () => {
    const f = await renderApp();
    f.state({ phase: 'awaiting_approval', private: false, runId: 'r' });
    await screen.findByText(/ждёт вашего решения/i);
    expect(screen.queryByRole('button', { name: /^разрешить/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /^отклонить/i })).toBeNull();
  });
});
