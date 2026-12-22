import { wrapLanguageModel } from 'ai';
import { describe, expect, it } from 'vitest';
import { jsonActionsMiddleware, parseAction } from '../src/core/json-actions.js';

const tools = [
  {
    type: 'function' as const,
    name: 'mouse_click',
    description: 'Click at coordinates',
    inputSchema: {
      type: 'object',
      properties: { x: { type: 'integer' }, y: { type: 'integer' }, double: { type: 'boolean' } },
      required: ['x', 'y'],
    },
  },
  {
    type: 'function' as const,
    name: 'hotkey',
    description: 'Press key combination',
    inputSchema: {
      type: 'object',
      properties: { keys: { type: 'array', items: { type: 'string' } } },
      required: ['keys'],
    },
  },
  {
    type: 'function' as const,
    name: 'shell_run',
    description: 'Run shell command',
    inputSchema: {
      type: 'object',
      properties: { command: { type: 'string' } },
      required: ['command'],
    },
  },
];

const usage = { inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 5, text: 5, reasoning: undefined } };

function wrapped(texts: string[], maxRetries = 2) {
  const calls: any[] = [];
  let i = 0;
  const model = {
    specificationVersion: 'v4' as const,
    provider: 'fake',
    modelId: 'qwen4-fake',
    supportedUrls: {},
    doGenerate: async (params: any) => {
      calls.push(params);
      return { content: [{ type: 'text' as const, text: texts[Math.min(i++, texts.length - 1)] ?? '' }], finishReason: { unified: 'stop' as const, raw: 'stop' }, usage, warnings: [] };
    },
    doStream: async () => {
      throw new Error('no streaming through the inner model');
    },
  };
  return { calls, llm: wrapLanguageModel({ model: model as never, middleware: jsonActionsMiddleware({ maxRetries }) }) as any };
}

describe('json-actions Jarvis improvements', () => {
  it('strips <think>...</think> blocks before parsing JSON', () => {
    const raw = '<think>\nДумаю, куда кликнуть...\n{"fake": 1}\n</think>\n{"action":"call","tool":"mouse_click","args":{"x":100,"y":200}}';
    expect(parseAction(raw, tools)).toEqual({
      ok: true,
      action: { kind: 'call', tool: 'mouse_click', args: { x: 100, y: 200 } },
    });
  });

  it('coerces stringified numbers, booleans and hotkey string arrays', () => {
    const r1 = parseAction('{"action":"call","tool":"mouse_click","args":{"x":"500","y":"320","double":"true"}}', tools);
    expect(r1).toEqual({
      ok: true,
      action: { kind: 'call', tool: 'mouse_click', args: { x: 500, y: 320, double: true } },
    });
    const r2 = parseAction('{"action":"call","tool":"hotkey","args":{"keys":"Ctrl+Shift+S"}}', tools);
    expect(r2).toEqual({
      ok: true,
      action: { kind: 'call', tool: 'hotkey', args: { keys: ['Ctrl', 'Shift', 'S'] } },
    });
  });

  it('supports batch calls {"action":"calls","calls":[...]} in parseAction and middleware', async () => {
    const raw = '{"action":"calls","calls":[{"tool":"mouse_click","args":{"x":10,"y":20}},{"tool":"hotkey","args":{"keys":["Ctrl","S"]}}]}';
    expect(parseAction(raw, tools)).toEqual({
      ok: true,
      action: {
        kind: 'calls',
        calls: [
          { tool: 'mouse_click', args: { x: 10, y: 20 } },
          { tool: 'hotkey', args: { keys: ['Ctrl', 'S'] } },
        ],
      },
    });
    const { llm } = wrapped([raw]);
    const res = await llm.doGenerate({ prompt: [{ role: 'user', content: [{ type: 'text', text: 'нажми и сохрани' }] }], tools });
    expect(res.finishReason.unified).toBe('tool-calls');
    expect(res.content).toHaveLength(2);
    expect(res.content[0]).toMatchObject({ type: 'tool-call', toolName: 'mouse_click', input: '{"x":10,"y":20}' });
    expect(res.content[1]).toMatchObject({ type: 'tool-call', toolName: 'hotkey', input: '{"keys":["Ctrl","S"]}' });
  });

  it('rejects false "Готово!" claim after a tool failure and retries', async () => {
    const { llm, calls } = wrapped([
      '{"action":"final","text":"Готово! Папка создана на рабочем столе."}',
      '{"action":"final","text":"Не удалось: инструмент вернул отказ."}',
    ]);
    const prompt = [
      { role: 'user' as const, content: [{ type: 'text' as const, text: 'создай папку на рабочем столе' }] },
      { role: 'assistant' as const, content: [{ type: 'tool-call' as const, toolCallId: 'c1', toolName: 'shell_run', input: { command: 'mkdir x' } }] },
      { role: 'tool' as const, content: [{ type: 'tool-result' as const, toolCallId: 'c1', toolName: 'shell_run', output: { type: 'text' as const, value: 'Отказ: команда затрагивает папки Магнуса.' } }] },
    ];
    const res = await llm.doGenerate({ prompt, tools });
    expect(calls).toHaveLength(2);
    expect(JSON.stringify(calls[1].prompt)).toContain('задача НЕ выполнена');
    expect(res.content[0]).toMatchObject({ type: 'text', text: 'Не удалось: инструмент вернул отказ.' });
  });

  it('rejects premature final after only open_app on a compound request and asks model to inspect/act', async () => {
    const compoundTools = [
      ...tools,
      { type: 'function' as const, name: 'open_app', description: 'Open app', inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } },
      { type: 'function' as const, name: 'wait_ms', description: 'Wait', inputSchema: { type: 'object', properties: { ms: { type: 'integer' } }, required: ['ms'] } },
    ];
    const f = wrapped([
      '{"action":"final","text":"Запустил Steam."}',
      '{"action":"call","tool":"wait_ms","args":{"ms":2500}}',
    ]);
    const prompt = [
      { role: 'user' as const, content: [{ type: 'text' as const, text: 'открой стим и зайди в настройки стима' }] },
      { role: 'assistant' as const, content: [{ type: 'tool-call' as const, toolCallId: 'c1', toolName: 'open_app', input: { name: 'Steam' } }] },
      { role: 'tool' as const, content: [{ type: 'tool-result' as const, toolCallId: 'c1', toolName: 'open_app', output: { type: 'text' as const, value: 'Запущено: Steam.' } }] },
    ];
    const res = await f.llm.doGenerate({ prompt, tools: compoundTools });
    expect(f.calls).toHaveLength(2);
    expect(JSON.stringify(f.calls[1].prompt)).toContain('НЕ выполнил вторую часть запроса');
    expect(res.content[0]).toMatchObject({ type: 'tool-call', toolName: 'wait_ms' });
  });
});
