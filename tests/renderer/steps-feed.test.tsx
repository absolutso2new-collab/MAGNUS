// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/app/renderer/App.js';
import { StepsFeed, StepsSummary } from '../../src/app/renderer/components/StepsFeed.js';
import type { AppState, ChatEvent, ChatMessage, MagnusBridge } from '../../src/app/shared/chat.js';

afterEach(cleanup);

function fakeBridge() {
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
    sendMessage: vi.fn(async () => ({ ok: true, data: { runId: 'run1' } }) as const),
    stop: vi.fn(async () => ({ ok: true, data: {} }) as const),
    loadHistory: vi.fn(async () => ({ ok: true, data: { messages: [] } }) as const),
    getState: vi.fn(async () => ({ ok: true, data: { phase: 'idle', private: false } }) as const),
    openExternal: vi.fn(async () => ({ ok: true, data: {} }) as const),
    getPrivateMode: vi.fn(async () => ({ ok: true, data: { value: false } }) as const),
    setPrivateMode: vi.fn(async () => ({ ok: true, data: {} }) as const),
    onChatEvent: (l: (e: ChatEvent) => void) => {
      chatListener = l;
      return () => undefined;
    },
    onState: (l: (s: AppState) => void) => {
      stateListener = l;
      return () => undefined;
    },
  };
  return {
    bridge: bridge as unknown as MagnusBridge & typeof bridge,
    chat: (e: ChatEvent) => act(() => chatListener(e)),
    state: (s: AppState) => act(() => stateListener(s)),
  };
}

async function renderApp() {
  const f = fakeBridge();
  render(<App bridge={f.bridge} />);
  await waitFor(() => expect(f.bridge.loadHistory).toHaveBeenCalled());
  await screen.findByRole('textbox');
  return f;
}

const running: AppState = { phase: 'thinking', private: false, runId: 'r1' };
const call = (tool: string, id: string, argsSummary = ''): ChatEvent => ({ type: 'tool', runId: 'r1', tool, state: 'call', toolCallId: id, ...(argsSummary ? { argsSummary } : {}) });
const result = (tool: string, id: string, preview = ''): ChatEvent => ({ type: 'tool', runId: 'r1', tool, state: 'result', toolCallId: id, ...(preview ? { preview } : {}) });
const answer = (over: Partial<ChatMessage> = {}): ChatMessage => ({ id: 500, ts: 1, role: 'assistant', text: 'Готово', private: false, status: 'ok', ...over });

describe('the live feed of steps', () => {
  it('while a task runs: one status line and ONE Stop button, none in the input', async () => {
    const f = await renderApp();
    await f.state(running);
    expect(screen.getByTestId('steps-status').textContent).toContain('Думаю');
    expect(screen.getAllByRole('button', { name: /^стоп$/i })).toHaveLength(1);
    expect(within(screen.getByTestId('composer')).queryByRole('button', { name: /стоп/i })).toBeNull();
    expect(document.body.textContent).not.toContain('Магнус думает');
    fireEvent.click(screen.getByRole('button', { name: /^стоп$/i }));
    await waitFor(() => expect(f.bridge.stop).toHaveBeenCalledTimes(1));
  });

  it('the status line names the current action', async () => {
    const f = await renderApp();
    await f.state(running);
    await f.chat(call('read_file', 'a', 'notes.txt'));
    expect(screen.getByTestId('steps-status').textContent).toContain('Читаю notes.txt…');
    await f.chat(result('read_file', 'a', 'hello'));
    await f.chat(call('browser_search', 'b', '«vitest»'));
    expect(screen.getByTestId('steps-status').textContent).toContain('Ищу в интернете…');
    await f.chat(result('browser_search', 'b'));
    expect(screen.getByTestId('steps-status').textContent).toContain('Думаю');
  });

  it('the list opens on click: icon, tool, short arguments, short result, time, state, in the order of the calls', async () => {
    const f = await renderApp();
    await f.state(running);
    await f.chat(call('list_dir', 'a', 'D:\\'));
    await f.chat(result('list_dir', 'a', '12 файлов'));
    await f.chat(call('read_file', 'b', 'notes.txt'));
    expect(screen.queryByTestId('steps-list')).toBeNull();
    const toggle = screen.getByRole('button', { name: /Шаги: 2/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const rows = screen.getAllByTestId('step');
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain('Просмотр папки');
    expect(rows[0]!.textContent).toContain('D:\\');
    expect(rows[0]!.textContent).toContain('12 файлов');
    expect(rows[0]!.textContent).toContain('ок');
    expect(rows[1]!.textContent).toContain('Чтение файла');
    expect(rows[1]!.textContent).toContain('выполняется');
    expect(rows[0]!.compareDocumentPosition(rows[1]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('an error is visible: a red state, the reason as an alert, a count in the header', async () => {
    const f = await renderApp();
    await f.state(running);
    await f.chat(call('read_file', 'a', 'x.txt'));
    await f.chat({ type: 'tool', runId: 'r1', tool: 'read_file', state: 'error', toolCallId: 'a', preview: 'Нет доступа к этому пути' });
    expect(screen.getByRole('button', { name: /ошибок: 1/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Шаги/ }));
    expect(within(screen.getByTestId('step')).getByRole('alert').textContent).toContain('Нет доступа');
    expect(screen.getByTestId('step').textContent).toContain('ошибка');
  });

  it('a step that waits for the owner says so', async () => {
    const f = await renderApp();
    await f.state(running);
    await f.chat(call('write_file', 'w', 'a.txt · 5 симв.'));
    await f.chat({ type: 'tool', runId: 'r1', tool: 'write_file', state: 'waiting', toolCallId: 'w' });
    await f.state({ phase: 'awaiting_approval', private: false, runId: 'r1' });
    expect(screen.getByTestId('steps-status').textContent).toMatch(/решени|одобрен/i);
    fireEvent.click(screen.getByRole('button', { name: /Шаги/ }));
    expect(screen.getByTestId('step').textContent).toContain('ждёт одобрения');
  });

  it('a short remark of the model before a step goes into the list, the answer stays clean', async () => {
    const f = await renderApp();
    await f.state(running);
    await f.chat({ type: 'delta', runId: 'r1', text: 'Сначала посмотрю файл.' });
    await f.chat(call('read_file', 'a', 'notes.txt'));
    fireEvent.click(screen.getByRole('button', { name: /Шаги/ }));
    expect(screen.getByTestId('step-comment').textContent).toBe('Сначала посмотрю файл.');
  });

  it('when the run is done the feed goes and the answer carries one collapsed line', async () => {
    const f = await renderApp();
    await f.state(running);
    await f.chat(call('read_file', 'a', 'notes.txt'));
    await f.chat(result('read_file', 'a'));
    await f.chat({
      type: 'done',
      runId: 'r1',
      message: answer({ tools: [{ tool: 'read_file', status: 'ok', args: 'notes.txt', preview: 'hi', ms: 40 }] }),
    });
    await f.state({ phase: 'idle', private: false });
    expect(screen.queryByTestId('steps-feed')).toBeNull();
    expect(screen.getByTestId('steps-summary').textContent).toBe('Прочитал 1 файл');
    expect(screen.queryByTestId('steps-list')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Прочитал 1 файл/ }));
    expect(screen.getByTestId('step').textContent).toContain('notes.txt');
    expect(screen.getByTestId('step').textContent).toContain('40 мс');
  });

  it('"Новый диалог" clears the feed', async () => {
    const f = await renderApp();
    await f.state(running);
    await f.chat(call('read_file', 'a', 'notes.txt'));
    await f.chat({ type: 'dialog-reset' });
    expect(screen.getByTestId('steps-status').textContent).toContain('Думаю');
    expect(screen.queryByRole('button', { name: /Шаги/ })).toBeNull();
  });
});

describe('the pieces by themselves', () => {
  const steps = [
    { id: 'a', tool: 'read_file', status: 'ok' as const, args: 'a.txt', startedAt: 0, ms: 1500 },
    { id: 'b', tool: 'read_file', status: 'ok' as const, args: 'b.txt', startedAt: 0 },
    { id: 'c', tool: 'mcp_act', status: 'ok' as const, args: '', startedAt: 0 },
  ];

  it('the toggle is a real button with aria-expanded and aria-controls, reachable with the keyboard', () => {
    render(<StepsFeed steps={steps} comments={[]} phase="thinking" onStop={() => undefined} />);
    const toggle = screen.getByRole('button', { name: /Шаги: 3/ });
    expect(toggle.tagName).toBe('BUTTON');
    expect(toggle.getAttribute('aria-controls')).toBeTruthy();
    toggle.focus();
    expect(document.activeElement).toBe(toggle);
    fireEvent.click(toggle);
    expect(document.getElementById(toggle.getAttribute('aria-controls')!)).not.toBeNull();
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
  });

  it('time is shown in seconds above a second', () => {
    render(<StepsSummary tools={[{ tool: 'read_file', status: 'ok', ms: 1500 }]} />);
    fireEvent.click(screen.getByRole('button'));
    expect(screen.getByTestId('step').textContent).toContain('1,5 с');
  });

  it('a stored answer with errors is marked, and the line counts them', () => {
    render(<StepsSummary tools={[{ tool: 'read_file', status: 'ok' }, { tool: 'read_file', status: 'error', preview: 'нет' }]} />);
    expect(screen.getByTestId('steps-summary').textContent).toBe('Прочитал 2 файла, ошибок: 1');
    expect(screen.getByTestId('tools-note').className).toContain('has-error');
  });

  it('the page text of a step is plain text, never markup', () => {
    render(<StepsSummary tools={[{ tool: 'browser_read', status: 'ok', preview: '<img src=x onerror=alert(1)>' }]} />);
    fireEvent.click(screen.getByRole('button'));
    expect(document.querySelector('img')).toBeNull();
    expect(screen.getByTestId('step').textContent).toContain('<img');
  });

  it('there is no motion code of its own: the chevron turns by a class, so "less motion" turns it off', () => {
    const { container } = render(<StepsSummary tools={[{ tool: 'read_file', status: 'ok' }]} />);
    expect(container.querySelector('[style]')).toBeNull();
  });
});
