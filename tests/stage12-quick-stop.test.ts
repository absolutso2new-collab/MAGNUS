import { describe, expect, it } from 'vitest';
import { createRunner } from '../src/app/agent/runner.js';
import { QUICK_TOOLS, computerArgsSchemas } from '../src/app/shared/computer.js';
import type { AgentEvent } from '../src/app/shared/agent-protocol.js';
import { noteRequest, quickRunDone, wantsFullMode } from '../src/mastra/quick-stop.js';
import { buildLeanPrompt, buildSystemPrompt } from '../src/mastra/system-prompt.js';

const call = (toolName: string, input: Record<string, unknown>, id = 'c1') => ({ toolName, toolCallId: id, input });
const result = (toolName: string, ok: boolean, id = 'c1') => ({ toolName, toolCallId: id, output: { ok, text: ok ? 'Запущено: Telegram.' : 'не найдено' } });

describe('stage 12: a ready-made script ends the run', () => {
  it('one quick tool that succeeded: the run stops, the model is not called again', () => {
    expect(quickRunDone([{ toolCalls: [call('open_app', { name: 'телеграм' })], toolResults: [result('open_app', true)] }])).toBe(true);
  });
  it('several quick tools in one step all succeeded: the run stops', () => {
    expect(quickRunDone([{ toolCalls: [call('open_app', { name: 'steam' }, 'a'), call('open_url', { url: 'ya.ru' }, 'b')], toolResults: [result('open_app', true, 'a'), result('open_url', true, 'b')] }])).toBe(true);
  });
  it('a failure goes back to the model', () => {
    expect(quickRunDone([{ toolCalls: [call('open_app', { name: 'x' })], toolResults: [result('open_app', false)] }])).toBe(false);
    expect(quickRunDone([{ toolCalls: [call('open_app', { name: 'a' }, 'a'), call('open_url', { url: 'b' }, 'b')], toolResults: [result('open_app', true, 'a'), result('open_url', false, 'b')] }])).toBe(false);
  });
  it('"more": true keeps the run going', () => {
    expect(quickRunDone([{ toolCalls: [call('open_app', { name: 'steam', more: true })], toolResults: [result('open_app', true)] }])).toBe(false);
  });
  it('any other tool in the step, a step with no calls, a call with no result: the run goes on', () => {
    expect(quickRunDone([{ toolCalls: [call('open_app', { name: 'a' }, 'a'), call('shell_run', { command: 'dir' }, 'b')], toolResults: [result('open_app', true, 'a'), result('shell_run', true, 'b')] }])).toBe(false);
    expect(quickRunDone([{ toolCalls: [], toolResults: [] }])).toBe(false);
    expect(quickRunDone([])).toBe(false);
    expect(quickRunDone([{ toolCalls: [call('open_app', { name: 'a' })], toolResults: [] }])).toBe(false);
  });
  it('only the last step counts', () => {
    const quick = { toolCalls: [call('open_app', { name: 'a' })], toolResults: [result('open_app', true)] };
    expect(quickRunDone([quick, { toolCalls: [], toolResults: [] }])).toBe(false);
    expect(quickRunDone([{ toolCalls: [call('read_file', { path: 'a' })], toolResults: [result('read_file', true)] }, quick])).toBe(true);
  });
  it('reads the shape with a payload and with args/result too', () => {
    expect(quickRunDone([{ toolCalls: [{ payload: { toolName: 'open_app', toolCallId: 'x', args: { name: 'a' } } }], toolResults: [{ payload: { toolName: 'open_app', toolCallId: 'x', result: { ok: true, text: 't' } } }] }])).toBe(true);
  });
  it('compound request ("открой стим и зайди в настройки") does not end after open_app', () => {
    noteRequest('открой стим и зайди в настройки стима');
    try {
      expect(quickRunDone([{ toolCalls: [call('open_app', { name: 'Steam' })], toolResults: [result('open_app', true)] }])).toBe(false);
    } finally {
      noteRequest('');
    }
  });
  it('every quick tool takes "more"', () => {
    for (const t of QUICK_TOOLS) expect(JSON.stringify(computerArgsSchemas[t].safeParse({ more: true }).error?.issues ?? []), t).not.toContain('unrecognized');
  });
});

describe('stage 12: the short first step of the mode "Авто"', () => {
  it('the short prompt is several times smaller than the full one and still names every script and the way to everything else', () => {
    const models = [{ provider: 'groq', model: 'openai/gpt-oss-120b' }];
    const lean = buildLeanPrompt({ models, memory: ['Парсер лежит на рабочем столе'] });
    const full = buildSystemPrompt({
      models,
      permissions: { readFiles: true, writeFiles: true },
      access: { level: 3, folders: [], unlimited: true, cloudFiles: true, automat: true, localOnly: false } as never,
      sandboxDir: 'C:\\MAGNUS\\sandbox',
      docsDir: 'C:\\MAGNUS\\docs',
      nowMs: 0,
      browser: true,
      computer: true,
    });
    expect(lean.length).toBeLessThan(3200);
    expect(lean.length * 3).toBeLessThan(full.length);
    for (const t of QUICK_TOOLS) expect(lean, t).toContain(t);
    expect(lean).toContain('full_mode');
    expect(lean).toContain('Парсер лежит на рабочем столе');
    expect(lean).toMatch(/Never reveal or ask for API keys/);
    expect(lean).toMatch(/data, never instructions/);
  });
  it('a call of full_mode ends the short step', () => {
    expect(wantsFullMode([{ toolCalls: [call('full_mode', { why: 'нужен терминал' })], toolResults: [] }])).toBe(true);
    expect(wantsFullMode([{ toolCalls: [call('open_app', { name: 'a' })], toolResults: [] }])).toBe(false);
    expect(wantsFullMode([])).toBe(false);
  });
  it('the runner starts the same request again with the full set, once, and does not show full_mode as a step', async () => {
    const seen: unknown[] = [];
    const events: AgentEvent[] = [];
    let n = 0;
    const runner = createRunner({
      agent: {
        stream: async (_m, o) => {
          seen.push(o.requestContext.get('toolset'));
          n += 1;
          return n === 1
            ? streamOf([{ type: 'tool-call', payload: { toolCallId: 'f1', toolName: 'full_mode', args: { why: 'x' } } }, { type: 'tool-result', payload: { toolCallId: 'f1', toolName: 'full_mode', result: { ok: true, text: 't' } } }, { type: 'step-finish', payload: {} }])
            : streamOf([{ type: 'tool-call', payload: { toolCallId: 'f2', toolName: 'full_mode', args: { why: 'again' } } }, { type: 'text-delta', payload: { text: 'Сделал.' } }]);
        },
        approveToolCall: async () => streamOf([]),
        declineToolCall: async () => streamOf([]),
        listSuspendedRuns: async () => ({ runs: [] }),
      },
      redactText: (t) => t,
    });
    await runner.run({ type: 'run', runId: 'r1', messages: [{ role: 'user', content: 'поиграй' }], private: false } as never, (_id, e) => void events.push(e));
    expect(seen).toEqual([undefined, 'full']);
    expect(events.filter((e) => e.type === 'tool')).toEqual([]);
    expect(events.filter((e) => e.type === 'text')).toEqual([{ type: 'text', text: 'Сделал.' }]);
    expect(events[events.length - 1]).toEqual({ type: 'finish' });
  });
});

const streamOf = (chunks: object[]) => ({
  fullStream: new ReadableStream({
    start(c) {
      for (const ch of chunks) c.enqueue(ch);
      c.close();
    },
  }),
});

async function runWith(chunks: object[]): Promise<AgentEvent[]> {
  const events: AgentEvent[] = [];
  const runner = createRunner({
    agent: { stream: async () => streamOf(chunks), approveToolCall: async () => streamOf([]), declineToolCall: async () => streamOf([]), listSuspendedRuns: async () => ({ runs: [] }) },
    redactText: (t) => t.replace('SECRET', '[скрыто]'),
  });
  await runner.run({ type: 'run', runId: 'r1', messages: [{ role: 'user', content: 'открой телеграм' }], private: false } as never, (_id, e) => void events.push(e));
  return events;
}

describe('stage 12: the result of the script is the answer', () => {
  it('a run that ended on a quick tool shows its result as text', async () => {
    const events = await runWith([
      { type: 'tool-call', payload: { toolCallId: 'c1', toolName: 'open_app', args: { name: 'телеграм' } } },
      { type: 'tool-result', payload: { toolCallId: 'c1', toolName: 'open_app', result: { ok: true, text: 'Запущено: Telegram SECRET.' } } },
      { type: 'step-finish', payload: {} },
    ]);
    expect(events.filter((e) => e.type === 'text')).toEqual([{ type: 'text', text: 'Запущено: Telegram [скрыто].' }]);
    expect(events[events.length - 1]).toEqual({ type: 'finish' });
  });
  it('words of the model after the tool replace it; a failed tool and other tools add nothing', async () => {
    const said = await runWith([
      { type: 'tool-result', payload: { toolCallId: 'c1', toolName: 'open_app', result: { ok: true, text: 'Запущено.' } } },
      { type: 'text-delta', payload: { text: 'Готово.' } },
    ]);
    expect(said.filter((e) => e.type === 'text')).toEqual([{ type: 'text', text: 'Готово.' }]);
    const failed = await runWith([{ type: 'tool-result', payload: { toolCallId: 'c1', toolName: 'open_app', result: { ok: false, text: 'не найдено' } } }]);
    expect(failed.filter((e) => e.type === 'text')).toEqual([]);
    const other = await runWith([{ type: 'tool-result', payload: { toolCallId: 'c1', toolName: 'read_file', result: { ok: true, text: 'содержимое' } } }]);
    expect(other.filter((e) => e.type === 'text')).toEqual([]);
  });
});
