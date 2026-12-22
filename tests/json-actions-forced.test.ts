import { wrapLanguageModel } from 'ai';
import { describe, expect, it } from 'vitest';
import { jsonActionsMiddleware } from '../src/core/json-actions.js';
import { looksLikeComputerAction } from '../src/app/shared/promise-text.js';

const tools = [
  { type: 'function' as const, name: 'telegram_open', description: 'Opens a chat', inputSchema: { type: 'object', properties: { chat: { type: 'string' } }, required: ['chat'] } },
  { type: 'function' as const, name: 'full_mode', description: 'All tools', inputSchema: { type: 'object', properties: { why: { type: 'string' } }, required: ['why'] } },
];
const usage = { inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 5, text: 5, reasoning: undefined } };

function wrapped(text: string) {
  const calls: any[] = [];
  const model = {
    specificationVersion: 'v4' as const,
    provider: 'fake',
    modelId: 'qwen-fake',
    supportedUrls: {},
    doGenerate: async (params: any) => {
      calls.push(params);
      return { content: [{ type: 'text' as const, text }], finishReason: { unified: 'stop' as const, raw: 'stop' }, usage, warnings: [] };
    },
    doStream: async () => {
      throw new Error('no streaming through the inner model');
    },
  };
  return { calls, llm: wrapLanguageModel({ model: model as never, middleware: jsonActionsMiddleware({ maxRetries: 2 }) }) as any };
}
const user = (text: string) => ({ role: 'user' as const, content: [{ type: 'text' as const, text }] });
const call = '{"action":"call","tool":"telegram_open","args":{"chat":"любимая"}}';

describe('looksLikeComputerAction', () => {
  it('opening and clicking verbs are enough, writing and sending need a program, a chat or a message', () => {
    for (const t of ['открой чат с любимой в аурогране', 'Запусти парсер', 'закрой хром', 'включи музыку', 'напиши любимой в аурограм я тебя люблю', 'отправь маме сообщение', 'найди в интернете рецепт борща', 'скачай файл']) expect(looksLikeComputerAction(t), t).toBe(true);
  });
  it('plain questions and writing tasks for the model are not computer actions', () => {
    for (const t of ['привет', 'напиши стих про осень', 'напиши функцию на python', 'отправь мне идею для подарка', 'найди ошибку в этом коде', 'что такое кварк']) expect(looksLikeComputerAction(t), t).toBe(false);
  });
});

describe('the first step of a request to act', () => {
  it('must be a call: the model is allowed no other kind of answer', async () => {
    const { llm, calls } = wrapped(call);
    const r = await llm.doGenerate({ prompt: [user('открой чат с любимой в аурогране')], tools });
    expect(r.content[0]).toMatchObject({ type: 'tool-call', toolName: 'telegram_open' });
    const schema = calls[0].responseFormat.schema;
    expect(schema.properties.action.enum).toEqual(['call']);
    expect(schema.properties.tool.enum).toEqual(['telegram_open', 'full_mode']);
    expect(schema.required).toEqual(['action', 'tool', 'args']);
  });

  it('a chat, a question or a writing task keeps the free form', async () => {
    for (const text of ['привет', 'напиши стих про осень']) {
      const { llm, calls } = wrapped('{"action":"final","text":"ок"}');
      await llm.doGenerate({ prompt: [user(text)], tools });
      expect(calls[0].responseFormat).toEqual({ type: 'json' });
    }
  });

  it('after a tool has run the answer is free again', async () => {
    const { llm, calls } = wrapped('{"action":"final","text":"Чат открыт."}');
    const prompt = [
      user('открой чат с любимой в аурогране'),
      { role: 'assistant' as const, content: [{ type: 'tool-call' as const, toolCallId: 'c1', toolName: 'telegram_open', input: { chat: 'любимая' } }] },
      { role: 'tool' as const, content: [{ type: 'tool-result' as const, toolCallId: 'c1', toolName: 'telegram_open', output: { type: 'json' as const, value: { ok: true } } }] },
    ];
    const r = await llm.doGenerate({ prompt, tools });
    expect(r.content[0]).toMatchObject({ type: 'text', text: 'Чат открыт.' });
    expect(calls[0].responseFormat).toEqual({ type: 'json' });
  });

  it('without tools that can act nothing is forced', async () => {
    const { llm, calls } = wrapped('{"action":"final","text":"ок"}');
    await llm.doGenerate({ prompt: [user('открой файл')], tools: [{ type: 'function' as const, name: 'read_file', description: 'r', inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } }] });
    expect(calls[0].responseFormat).toEqual({ type: 'json' });
  });
});
