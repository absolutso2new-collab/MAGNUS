// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/app/renderer/App.js';
import type { AppState, ChatEvent, ChatMessage, IpcResult, MagnusBridge } from '../../src/app/shared/chat.js';

afterEach(cleanup);

let nextId = 100;
const message = (over: Partial<ChatMessage> = {}): ChatMessage => ({ id: ++nextId, ts: 1, role: 'assistant', text: 'текст', private: false, status: 'ok', ...over });

function fakeBridge(init: { history?: ChatMessage[]; state?: AppState; sendResult?: IpcResult<{ runId: string }>; privateMode?: boolean | Promise<boolean>; saveResult?: IpcResult<Record<string, never>> } = {}) {
  let chatListener: (e: ChatEvent) => void = () => undefined;
  let stateListener: (s: AppState) => void = () => undefined;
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
    sendMessage: vi.fn(async () => init.sendResult ?? ({ ok: true, data: { runId: 'run1' } } as const)),
    stop: vi.fn(async () => ({ ok: true, data: {} }) as const),
    loadHistory: vi.fn(async () => ({ ok: true, data: { messages: init.history ?? [] } }) as const),
    getState: vi.fn(async () => ({ ok: true, data: init.state ?? { phase: 'idle', private: false } }) as const),
    openExternal: vi.fn(async () => ({ ok: true, data: {} }) as const),
    getPrivateMode: vi.fn(async () => ({ ok: true, data: { value: await (init.privateMode ?? false) } }) as const),
    setPrivateMode: vi.fn(async () => init.saveResult ?? ({ ok: true, data: {} } as const)),
    onChatEvent: (l: (e: ChatEvent) => void) => {
      chatListener = l;
      return () => undefined;
    },
    onState: (l: (s: AppState) => void) => {
      stateListener = l;
      return () => undefined;
    },
  };
  return { bridge: bridge as unknown as MagnusBridge & typeof bridge, chat: (e: ChatEvent) => chatListener(e), state: (s: AppState) => stateListener(s) };
}

async function renderApp(init?: Parameters<typeof fakeBridge>[0]) {
  const f = fakeBridge(init);
  render(<App bridge={f.bridge} />);
  await waitFor(() => expect(f.bridge.loadHistory).toHaveBeenCalled());
  await screen.findByRole('textbox');
  return f;
}
const input = () => screen.getByRole('textbox') as HTMLTextAreaElement;
const type = (text: string) => fireEvent.change(input(), { target: { value: text } });
const sendButton = () => screen.getByRole('button', { name: /отправить/i });

describe('history and sending', () => {
  it('shows the saved history at start', async () => {
    await renderApp({ history: [message({ role: 'user', text: 'старый вопрос' }), message({ text: 'старый ответ' })] });
    expect(screen.getByText('старый вопрос')).toBeTruthy();
    expect(screen.getByText('старый ответ')).toBeTruthy();
  });

  it('sends the typed text, clears the field, shows the streamed answer and the model badge', async () => {
    const f = await renderApp();
    type('привет');
    fireEvent.click(sendButton());
    await waitFor(() => expect(f.bridge.sendMessage).toHaveBeenCalledWith({ text: 'привет', private: false }));
    expect(input().value).toBe('');

    f.chat({ type: 'user-message', message: message({ id: 1, role: 'user', text: 'привет' }) });
    f.state({ phase: 'thinking', private: false, runId: 'run1' });
    f.chat({ type: 'delta', runId: 'run1', text: 'Здрав' });
    f.chat({ type: 'delta', runId: 'run1', text: 'ствуй' });
    expect(await screen.findByText('Здравствуй')).toBeTruthy();

    f.chat({ type: 'done', runId: 'run1', message: message({ id: 2, text: 'Здравствуй', provider: 'groq', model: 'gpt-oss-20b' }) });
    f.state({ phase: 'idle', private: false });
    // the model is on the answer card (and, since UI v2, in the badge of the chat header too)
    await waitFor(() => {
      const card = screen.getByText('Здравствуй').closest('article')!;
      expect(within(card).getByText(/groq/i)).toBeTruthy();
      expect(within(card).getByText(/gpt-oss-20b/)).toBeTruthy();
    });
    expect(screen.getByTestId('model-badge').textContent).toBe('groq · gpt-oss-20b');
  });

  it('Enter sends, Shift+Enter does not', async () => {
    const f = await renderApp();
    type('строка');
    fireEvent.keyDown(input(), { key: 'Enter', shiftKey: true });
    expect(f.bridge.sendMessage).not.toHaveBeenCalled();
    fireEvent.keyDown(input(), { key: 'Enter' });
    await waitFor(() => expect(f.bridge.sendMessage).toHaveBeenCalledTimes(1));
  });

  it('an empty message is not sent', async () => {
    const f = await renderApp();
    type('   ');
    expect((sendButton() as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(f.bridge.sendMessage).not.toHaveBeenCalled();
  });

  it('a refused send shows the reason and keeps the text', async () => {
    const f = await renderApp({ sendResult: { ok: false, error: 'Агент ещё работает. Дождитесь ответа или нажмите «Стоп».' } });
    type('мой текст');
    fireEvent.click(sendButton());
    expect(await screen.findByText(/Агент ещё работает/)).toBeTruthy();
    expect(input().value).toBe('мой текст');
    expect(f.bridge.sendMessage).toHaveBeenCalledTimes(1);
  });

  it('technical error codes are shown as plain Russian, never raw', async () => {
    await renderApp({ sendResult: { ok: false, error: 'internal_error' } });
    type('x');
    fireEvent.click(sendButton());
    expect(await screen.findByText(/Внутренняя ошибка/)).toBeTruthy();
    expect(screen.queryByText('internal_error')).toBeNull();
  });
});

describe('state, stop and sending while busy', () => {
  it('shows the phase in words', async () => {
    const f = await renderApp();
    // the chip of the top bar (since UI v2 the status panel says the state too)
    const chip = () => screen.getByTestId('state-chip');
    expect(chip().textContent).toMatch(/Готов/);
    f.state({ phase: 'thinking', private: false, runId: 'r' });
    await waitFor(() => expect(screen.queryByTestId('state-chip')).toBeNull());
    expect(screen.getByTestId('steps-status').textContent).toMatch(/Думаю/);
    f.state({ phase: 'awaiting_approval', private: false, runId: 'r' });
    await waitFor(() => expect(chip().textContent).toMatch(/Ждёт одобрения/));
    f.state({ phase: 'stopped', private: false });
    await waitFor(() => expect(chip().textContent).toMatch(/Остановлено/));
  });

  it('Stop appears only while the agent works and calls stop()', async () => {
    const f = await renderApp();
    expect(screen.queryByRole('button', { name: /стоп/i })).toBeNull();
    f.state({ phase: 'thinking', private: false, runId: 'r' });
    const stop = await screen.findByRole('button', { name: /стоп/i });
    fireEvent.click(stop);
    expect(f.bridge.stop).toHaveBeenCalledTimes(1);
  });

  it('sending is blocked while the agent works or waits for approval', async () => {
    const f = await renderApp();
    type('жду');
    f.state({ phase: 'thinking', private: false, runId: 'r' });
    await waitFor(() => expect((sendButton() as HTMLButtonElement).disabled).toBe(true));
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(f.bridge.sendMessage).not.toHaveBeenCalled();
    f.state({ phase: 'awaiting_approval', private: false, runId: 'r' });
    expect((sendButton() as HTMLButtonElement).disabled).toBe(true);
  });

  it('a stopped answer is marked as stopped', async () => {
    await renderApp({ history: [message({ text: 'половина отв', status: 'stopped' })] });
    expect(screen.getByText(/остановлен/i)).toBeTruthy();
  });

  it('an error answer is marked as an error', async () => {
    await renderApp({ history: [message({ text: 'No provider available', status: 'error' })] });
    expect(screen.getByText(/ошибка/i)).toBeTruthy();
  });
});

describe('private mode', () => {
  // the mode selector under the input: one state for the whole app, the same as the old "Приватно" switch
  const sw = () => screen.getByRole('button', { name: /^Режим:/ }) as HTMLButtonElement;
  const isPrivate = () => sw().getAttribute('aria-label') === 'Режим: Приватно';
  const choose = (name: string) => {
    fireEvent.click(sw());
    fireEvent.click(screen.getByRole('option', { name: new RegExp('^' + name + '(?!номный)') }));
  };

  it('the switch shows the stored state: ON at the first start (the main process answers true)', async () => {
    const f = await renderApp({ privateMode: true });
    await waitFor(() => expect(isPrivate()).toBe(true));
    type('первое');
    fireEvent.click(sendButton());
    await waitFor(() => expect(f.bridge.sendMessage).toHaveBeenCalledWith({ text: 'первое', private: true }));
  });

  it('a stored OFF is shown as OFF and sends private:false', async () => {
    const f = await renderApp({ privateMode: false });
    await waitFor(() => expect(isPrivate()).toBe(false));
    type('обычное');
    fireEvent.click(sendButton());
    await waitFor(() => expect(f.bridge.sendMessage).toHaveBeenCalledWith({ text: 'обычное', private: false }));
  });

  it('sending (and the switch) are blocked until the stored state is loaded', async () => {
    let release: (v: boolean) => void = () => undefined;
    const pending = new Promise<boolean>((resolve) => (release = resolve));
    const f = fakeBridge({ privateMode: pending });
    render(<App bridge={f.bridge} />);
    await screen.findByRole('textbox');
    type('рано');
    expect((sendButton() as HTMLButtonElement).disabled).toBe(true);
    expect(sw().disabled).toBe(true);
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(f.bridge.sendMessage).not.toHaveBeenCalled();
    release(true);
    await waitFor(() => expect((sendButton() as HTMLButtonElement).disabled).toBe(false));
    expect(isPrivate()).toBe(true);
  });

  it('if the stored state cannot be loaded, the switch is ON (the safe side)', async () => {
    const f = fakeBridge();
    f.bridge.getPrivateMode.mockResolvedValueOnce({ ok: false, error: 'internal_error' } as never);
    render(<App bridge={f.bridge} />);
    await waitFor(() => expect(isPrivate()).toBe(true));
    type('x');
    await waitFor(() => expect((sendButton() as HTMLButtonElement).disabled).toBe(false));
  });

  it('toggling saves the new state through the bridge, and it stays for the next messages', async () => {
    const f = await renderApp({ privateMode: false });
    await waitFor(() => expect(sw().disabled).toBe(false));
    choose('Приватно');
    await waitFor(() => expect(f.bridge.setPrivateMode).toHaveBeenCalledWith(true));
    type('тайна');
    fireEvent.click(sendButton());
    await waitFor(() => expect(f.bridge.sendMessage).toHaveBeenCalledWith({ text: 'тайна', private: true }));
    type('ещё');
    fireEvent.click(sendButton());
    await waitFor(() => expect(f.bridge.sendMessage).toHaveBeenLastCalledWith({ text: 'ещё', private: true }));
    choose('Обычный');
    await waitFor(() => expect(f.bridge.setPrivateMode).toHaveBeenLastCalledWith(false));
  });

  it('if saving fails the switch goes back and the reason is shown', async () => {
    const f = await renderApp({ privateMode: true, saveResult: { ok: false, error: 'internal_error' } });
    await waitFor(() => expect(sw().disabled).toBe(false));
    choose('Обычный'); // tries to switch OFF
    expect(await screen.findByText(/Внутренняя ошибка/)).toBeTruthy();
    await waitFor(() => expect(isPrivate()).toBe(true));
    expect(f.bridge.setPrivateMode).toHaveBeenCalledWith(false);
  });

  it('private messages carry a visible marker in words (not only a colour)', async () => {
    await renderApp({ history: [message({ role: 'user', text: 'тайный вопрос', private: true }), message({ text: 'тайный ответ', private: true, provider: 'ollama', model: 'qwen' }), message({ role: 'user', text: 'обычный вопрос' })] });
    const priv = screen.getByText('тайный вопрос').closest('article')!;
    expect(within(priv).getByText(/приватно/i)).toBeTruthy();
    const normal = screen.getByText('обычный вопрос').closest('article')!;
    expect(within(normal).queryByText(/приватно/i)).toBeNull();
    const answer = screen.getByText('тайный ответ').closest('article')!;
    expect(within(answer).getByText(/приватно/i)).toBeTruthy();
  });

  it('the status shows "Приватно" while a private request runs', async () => {
    const f = await renderApp();
    f.state({ phase: 'thinking', private: true, runId: 'r' });
    await waitFor(() => expect(screen.getByTestId('state-chip').textContent).toContain('Приватно'));
    expect(screen.getByTestId('state-chip').textContent).not.toMatch(/Думает/);
    expect(screen.getByTestId('steps-status').textContent).toMatch(/Думаю/);
  });
});

describe('which model answered', () => {
  it('shows skipped models with the reason in words', async () => {
    await renderApp({
      history: [
        message({
          text: 'ответ',
          provider: 'ollama',
          model: 'qwen3.5',
          fallbacks: [
            { provider: 'gemini', reason: 'location' },
            { provider: 'groq', reason: 'rate_limit' },
          ],
        }),
      ],
    });
    const card = screen.getByText('ответ').closest('article')!;
    expect(within(card).getByText(/ollama/i)).toBeTruthy();
    expect(within(card).getByText(/gemini.*регион/i)).toBeTruthy();
    expect(within(card).getByText(/groq.*лимит/i)).toBeTruthy();
  });

  it('a reason with only a status is shown in words, without crashing', async () => {
    await renderApp({ history: [message({ text: 'x', provider: 'groq', fallbacks: [{ provider: 'gemini', reason: 'http_418' }] })] });
    expect(screen.getByText(/gemini.*ответ 418/)).toBeTruthy();
  });
});

describe('model output is untrusted: rendered safely', () => {
  const answer = (text: string) => renderApp({ history: [message({ text })] });

  it('renders markdown', async () => {
    await answer('**жирный** и `код`');
    expect(document.querySelector('strong')?.textContent).toBe('жирный');
    expect(document.querySelector('code')?.textContent).toBe('код');
  });

  it('never creates script, iframe, img or event-handler elements from model text', async () => {
    await answer('<script>window.pwned=1</script><iframe src="https://evil"></iframe><img src=x onerror="window.pwned=1"><div onclick="window.pwned=1">hi</div>');
    expect(document.querySelector('script')).toBeNull();
    expect(document.querySelector('iframe')).toBeNull();
    // the only picture of the page is the logo of the menu (ours, local): none comes from the model text
    expect(Array.from(document.querySelectorAll('img')).filter((i) => !i.classList.contains('sidebar__logo') && !i.classList.contains('topbar__logo'))).toHaveLength(0);
    expect(document.querySelector('[role="log"] img')).toBeNull();
    expect(document.querySelector('[onerror],[onclick]')).toBeNull();
    expect((window as unknown as { pwned?: number }).pwned).toBeUndefined();
  });

  it('remote images are not loaded', async () => {
    await answer('![tracker](https://evil.example/pixel.png)');
    expect(Array.from(document.querySelectorAll('img')).filter((i) => !i.classList.contains('sidebar__logo') && !i.classList.contains('topbar__logo'))).toHaveLength(0);
    expect(document.querySelector('[role="log"] img')).toBeNull();
    expect(document.querySelector('img[src*="evil"]')).toBeNull();
  });

  it('a https link goes through the bridge (main asks the owner), not the browser', async () => {
    const f = await answer('[сайт](https://example.com/page)');
    const link = screen.getByText('сайт');
    const allowed = fireEvent.click(link);
    expect(allowed).toBe(false); // default navigation was prevented
    expect(f.bridge.openExternal).toHaveBeenCalledWith('https://example.com/page');
  });

  it('javascript:, data: and file: links are not links at all', async () => {
    const f = await answer('[a](javascript:alert(1)) [b](data:text/html,x) [c](file:///C:/Windows/win.ini)');
    expect(document.querySelector('a[href^="javascript"], a[href^="data"], a[href^="file"]')).toBeNull();
    fireEvent.click(screen.getByText('a'));
    expect(f.bridge.openExternal).not.toHaveBeenCalled();
  });

  it('an http: (not https) link is not clickable and never reaches the bridge', async () => {
    const f = await answer('[plain](http://example.com/)');
    expect(document.querySelector('a')).toBeNull();
    fireEvent.click(screen.getByText('plain'));
    expect(f.bridge.openExternal).not.toHaveBeenCalled();
  });

  it('a user message is plain text: markdown and html are shown as typed', async () => {
    await renderApp({ history: [message({ role: 'user', text: '**не жирный** <b>тег</b>' })] });
    expect(document.querySelector('strong')).toBeNull();
    expect(document.querySelector('b')).toBeNull();
    expect(screen.getByText('**не жирный** <b>тег</b>')).toBeTruthy();
  });
});

describe('regression: effect cleanups', () => {
  it('unmounting works even if scrollIntoView returns a value (a real browser build crashed with "destroy is not a function")', async () => {
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = vi.fn(() => 'not a cleanup function') as never;
    try {
      const f = fakeBridge({ history: [message({ text: 'x' })] });
      const view = render(<App bridge={f.bridge} />);
      await screen.findByText('x');
      expect(() => view.unmount()).not.toThrow();
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });
});
