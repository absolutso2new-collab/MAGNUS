import { describe, expect, it } from 'vitest';
import { findWindows, nameAliases } from '../src/app/main/computer/window-match.js';
import { noteRequest, quickRunDone } from '../src/mastra/quick-stop.js';

const W = (hwnd: number, title: string, process: string) => ({ hwnd, title, process });
const LIST = [W(1, 'Отсчёт до дня рождения @ w3ritt (1042790)', 'AyuGram.exe'), W(2, 'Диспетчер задач', 'Taskmgr.exe')];

describe('"аурограм" is AyuGram', () => {
  it('the name the owner says finds the window of AyuGram', () => {
    for (const q of ['аурограм', 'Aurogram', 'аюграм', 'AyuGram', 'ayugram.exe']) expect(findWindows(LIST, q).map((w) => w.hwnd), q).toEqual([1]);
    expect(nameAliases('аурограм')).toEqual(['ayugram']);
    expect(nameAliases('хром')).toEqual([]);
  });
});

const call = (toolName: string, id = 'c1') => ({ toolName, toolCallId: id, input: { name: 'x' } });
const done = (toolName: string, id = 'c1') => ({ toolName, toolCallId: id, output: { ok: true, text: 'Уже запущено.' } });
const step = (tool: string) => [{ toolCalls: [call(tool)], toolResults: [done(tool)] }];

describe('opening a program is not the end when the owner asked for more', () => {
  it('"open and write" goes on after open_app, plain "open" still ends the run', () => {
    noteRequest('открой аурограм разверни и напиши любимой что я её люблю');
    expect(quickRunDone(step('open_app'))).toBe(false);
    expect(quickRunDone(step('open_url'))).toBe(false);
    noteRequest('открой аурограм');
    expect(quickRunDone(step('open_app'))).toBe(true);
  });

  it('a message sent by telegram_send is the end even when the request had both parts', () => {
    noteRequest('открой аурограм и напиши любимой что я её люблю');
    expect(quickRunDone(step('telegram_send'))).toBe(true);
  });

  it('a request with no text (older callers) keeps the old rule', () => {
    noteRequest('');
    expect(quickRunDone(step('open_app'))).toBe(true);
  });
});

import { createQuickActions, type QuickDeps } from '../src/app/main/computer/quick-actions.js';

describe('open_app on a running messenger', () => {
  it('finds AyuGram by the name "аурограм" and reminds the model that telegram_send writes to the chat', async () => {
    const trace: string[] = [];
    const deps: QuickDeps = {
      apps: () => [],
      rediscover: async () => undefined,
      spawn: () => 1,
      openExternal: async () => undefined,
      openPath: async () => '',
      pathAllowed: () => true,
      windows: async () => [{ hwnd: 4, title: 'Отсчёт до дня рождения', process: 'AyuGram.exe' }],
      foreground: async () => undefined,
      input: async (tool, args) => (trace.push(`${tool} ${JSON.stringify(args)}`), { ok: true, text: '' }),
      sleep: async () => undefined,
      now: () => 0,
      download: async () => ({ ok: true, text: '' }),
      winget: async () => ({ code: 0, output: '' }),
    };
    const r = await createQuickActions(deps).call('open_app', { name: 'Aurogram' }, { type: 'computer_call', callId: 'c', runId: 'r', tool: 'open_app', args: {}, localOnly: true });
    expect(r.ok).toBe(true);
    expect(trace).toEqual(['focus_window {"window":4}']);
    expect(r.text).toContain('telegram_send');
  });
});
