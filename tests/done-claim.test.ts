import { wrapLanguageModel } from 'ai';
import { describe, expect, it } from 'vitest';
import { jsonActionsMiddleware } from '../src/core/json-actions.js';
import { looksLikeDoneClaim } from '../src/app/shared/promise-text.js';

describe('looksLikeDoneClaim', () => {
  it('catches "done" about a program, a chat or a message, not plain talk', () => {
    for (const t of ['Сделано. В Telegram отправлено сообщение «Я тебя люблю» от моего имени.', 'Открыл браузер и запустил ютуб.', 'Готово, окно программы открыто.']) expect(looksLikeDoneClaim(t), t).toBe(true);
    for (const t of ['Готово, вот ответ: 4.', 'Столица Франции — Париж.', 'Привет!']) expect(looksLikeDoneClaim(t), t).toBe(false);
  });
});

const tools = [
  { type: 'function' as const, name: 'telegram_send', description: 'Sends', inputSchema: { type: 'object', properties: { chat: { type: 'string' }, text: { type: 'string' } }, required: ['chat', 'text'] } },
  { type: 'function' as const, name: 'full_mode', description: 'All', inputSchema: { type: 'object', properties: { why: { type: 'string' } }, required: ['why'] } },
];
const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: 1, reasoning: undefined } };

function wrapped(texts: string[]) {
  const calls: any[] = [];
  let i = 0;
  const model = {
    specificationVersion: 'v4' as const,
    provider: 'f',
    modelId: 'q',
    supportedUrls: {},
    doGenerate: async (p: any) => {
      calls.push(p);
      return { content: [{ type: 'text' as const, text: texts[Math.min(i++, texts.length - 1)] ?? '' }], finishReason: { unified: 'stop' as const, raw: 'stop' }, usage, warnings: [] };
    },
    doStream: async () => {
      throw new Error('no');
    },
  };
  return { calls, llm: wrapLanguageModel({ model: model as never, middleware: jsonActionsMiddleware({ maxRetries: 2 }) }) as any };
}
const user = (text: string) => ({ role: 'user' as const, content: [{ type: 'text' as const, text }] });

describe('an answer that says it is done before any tool ran', () => {
  it('is sent back: the owner must not be told something was done that was not', async () => {
    const { llm, calls } = wrapped(['{"action":"final","text":"Сделано. В Telegram отправлено сообщение."}', '{"action":"call","tool":"telegram_send","args":{"chat":"любим","text":"привет"}}']);
    const r = await llm.doGenerate({ prompt: [user('напиши в телеграм любимой привет')], tools });
    expect(r.content[0]).toMatchObject({ type: 'tool-call', toolName: 'telegram_send' });
    expect(calls).toHaveLength(2);
    expect(JSON.stringify(calls[1].prompt)).toContain('ничего не сделано');
  });

  it('after a tool really ran the same words are a true report', async () => {
    const { llm, calls } = wrapped(['{"action":"final","text":"Сделано. В Telegram отправлено сообщение."}']);
    const prompt = [
      user('напиши в телеграм любимой привет'),
      { role: 'assistant' as const, content: [{ type: 'tool-call' as const, toolCallId: 'c1', toolName: 'telegram_send', input: { chat: 'a', text: 'b' } }] },
      { role: 'tool' as const, content: [{ type: 'tool-result' as const, toolCallId: 'c1', toolName: 'telegram_send', output: { type: 'json' as const, value: { ok: true } } }] },
    ];
    const r = await llm.doGenerate({ prompt, tools });
    expect(r.content[0]).toMatchObject({ type: 'text' });
    expect(calls).toHaveLength(1);
  });
});
