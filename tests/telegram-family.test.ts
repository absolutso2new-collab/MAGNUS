import { describe, expect, it } from 'vitest';
import { createQuickActions, type QuickDeps, type QuickWindow } from '../src/app/main/computer/quick-actions.js';
import type { AppEntry, ComputerCallMessage } from '../src/app/shared/computer.js';

const MSG: ComputerCallMessage = { type: 'computer_call', callId: 'c1', runId: 'r1', tool: 'telegram_send', args: {}, localOnly: true };
const APPS: AppEntry[] = [{ name: 'Telegram', path: 'C:/Apps/Telegram.exe' }];

function make(windows: QuickWindow[]) {
  const trace: string[] = [];
  let t = 0;
  const deps: QuickDeps = {
    apps: () => APPS,
    rediscover: async () => undefined,
    spawn: (command) => (trace.push(`spawn ${command}`), 1),
    openExternal: async (target) => void trace.push(`external ${target}`),
    openPath: async () => '',
    pathAllowed: () => true,
    windows: async () => windows,
    foreground: async () => windows[0],
    input: async (tool, args) => (trace.push(`${tool} ${JSON.stringify(args)}`), { ok: true, text: '' }),
    sleep: async (ms) => void (t += ms),
    now: () => t,
    download: async () => ({ ok: true, text: '' }),
    winget: async () => ({ code: 0, output: '' }),
  };
  return { q: createQuickActions(deps), trace };
}

const AURO: QuickWindow = { hwnd: 4, title: 'Aurogram', process: 'Aurogram.exe' };
const OFFICIAL: QuickWindow = { hwnd: 7, title: 'Telegram', process: 'Telegram.exe' };

describe('a Telegram client that is not the official one (Aurogram) is already open', () => {
  it('is used as it is: no second Telegram is started, no tg:// link goes to another program, the window is maximised', async () => {
    const { q, trace } = make([AURO]);
    const r = await q.call('telegram_send', { chat: 'любимая', text: 'я тебя люблю' }, MSG);
    expect(r.ok).toBe(true);
    expect(trace.some((l) => l.startsWith('spawn'))).toBe(false);
    expect(trace.some((l) => l.startsWith('external'))).toBe(false);
    expect(trace).toContain('hotkey {"keys":["Win","Up"]}');
    expect(trace.indexOf('hotkey {"keys":["Win","Up"]}')).toBeLessThan(trace.indexOf('type_text {"text":"любимая"}'));
    expect(trace).toContain('type_text {"text":"я тебя люблю"}');
    expect(trace.filter((l) => l === 'key_press {"key":"Enter"}')).toHaveLength(2);
  });

  it('a @username is looked for with the search of that client, not with a link', async () => {
    const { q, trace } = make([AURO]);
    await q.call('telegram_open', { chat: '@alina_love' }, { ...MSG, tool: 'telegram_open' });
    expect(trace.some((l) => l.startsWith('external'))).toBe(false);
    expect(trace).toContain('type_text {"text":"@alina_love"}');
  });

  it('the official Telegram keeps the link and is not maximised', async () => {
    const { q, trace } = make([OFFICIAL]);
    await q.call('telegram_open', { chat: '@alina_love' }, { ...MSG, tool: 'telegram_open' });
    expect(trace).toContain('external tg://resolve?domain=alina_love');
    expect(trace.some((l) => l.includes('Win'))).toBe(false);
  });
});
