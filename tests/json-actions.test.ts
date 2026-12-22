import { wrapLanguageModel } from 'ai';
import { describe, expect, it } from 'vitest';
import { JsonActionError, jsonActionsMiddleware, parseAction, validateAgainstSchema } from '../src/core/json-actions.js';

const tools = [
  {
    type: 'function' as const,
    name: 'read_file',
    description: 'Reads a file',
    inputSchema: { type: 'object', properties: { path: { type: 'string', minLength: 1 } }, required: ['path'], additionalProperties: false },
  },
  {
    type: 'function' as const,
    name: 'list_dir',
    description: 'Lists a folder',
    inputSchema: { type: 'object', properties: { path: { type: 'string' }, depth: { type: 'integer', minimum: 1, maximum: 3 } }, required: ['path'] },
  },
];

const usage = { inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 5, text: 5, reasoning: undefined } };

/** A fake Ollama model: gives the texts in turn and remembers what it was asked. */
function fake(texts: string[]) {
  const calls: any[] = [];
  let i = 0;
  const next = () => texts[Math.min(i++, texts.length - 1)] ?? '';
  const model = {
    specificationVersion: 'v4' as const,
    provider: 'fake',
    modelId: 'qwen-fake',
    supportedUrls: {},
    doGenerate: async (params: any) => {
      calls.push(params);
      return { content: [{ type: 'text' as const, text: next() }], finishReason: { unified: 'stop' as const, raw: 'stop' }, usage, warnings: [] };
    },
    doStream: async () => {
      throw new Error('the adapter must not stream through the inner model');
    },
  };
  return { model: model as never, calls };
}

const wrapped = (texts: string[], maxRetries = 2) => {
  const f = fake(texts);
  return { ...f, llm: wrapLanguageModel({ model: f.model, middleware: jsonActionsMiddleware({ maxRetries }) }) };
};
const userPrompt = (text: string) => [{ role: 'user' as const, content: [{ type: 'text' as const, text }] }];
const generate = (llm: any, prompt: any[] = userPrompt('покажи файлы'), withTools = true) => llm.doGenerate({ prompt, ...(withTools ? { tools } : {}) });
const readStream = async (llm: any, prompt = userPrompt('привет')) => {
  const { stream } = await llm.doStream({ prompt, tools });
  const parts: any[] = [];
  const reader = stream.getReader();
  for (;;) {
    const r = await reader.read();
    if (r.done) break;
    parts.push(r.value);
  }
  return parts;
};

describe('parseAction', () => {
  it('reads a call, an answer and a refusal', () => {
    expect(parseAction('{"action":"call","tool":"read_file","args":{"path":"a.txt"}}', tools)).toEqual({ ok: true, action: { kind: 'call', tool: 'read_file', args: { path: 'a.txt' } } });
    expect(parseAction('{"action":"final","text":"Готово"}', tools)).toEqual({ ok: true, action: { kind: 'final', text: 'Готово' } });
    expect(parseAction('{"action":"refuse","reason":"нельзя"}', tools)).toEqual({ ok: true, action: { kind: 'final', text: 'Отказ: нельзя' } });
  });

  it('finds the object inside a code fence or after chatter', () => {
    const a = parseAction('Хорошо, вот действие:\n```json\n{"action":"call","tool":"list_dir","args":{"path":"D:\\\\"}}\n```', tools);
    expect(a).toMatchObject({ ok: true, action: { kind: 'call', tool: 'list_dir' } });
    expect(parseAction('текст {"action":"final","text":"a {b} c"} хвост', tools)).toEqual({ ok: true, action: { kind: 'final', text: 'a {b} c' } });
  });

  it('plain text without any JSON is a plain answer', () => {
    expect(parseAction('Привет! Чем помочь?', tools)).toEqual({ ok: true, action: { kind: 'final', text: 'Привет! Чем помочь?' } });
  });

  it.each([
    ['{"action":"call","tool":"read_file","args":{"path":"a.txt"', 'не закрыт'],
    ['{"action":"call","tool":"rm_rf","args":{}}', 'нет инструмента'],
    ['{"action":"call","tool":"read_file","args":{}}', 'path'],
    ['{"action":"call","tool":"read_file","args":{"path":5}}', 'path'],
    ['{"action":"call","tool":"read_file","args":{"path":"a","extra":1}}', 'extra'],
    ['{"action":"call","tool":"list_dir","args":{"path":"a","depth":9}}', 'depth'],
    ['{"action":"dance"}', 'action'],
    ['{"tool":"read_file"}', 'path'],
    ['{"action":"call","tool":"read_file"}', 'path'],
    ['{"action":"final"}', 'text'],
    ['[1,2,3]', 'объект'],
  ])('refuses %s with a reason that names the problem', (text, word) => {
    const r = parseAction(text, tools);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain(word);
  });
});

describe('validateAgainstSchema', () => {
  it('checks types, required keys, enums, bounds and extra keys', () => {
    const schema = { type: 'object', properties: { mode: { type: 'string', enum: ['a', 'b'] }, n: { type: 'number', minimum: 0 }, tags: { type: 'array', items: { type: 'string' } } }, required: ['mode'], additionalProperties: false };
    expect(validateAgainstSchema(schema, { mode: 'a', n: 1, tags: ['x'] })).toBeUndefined();
    expect(validateAgainstSchema(schema, { mode: 'c' })).toMatch(/mode/);
    expect(validateAgainstSchema(schema, { n: 1 })).toMatch(/mode/);
    expect(validateAgainstSchema(schema, { mode: 'a', n: -1 })).toMatch(/n/);
    expect(validateAgainstSchema(schema, { mode: 'a', tags: [1] })).toMatch(/tags/);
    expect(validateAgainstSchema(schema, { mode: 'a', z: 1 })).toMatch(/z/);
    expect(validateAgainstSchema({}, 5)).toBeUndefined();
  });
});

describe('the adapter: a correct call', () => {
  it('turns the JSON of the model into a real tool call and tells the model the protocol', async () => {
    const { llm, calls } = wrapped(['{"action":"call","tool":"read_file","args":{"path":"notes.txt"}}']);
    const r = await generate(llm);
    expect(r.content).toHaveLength(1);
    expect(r.content[0]).toMatchObject({ type: 'tool-call', toolName: 'read_file', input: '{"path":"notes.txt"}' });
    expect(typeof r.content[0].toolCallId).toBe('string');
    expect(r.finishReason.unified).toBe('tool-calls');
    expect(calls).toHaveLength(1);
    expect(calls[0].tools).toBeUndefined();
    const system = calls[0].prompt.find((m: any) => m.role === 'system').content as string;
    expect(system).toContain('read_file');
    expect(system).toContain('list_dir');
    expect(system).toContain('"action"');
  });

  it('streams the same thing as parts', async () => {
    const { llm } = wrapped(['{"action":"call","tool":"list_dir","args":{"path":"D:\\\\"}}']);
    const parts = await readStream(llm);
    expect(parts.map((p) => p.type)).toEqual(['stream-start', 'tool-call', 'finish']);
    expect(parts[1]).toMatchObject({ toolName: 'list_dir' });
    expect(parts[2].finishReason.unified).toBe('tool-calls');
  });

  it('an answer comes back as text and ends the turn', async () => {
    const { llm } = wrapped(['{"action":"final","text":"Найдено 3 файла"}']);
    const parts = await readStream(llm);
    expect(parts.map((p) => p.type)).toEqual(['stream-start', 'text-start', 'text-delta', 'text-end', 'finish']);
    expect(parts.find((p) => p.type === 'text-delta').delta).toBe('Найдено 3 файла');
    expect(parts.at(-1).finishReason.unified).toBe('stop');
  });

  it('the earlier calls and their results go back to the model as plain text, not as tool messages', async () => {
    const { llm, calls } = wrapped(['{"action":"final","text":"ок"}']);
    const prompt = [
      ...userPrompt('прочитай a.txt'),
      { role: 'assistant' as const, content: [{ type: 'tool-call' as const, toolCallId: 'c1', toolName: 'read_file', input: { path: 'a.txt' } }] },
      { role: 'tool' as const, content: [{ type: 'tool-result' as const, toolCallId: 'c1', toolName: 'read_file', output: { type: 'json' as const, value: { content: 'привет' } } }] },
    ];
    await generate(llm, prompt);
    const sent = calls[0].prompt;
    expect(sent.some((m: any) => m.role === 'tool')).toBe(false);
    const text = JSON.stringify(sent);
    expect(text).toContain('read_file');
    expect(text).toContain('привет');
    expect(text).not.toContain('"type":"tool-call"');
  });

  it('without tools the model is not touched at all', async () => {
    const { llm, calls } = wrapped(['просто текст']);
    const r = await generate(llm, userPrompt('привет'), false);
    expect(r.content[0]).toMatchObject({ type: 'text', text: 'просто текст' });
    expect(calls[0].prompt.some((m: any) => m.role === 'system')).toBe(false);
  });
});

describe('the adapter: a wrong answer', () => {
  it('invalid JSON is sent back with the reason; the second try works', async () => {
    const { llm, calls } = wrapped(['{"action":"call","tool":"read_file","args":{"path":"a.txt"', '{"action":"call","tool":"read_file","args":{"path":"a.txt"}}']);
    const r = await generate(llm);
    expect(r.content[0]).toMatchObject({ type: 'tool-call', toolName: 'read_file' });
    expect(calls).toHaveLength(2);
    const hint = JSON.stringify(calls[1].prompt.at(-1));
    expect(hint).toMatch(/не принят|неверн/i);
    expect(calls[1].prompt.some((m: any) => m.role === 'assistant' && String(m.content[0].text).includes('"tool":"read_file"'))).toBe(true); // the bad answer is shown back
  });

  it('a call of a tool that does not exist, or with bad arguments, is a wrong answer too', async () => {
    const { llm, calls } = wrapped(['{"action":"call","tool":"format_disk","args":{}}', '{"action":"call","tool":"read_file","args":{"path":3}}', '{"action":"final","text":"не смог"}']);
    const r = await generate(llm);
    expect(r.content[0]).toMatchObject({ type: 'text', text: 'не смог' });
    expect(calls).toHaveLength(3);
  });

  it('after the last try there is a clear error, not a made-up call; the usage of all tries is not lost', async () => {
    const { llm, calls } = wrapped(['{"action":"call"', '{"action":"call"', '{"action":"call"'], 2);
    await expect(generate(llm)).rejects.toThrow(JsonActionError);
    await expect(generate(llm)).rejects.toThrow(/не смогла сформировать корректное действие/);
    expect(calls).toHaveLength(6);
  });

  it('the error also comes out of the stream', async () => {
    const { llm } = wrapped(['{', '{', '{'], 2);
    await expect(readStream(llm)).rejects.toThrow(/корректное действие/);
  });

  it('with no retries allowed the first wrong answer is the error', async () => {
    const { llm, calls } = wrapped(['{"action":"call"'], 0);
    await expect(generate(llm)).rejects.toThrow(JsonActionError);
    expect(calls).toHaveLength(1);
  });
});

describe('the adapter: a loop and a refusal', () => {
  const call = (n: number) => ({ role: 'assistant' as const, content: [{ type: 'tool-call' as const, toolCallId: `c${n}`, toolName: 'read_file', input: { path: 'a.txt' } }] });
  const result = (n: number) => ({ role: 'tool' as const, content: [{ type: 'tool-result' as const, toolCallId: `c${n}`, toolName: 'read_file', output: { type: 'text' as const, value: 'то же самое' } }] });

  it('the same call a third time is a loop and stops with a clear error', async () => {
    const { llm } = wrapped(['{"action":"call","tool":"read_file","args":{"path":"a.txt"}}']);
    const prompt = [...userPrompt('x'), call(1), result(1), call(2), result(2)];
    await expect(generate(llm, prompt)).rejects.toThrow(/зациклилась/);
  });

  it('a different argument, or the same call only once before, is not a loop', async () => {
    const a = wrapped(['{"action":"call","tool":"read_file","args":{"path":"b.txt"}}']);
    await expect(generate(a.llm, [...userPrompt('x'), call(1), result(1), call(2), result(2)])).resolves.toBeTruthy();
    const b = wrapped(['{"action":"call","tool":"read_file","args":{"path":"a.txt"}}']);
    await expect(generate(b.llm, [...userPrompt('x'), call(1), result(1)])).resolves.toBeTruthy();
  });

  it('a refusal of the model is an answer with the reason, no retries', async () => {
    const { llm, calls } = wrapped(['{"action":"refuse","reason":"это опасно"}']);
    const r = await generate(llm);
    expect(r.content[0]).toMatchObject({ type: 'text', text: 'Отказ: это опасно' });
    expect(calls).toHaveLength(1);
  });

  it('a plain spoken refusal is an answer too', async () => {
    const { llm, calls } = wrapped(['Извините, я не могу этого сделать.']);
    const r = await generate(llm);
    expect(r.content[0]).toMatchObject({ type: 'text', text: 'Извините, я не могу этого сделать.' });
    expect(calls).toHaveLength(1);
  });
});
