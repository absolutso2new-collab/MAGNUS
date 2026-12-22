import { MockLanguageModelV3, simulateReadableStream } from 'ai/test';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAgentHost } from '../src/app/agent/bootstrap.js';
import type { AgentEvent, ContextMessage, FromAgent } from '../src/app/shared/agent-protocol.js';
import { QUICK_TOOLS } from '../src/app/shared/computer.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

// The real loop of the framework with a made-up model: what the owner saw live (the run did not end after open_app, every request
// carried the whole prompt) is checked here against the real shapes of the steps, not against shapes written by hand.

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
const toolCall = (id: string, toolName: string, input: object) => [
  { type: 'stream-start', warnings: [] },
  { type: 'tool-call', toolCallId: id, toolName, input: JSON.stringify(input) },
  { type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage },
];
const twoCalls = (a: [string, string, object], b: [string, string, object]) => [
  { type: 'stream-start', warnings: [] },
  { type: 'tool-call', toolCallId: a[0], toolName: a[1], input: JSON.stringify(a[2]) },
  { type: 'tool-call', toolCallId: b[0], toolName: b[1], input: JSON.stringify(b[2]) },
  { type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage },
];
const answer = (text: string) => [
  { type: 'stream-start', warnings: [] },
  { type: 'text-start', id: '1' },
  { type: 'text-delta', id: '1', delta: text },
  { type: 'text-end', id: '1' },
  { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage },
];

let p: TmpProject;
beforeEach(() => void (p = makeTmpProject()));
afterEach(() => {
  try {
    p.cleanup();
  } catch {
    // libsql keeps file handles on Windows
  }
});

function build(script: unknown[][], results: Record<string, { ok: boolean; text: string }> = {}) {
  const seen: { tools: string[]; system: string; messages: { role: string; content: unknown }[] }[] = [];
  let n = 0;
  const model = new MockLanguageModelV3({
    doStream: async (options: { tools?: { name: string }[]; prompt?: { role: string; content: unknown }[] }) => {
      const system = (options.prompt ?? []).filter((m) => m.role === 'system').map((m) => String(m.content)).join('\n');
      const messages = (options.prompt ?? []).filter((m) => m.role !== 'system').map((m) => ({ role: m.role, content: m.content }));
      seen.push({ tools: (options.tools ?? []).map((t) => t.name).sort(), system, messages });
      return { stream: simulateReadableStream({ chunks: (script[Math.min(n++, script.length - 1)] ?? answer('...')) as never }) };
    },
  } as never);
  const posted: FromAgent[] = [];
  const called: string[] = [];
  const host = createAgentHost({
    init: { type: 'init', projectRoot: p.root, env: {}, secrets: {}, permissions: { readFiles: true, writeFiles: true } },
    storageUrl: ':memory:',
    post: (m) => {
      posted.push(m);
      if (m.type === 'computer_call') {
        called.push(m.tool);
        const r = results[m.tool] ?? { ok: true, text: `Сделано: ${m.tool}.` };
        queueMicrotask(() => void host.handle({ type: 'computer_result', callId: m.callId, ok: r.ok, text: r.text } as never));
      }
    },
    factories: { gemini: () => model, groq: () => model, ollama: () => model },
  });
  const events = (): AgentEvent[] => posted.filter((m): m is Extract<FromAgent, { type: 'event' }> => m.type === 'event').map((m) => m.event);
  const text = () => events().filter((e): e is Extract<AgentEvent, { type: 'text' }> => e.type === 'text').map((e) => e.text).join('');
  const run = async (automat: boolean, customMessages?: ContextMessage[]) => {
    await host.handle({ type: 'access', level: 3, folders: [], unlimited: true, cloudFiles: true, ...(automat ? { automat: true } : {}) } as never);
    await host.handle({ type: 'run', runId: 'r1', messages: customMessages ?? [{ role: 'user', content: 'открой телеграм' }], private: true, access: { level: 3, folders: [], unlimited: true, cloudFiles: true, ...(automat ? { automat: true } : {}) } } as never);
  };
  return { seen, called, events, text, run };
}

describe('stage 12, the real loop: a ready-made script ends the run', () => {
  it('one model call, the result of the script is the answer', async () => {
    const t = build([toolCall('c1', 'open_app', { name: 'телеграм' }), answer('лишний ответ')], { open_app: { ok: true, text: 'Запущено: Telegram.' } });
    await t.run(true);
    expect(t.called).toEqual(['open_app']);
    expect(t.seen).toHaveLength(1);
    expect(t.text()).toBe('Запущено: Telegram.');
    expect(t.events().at(-1)).toEqual({ type: 'finish' });
  });
  it('two scripts in one step: still one model call', async () => {
    const t = build([twoCalls(['a', 'open_app', { name: 'steam' }], ['b', 'open_url', { url: 'ya.ru' }]), answer('лишний ответ')]);
    await t.run(true);
    expect([...t.called].sort()).toEqual(['open_app', 'open_url']);
    expect(t.seen).toHaveLength(1);
  });
  it('a script that failed goes back to the model', async () => {
    const t = build([toolCall('c1', 'open_app', { name: 'парсер' }), answer('Не нашёл такую программу.')], { open_app: { ok: false, text: 'Программа не найдена.' } });
    await t.run(true);
    expect(t.seen).toHaveLength(2);
    expect(t.text()).toBe('Не нашёл такую программу.');
  });
  it('"more": true keeps the run going', async () => {
    const t = build([toolCall('c1', 'open_app', { name: 'steam', more: true }), answer('Готово.')]);
    await t.run(true);
    expect(t.seen).toHaveLength(2);
    expect(t.text()).toBe('Готово.');
  });
});

describe('stage 12, the real loop: the short first step', () => {
  it('in the mode "Авто" the first call carries only the scripts and full_mode, with the short prompt', async () => {
    const t = build([answer('Привет.')]);
    await t.run(true);
    expect(t.seen[0]!.tools).toEqual([...QUICK_TOOLS, 'screen_read', 'list_windows', 'full_mode'].sort());
    expect(t.seen[0]!.system).toContain('working like Jarvis');
    expect(t.seen[0]!.system.length).toBeLessThan(3500);
  });
  it('full_mode starts the run again with every tool and the full prompt', async () => {
    const t = build([toolCall('f1', 'full_mode', { why: 'нужен терминал' }), answer('Сделал в терминале.')]);
    await t.run(true);
    expect(t.seen).toHaveLength(2);
    expect(t.seen[1]!.tools).toContain('shell_run');
    expect(t.seen[1]!.tools).toContain('mouse_click');
    expect(t.seen[1]!.tools).not.toContain('full_mode');
    expect(t.seen[1]!.system.length).toBeGreaterThan(t.seen[0]!.system.length * 3);
    expect(t.text()).toBe('Сделал в терминале.');
    expect(t.events().filter((e) => e.type === 'tool')).toEqual([]);
  });
  it('outside the mode a run is full from the start', async () => {
    const t = build([answer('Привет.')]);
    await t.run(false, [{ role: 'user', content: 'открой терминал и выполни команду dir' }]);
    expect(t.seen[0]!.tools).toContain('shell_run');
    expect(t.seen[0]!.tools).not.toContain('full_mode');
  });
  it('lean start slices long conversation history, full_mode restores it', async () => {
    const history: ContextMessage[] = [
      { role: 'user', content: 'Сообщение 1' },
      { role: 'assistant', content: 'Ответ 1' },
      { role: 'user', content: 'Сообщение 2' },
      { role: 'assistant', content: 'Ответ 2' },
      { role: 'user', content: 'Сообщение 3' },
      { role: 'assistant', content: 'Ответ 3' },
      { role: 'user', content: 'Открой терминал' },
    ];
    const t = build([toolCall('f1', 'full_mode', { why: 'нужен терминал' }), answer('Сделано в терминале.')]);
    await t.run(true, history);
    expect(t.seen).toHaveLength(2);
    // First call (lean): at most 5 messages (last 2 pairs + current request)
    expect(t.seen[0]!.messages).toHaveLength(5);
    const firstRole = t.seen[0]!.messages![0];
    expect(JSON.stringify(firstRole)).toContain('Сообщение 2');
    // Second call (full_mode): all 7 messages preserved
    expect(t.seen[1]!.messages).toHaveLength(7);
    expect(JSON.stringify(t.seen[1]!.messages![0])).toContain('Сообщение 1');
  });
});

describe('stage 14, the tools of a request about the screen', () => {
  it('a request to open a video leaves out the terminal and the administrator tools but keeps the mouse, the keyboard and the scripts', async () => {
    const t = build([toolCall('f1', 'full_mode', { why: 'нужна мышь, чтобы нажать на видео' }), answer('Готово.')]);
    await t.run(true, [{ role: 'user', content: 'открой в ютубе канал и включи любое видео' }]);
    const full = t.seen[1]!.tools;
    expect(full).not.toContain('shell_run');
    expect(full).not.toContain('admin_run');
    expect(full).not.toContain('claude_code_run');
    expect(full).toEqual(expect.arrayContaining(['mouse_click', 'click_text', 'key_press', 'screen_read', 'open_url']));
  });

  it('compound request ("открой стим и зайди в настройки стима"): open_app in lean automatically escalates to full mode with screen tools', async () => {
    const t = build(
      [
        toolCall('c1', 'open_app', { name: 'Steam' }),
        toolCall('c2', 'wait_ms', { ms: 2500 }),
        answer('В Steam открыто окно входа в аккаунт. Войдите и напишите «вошёл», тогда открою настройки.'),
      ],
      { open_app: { ok: true, text: 'Запущено: Steam.' } },
    );
    await t.run(true, [{ role: 'user', content: 'открой стим и зайди в настройки стима' }]);
    expect(t.seen).toHaveLength(3);
    expect(t.seen[0]!.tools).not.toContain('wait_ms');
    expect(t.seen[1]!.tools).toEqual(expect.arrayContaining(['wait_ms', 'click_text', 'screen_ocr', 'mouse_click', 'screen_read']));
    expect(JSON.stringify(t.seen[1]!.messages)).toContain('Шаг 1 уже выполнен');
    expect(t.called).toEqual(['open_app', 'wait_ms']);
    expect(t.text()).toContain('Войдите');
  });
});
