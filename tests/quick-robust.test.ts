import { describe, expect, it } from 'vitest';
import { createQuickActions, type QuickDeps, type QuickWindow } from '../src/app/main/computer/quick-actions.js';
import type { ComputerCallMessage } from '../src/app/shared/computer.js';

const MSG: ComputerCallMessage = { type: 'computer_call', callId: 'c1', runId: 'r1', tool: 'telegram_send', args: {}, localOnly: true };
const PAUSE = 'Управление на паузе: вы сами работаете мышью или клавиатурой. Магнус продолжит после нескольких секунд покоя или по кнопке «Продолжить».';

function make(windows: QuickWindow[], input?: QuickDeps['input']) {
  const trace: string[] = [];
  let t = 0;
  const deps: QuickDeps = {
    apps: () => [],
    rediscover: async () => undefined,
    spawn: (command) => (trace.push(`spawn ${command}`), 1),
    openExternal: async (target) => void trace.push(`external ${target}`),
    openPath: async () => '',
    pathAllowed: () => true,
    windows: async () => windows,
    foreground: async () => windows[0],
    input: input ?? (async (tool, args) => (trace.push(`${tool} ${JSON.stringify(args)}`), { ok: true, text: '' })),
    sleep: async (ms) => void (t += ms),
    now: () => t,
    download: async () => ({ ok: true, text: '' }),
    winget: async () => ({ code: 0, output: '' }),
  };
  return { q: createQuickActions(deps), trace, elapsed: () => t };
}

const MAIN: QuickWindow = { hwnd: 4, title: 'Любимая', process: 'AyuGram.exe' };
const CALL: QuickWindow = { hwnd: 9, title: 'Звонок', process: 'AyuGram.exe' };

describe('the owner is moving the mouse: the script waits instead of giving up', () => {
  it('a pause of the control is waited out and the step is repeated', async () => {
    let calls = 0;
    const trace: string[] = [];
    const { q } = make([MAIN], async (tool, args) => {
      calls += 1;
      if (calls <= 3) return { ok: false, text: PAUSE };
      trace.push(`${tool} ${JSON.stringify(args)}`);
      return { ok: true, text: '' };
    });
    const r = await q.call('telegram_open', { chat: 'любимая' }, { ...MSG, tool: 'telegram_open' });
    expect(r.ok).toBe(true);
    expect(trace.length).toBeGreaterThan(0);
  });

  it('if the owner never lets go the answer says what to do', async () => {
    const { q, elapsed } = make([MAIN], async () => ({ ok: false, text: PAUSE }));
    const r = await q.call('telegram_open', { chat: 'любимая' }, { ...MSG, tool: 'telegram_open' });
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/отпустите мышь|уберите руку/i);
    expect(elapsed()).toBeGreaterThan(5000);
  });

  it('a refusal that is not a pause is not repeated', async () => {
    let calls = 0;
    const { q } = make([MAIN], async () => ((calls += 1), { ok: false, text: 'Отказ: окно закрыто для агента.' }));
    const r = await q.call('telegram_open', { chat: 'любимая' }, { ...MSG, tool: 'telegram_open' });
    expect(r.ok).toBe(false);
    expect(calls).toBeLessThanOrEqual(2);
  });
});

describe('a messenger with a call window and a main window', () => {
  it('the main window is the one that is brought forward and used, never the call window', async () => {
    const { q, trace } = make([CALL, MAIN]);
    await q.call('telegram_open', { chat: 'любимая' }, { ...MSG, tool: 'telegram_open' });
    const focused = trace.filter((l) => l.startsWith('focus_window'));
    expect(focused.every((l) => l.includes('"window":4'))).toBe(true);
  });

  it('with only a call window it is still used', async () => {
    const { q, trace } = make([CALL]);
    await q.call('telegram_open', { chat: 'любимая' }, { ...MSG, tool: 'telegram_open' });
    expect(trace.some((l) => l.startsWith('type_text'))).toBe(true);
  });
});
