// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/app/renderer/App.js';
import type { ChatEvent, ChatMessage, MagnusBridge } from '../../src/app/shared/chat.js';

// UI v2, stage 3: the chat screen shows real data only; the quick actions only put text into the input.

afterEach(cleanup);

let nextId = 0;
const msg = (over: Partial<ChatMessage> = {}): ChatMessage => ({ id: ++nextId, ts: new Date(2026, 9, 28, 16, 42).getTime(), role: 'assistant', text: 'ответ', private: false, status: 'ok', ...over });

function fakeBridge(history: ChatMessage[] = []) {
  let chatListener: (e: ChatEvent) => void = () => undefined;
  const bridge = {
    apiVersion: 9,
    sendMessage: vi.fn(async () => ({ ok: true, data: { runId: 'r1' } })),
    stop: vi.fn(),
    loadHistory: vi.fn(async () => ({ ok: true, data: { messages: history } })),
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
    onChatEvent: (l: (e: ChatEvent) => void) => {
      chatListener = l;
      return () => undefined;
    },
    onState: () => () => undefined,
  };
  return { bridge: bridge as unknown as MagnusBridge & typeof bridge, chat: (e: ChatEvent) => act(() => chatListener(e)) };
}
async function renderChat(history: ChatMessage[] = []) {
  const f = fakeBridge(history);
  render(<App bridge={f.bridge} />);
  await waitFor(() => expect(f.bridge.loadHistory).toHaveBeenCalled());
  await screen.findByRole('textbox');
  return f;
}
const input = () => screen.getByRole('textbox') as HTMLTextAreaElement;
const badge = () => screen.getByTestId('model-badge').textContent;

describe('the model badge shows the model that really answered', () => {
  it('says "нет данных" while no answer has a model (an empty chat, or only your own messages)', async () => {
    await renderChat([msg({ role: 'user', text: 'привет' })]);
    expect(badge()).toMatch(/нет данных/);
    expect(badge()).not.toMatch(/GPT/i);
  });
  it('shows provider and model of the last answer', async () => {
    await renderChat([msg({ provider: 'groq', model: 'openai/gpt-oss-20b' }), msg({ role: 'user', text: 'ещё' }), msg({ provider: 'gemini', model: 'gemini-flash-lite-latest' })]);
    await waitFor(() => expect(badge()).toBe('gemini · gemini-flash-lite-latest'));
  });
  it('an answer that failed (no provider) does not erase the last known model', async () => {
    await renderChat([msg({ provider: 'gemini', model: 'gemini-flash-lite-latest' }), msg({ status: 'error', text: 'Ошибка' })]);
    await waitFor(() => expect(badge()).toBe('gemini · gemini-flash-lite-latest'));
  });
  it('a provider without a model shows the provider alone', async () => {
    await renderChat([msg({ provider: 'ollama' })]);
    await waitFor(() => expect(badge()).toBe('ollama'));
  });
  it('follows a new answer that arrives while the screen is open', async () => {
    const f = await renderChat([msg({ provider: 'groq', model: 'a' })]);
    await waitFor(() => expect(badge()).toBe('groq · a'));
    f.chat({ type: 'done', runId: 'r2', message: msg({ provider: 'ollama', model: 'qwen' }) });
    expect(badge()).toBe('ollama · qwen');
  });
  it('system notices never count as the model', async () => {
    await renderChat([msg({ role: 'system', text: 'запрос закрыт', provider: 'gemini', model: 'x' })]);
    expect(badge()).toMatch(/нет данных/);
  });
});

describe('messages', () => {
  it('shows the time of a saved message', async () => {
    await renderChat([msg({ role: 'user', text: 'привет' })]);
    const t = (await screen.findByText('привет')).closest('article')!.querySelector('time');
    expect(t?.textContent).toMatch(/^\d\d:\d\d$/);
  });
  it('the answer that is still being written has no time (it has none yet)', async () => {
    const f = await renderChat();
    f.chat({ type: 'delta', runId: 'r1', text: 'пишу' });
    const t = (await screen.findByText('пишу')).closest('article')!.querySelector('time');
    expect(t).toBeNull();
  });
});

describe('the examples of the empty chat only put text into the input', () => {
  const names = ['Посмотреть файлы', 'Прочитать файл', 'Создать файл', 'Написать код'];
  const example = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name}`) });
  it('has exactly four, and none of them is a search on the internet', async () => {
    await renderChat();
    const grid = screen.getByTestId('empty-chat');
    expect(Array.from(grid.querySelectorAll('.empty__cardtitle')).map((b) => b.textContent)).toEqual(names);
    expect(screen.queryByText(/интернет/i)).toBeNull();
  });
  it('are gone once the chat has messages: there is no row of quick buttons over the input', async () => {
    await renderChat([msg({ role: 'user', text: 'привет' })]);
    expect(screen.queryByTestId('empty-chat')).toBeNull();
    expect(screen.queryByRole('group', { name: 'Быстрые действия' })).toBeNull();
    for (const n of names) expect(screen.queryByRole('button', { name: new RegExp(`^${n}`) })).toBeNull();
  });
  it.each(names)('"%s" fills the input, focuses it and sends nothing', async (name) => {
    const f = await renderChat();
    fireEvent.click(example(name));
    expect(input().value.length).toBeGreaterThan(5);
    expect(document.activeElement).toBe(input());
    expect(f.bridge.sendMessage).not.toHaveBeenCalled();
  });
  it('keeps what you already wrote and adds the text on a new line', async () => {
    await renderChat();
    fireEvent.change(input(), { target: { value: 'моё начало' } });
    fireEvent.click(example('Прочитать файл'));
    expect(input().value.startsWith('моё начало\n')).toBe(true);
    expect(input().value.length).toBeGreaterThan('моё начало\n'.length + 5);
  });
  it('does not send even when the text is complete: sending stays a click on "Отправить" or Enter', async () => {
    const f = await renderChat();
    fireEvent.click(example('Посмотреть файлы'));
    await new Promise((r) => setTimeout(r, 20));
    expect(f.bridge.sendMessage).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /^Отправить/ }));
    await waitFor(() => expect(f.bridge.sendMessage).toHaveBeenCalledTimes(1));
  });
});

describe('what is not built stays out of the input', () => {
  it('no attach, image or globe buttons and no "Привязано" checkbox', async () => {
    await renderChat();
    expect(screen.queryByRole('button', { name: /прикреп|изображен|картинк|глобус|интернет/i })).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByText(/привязано/i)).toBeNull();
  });
});
