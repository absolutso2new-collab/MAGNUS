import { wrapLanguageModel } from 'ai';
import { describe, expect, it } from 'vitest';
import { jsonActionsMiddleware, looksLikePromise } from '../src/core/json-actions.js';

const tools = [{ type: 'function' as const, name: 'open_app', description: 'Opens a program', inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } }];
const usage = { inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 5, text: 5, reasoning: undefined } };

function wrapped(texts: string[], maxRetries = 2) {
  const calls: any[] = [];
  let i = 0;
  const model = {
    specificationVersion: 'v4' as const,
    provider: 'fake',
    modelId: 'qwen-fake',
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
const user = (text: string) => ({ role: 'user' as const, content: [{ type: 'text' as const, text }] });
const generate = (llm: any, prompt: any[]) => llm.doGenerate({ prompt, tools });

describe('looksLikePromise', () => {
  it('catches a promise to act, not a plain answer', () => {
    expect(looksLikePromise('Хорошо! Я сейчас открою Telegram и отправлю сообщение. Моментально!')).toBe(true);
    expect(looksLikePromise('Открываю Aurogram и делаю скриншоты')).toBe(true);
    expect(looksLikePromise('Столица Франции — Париж.')).toBe(false);
    expect(looksLikePromise('Готово, программа запущена.')).toBe(false);
  });
});

describe('a promise instead of a call', () => {
  it('asks the model to call the tool instead of accepting the promise as the answer', async () => {
    const { llm, calls } = wrapped(['{"action":"final","text":"Хорошо! Я сейчас открою Telegram. Моментально!"}', '{"action":"call","tool":"open_app","args":{"name":"Telegram"}}']);
    const r = await generate(llm, [user('открой телеграм')]);
    expect(r.content[0]).toMatchObject({ type: 'tool-call', toolName: 'open_app' });
    expect(calls).toHaveLength(2);
    expect(JSON.stringify(calls[1].prompt)).toContain('вызови инструмент');
  });

  it('after the last retry the text is still given to the owner (never an error for a harmless sentence)', async () => {
    const { llm, calls } = wrapped(['{"action":"final","text":"Сейчас открою Telegram"}']);
    const r = await generate(llm, [user('открой телеграм')]);
    expect(r.content[0]).toMatchObject({ type: 'text', text: 'Сейчас открою Telegram' });
    expect(calls).toHaveLength(3);
  });

  it('after a tool result a short report is an answer, no retry', async () => {
    const { llm, calls } = wrapped(['{"action":"final","text":"Открываю окно, готово."}']);
    const prompt = [
      user('открой телеграм'),
      { role: 'assistant' as const, content: [{ type: 'tool-call' as const, toolCallId: 'c1', toolName: 'open_app', input: { name: 'Telegram' } }] },
      { role: 'tool' as const, content: [{ type: 'tool-result' as const, toolCallId: 'c1', toolName: 'open_app', output: { type: 'json' as const, value: { ok: true } } }] },
    ];
    const r = await generate(llm, prompt);
    expect(r.content[0]).toMatchObject({ type: 'text' });
    expect(calls).toHaveLength(1);
  });
});

describe('the format the model sees', () => {
  it('asks the model for JSON output', async () => {
    const { llm, calls } = wrapped(['{"action":"final","text":"привет"}']);
    await generate(llm, [user('привет')]);
    expect(calls[0].responseFormat).toEqual({ type: 'json' });
  });

  it('earlier plain answers of the assistant come back in the same JSON shape, so the model does not copy plain chatter', async () => {
    const { llm, calls } = wrapped(['{"action":"final","text":"ок"}']);
    await generate(llm, [user('привет'), { role: 'assistant' as const, content: [{ type: 'text' as const, text: 'Здравствуйте!' }] }, user('открой телеграм')]);
    const assistant = calls[0].prompt.find((m: any) => m.role === 'assistant');
    expect(JSON.parse(assistant.content[0].text)).toEqual({ action: 'final', text: 'Здравствуйте!' });
  });

  it('the protocol tells the model to act, not to promise', async () => {
    const { llm, calls } = wrapped(['{"action":"final","text":"ок"}']);
    await generate(llm, [user('привет')]);
    const system = calls[0].prompt.find((m: any) => m.role === 'system').content as string;
    expect(system).toContain('не обещай');
  });
});
