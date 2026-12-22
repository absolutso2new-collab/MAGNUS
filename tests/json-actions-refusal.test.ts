import { wrapLanguageModel } from 'ai';
import { describe, expect, it } from 'vitest';
import { jsonActionsMiddleware, looksLikeRefusal } from '../src/core/json-actions.js';

const actionTools = [
  { type: 'function' as const, name: 'open_app', description: 'Opens a program', inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } },
  { type: 'function' as const, name: 'full_mode', description: 'All tools', inputSchema: { type: 'object', properties: { why: { type: 'string' } }, required: ['why'] } },
];
const fileTools = [{ type: 'function' as const, name: 'read_file', description: 'Reads', inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } }];
const usage = { inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 5, text: 5, reasoning: undefined } };

function wrapped(texts: string[]) {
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
  return { calls, llm: wrapLanguageModel({ model: model as never, middleware: jsonActionsMiddleware({ maxRetries: 2 }) }) as any };
}
const user = (text: string) => ({ role: 'user' as const, content: [{ type: 'text' as const, text }] });
const generate = (llm: any, prompt: any[], tools: any[]) => llm.doGenerate({ prompt, tools });

const REFUSAL = '{"action":"final","text":"Я не могу писать сообщения от твоего имени — у меня нет доступа к твоим аккаунтам. Открой Aurogram на своём устройстве и напиши сам."}';

describe('looksLikeRefusal', () => {
  it('catches "no access" and "do it yourself" answers, not ordinary text', () => {
    expect(looksLikeRefusal('Я не могу писать сообщения от твоего имени — у меня нет доступа к аккаунту.')).toBe(true);
    expect(looksLikeRefusal('Открой Aurogram на своём устройстве и напиши «я тебя люблю» сам(а).')).toBe(true);
    expect(looksLikeRefusal('Столица Франции — Париж.')).toBe(false);
    expect(looksLikeRefusal('Готово, сообщение отправлено.')).toBe(false);
  });
});

describe('a refusal while the tools of the computer are on', () => {
  it('is sent back once with a reminder, and the tool call that follows is used', async () => {
    const { llm, calls } = wrapped([REFUSAL, '{"action":"call","tool":"full_mode","args":{"why":"писать в мессенджер"}}']);
    const r = await generate(llm, [user('напиши любимой в аурограм я тебя люблю')], actionTools);
    expect(r.content[0]).toMatchObject({ type: 'tool-call', toolName: 'full_mode' });
    expect(calls).toHaveLength(2);
    const second = JSON.stringify(calls[1].prompt);
    expect(second).toContain('владелец сам включил режим');
    expect(second).toContain('refuse');
  });

  it('a real refusal with a reason is still allowed after the reminder', async () => {
    const { llm, calls } = wrapped([REFUSAL, '{"action":"refuse","reason":"это вредит другому человеку"}']);
    const r = await generate(llm, [user('сделай плохое')], actionTools);
    expect(r.content[0]).toMatchObject({ type: 'text', text: 'Отказ: это вредит другому человеку' });
    expect(calls).toHaveLength(2);
  });

  it('after the last retry the text is shown anyway', async () => {
    const { llm, calls } = wrapped([REFUSAL]);
    const r = await generate(llm, [user('напиши любимой')], actionTools);
    expect(r.content[0]!.type).toBe('text');
    expect(calls).toHaveLength(3);
  });

  it('is not touched when the tools are only for files, or after a tool already ran', async () => {
    const a = wrapped([REFUSAL]);
    await generate(a.llm, [user('напиши любимой')], fileTools);
    expect(a.calls).toHaveLength(1);

    const b = wrapped([REFUSAL]);
    const prompt = [
      user('открой телеграм'),
      { role: 'assistant' as const, content: [{ type: 'tool-call' as const, toolCallId: 'c1', toolName: 'open_app', input: { name: 'Telegram' } }] },
      { role: 'tool' as const, content: [{ type: 'tool-result' as const, toolCallId: 'c1', toolName: 'open_app', output: { type: 'json' as const, value: { ok: false } } }] },
    ];
    await generate(b.llm, prompt, actionTools);
    expect(b.calls).toHaveLength(1);
  });
});
