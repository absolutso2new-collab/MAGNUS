import { generateText, streamText, tool } from 'ai';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { CLOUD_PRESETS, presetById } from '../src/config/provider-presets.js';
import { loadConfig } from '../src/config/providers.js';
import { createHostGuardFetch } from '../src/core/host-guard.js';
import { createModelFactories } from '../src/core/model-factories.js';

// P3: DeepSeek and OpenRouter through the OpenAI-compatible adapter. No real network: every request goes to a fake fetch.

const KEY_DS = 'sk-ds-FAKEKEY-1234567890abcdef';
const KEY_OR = 'sk-or-v1-FAKEKEY-1234567890abcdef';
const env = { DEEPSEEK_API_KEY: KEY_DS, OPENROUTER_API_KEY: KEY_OR } as NodeJS.ProcessEnv;
const cfg = () => loadConfig({ ...env, OPENROUTER_MODEL: 'openai/some-model', MAGNUS_PROVIDER_ORDER: 'deepseek,openrouter' }, 'C:\\proj');

interface Seen {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  raw: string;
}

const completion = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    id: 'c1',
    object: 'chat.completion',
    created: 1,
    model: 'm',
    choices: [{ index: 0, message: { role: 'assistant', content: 'привет' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 11, completion_tokens: 5, total_tokens: 16 },
    ...over,
  });

function fakeFetch(respond: (seen: Seen) => Response) {
  const seen: Seen[] = [];
  const f = (async (input: unknown, init?: RequestInit) => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
    const raw = typeof init?.body === 'string' ? init.body : '';
    const s: Seen = { url: String(input), method: String(init?.method ?? 'GET'), headers, body: raw ? (JSON.parse(raw) as Record<string, unknown>) : {}, raw };
    seen.push(s);
    return respond(s);
  }) as unknown as typeof fetch;
  return { f, seen };
}
const json = (body: string, status = 200) => new Response(body, { status, headers: { 'content-type': 'application/json' } });

describe('the registry has both providers with fixed addresses', () => {
  it('DeepSeek and OpenRouter are cloud providers that need the owner\'s consent, with an https base address on their own host', () => {
    for (const id of ['deepseek', 'openrouter']) {
      const p = presetById(id)!;
      expect(p, id).toBeDefined();
      expect(p.needsConsent).toBe(true);
      expect(new URL(p.baseUrl).protocol).toBe('https:');
      expect(new URL(p.baseUrl).hostname).toBe(p.host);
    }
    expect(presetById('deepseek')).toMatchObject({ baseUrl: 'https://api.deepseek.com', keyName: 'DEEPSEEK_API_KEY', defaultModel: 'deepseek-flash' });
    expect(presetById('openrouter')).toMatchObject({ baseUrl: 'https://openrouter.ai/api/v1', keyName: 'OPENROUTER_API_KEY', defaultModel: '' });
  });

  it('the old providers keep working without consent', () => {
    expect(presetById('gemini')!.needsConsent).toBe(false);
    expect(presetById('groq')!.needsConsent).toBe(false);
    for (const p of CLOUD_PRESETS) expect(new URL(p.baseUrl).hostname, p.id).toBe(p.host);
  });

  it('OpenRouter has no default model: with a key but no chosen model it is skipped, with a reason', () => {
    const noModel = loadConfig({ OPENROUTER_API_KEY: KEY_OR, MAGNUS_PROVIDER_ORDER: 'openrouter' }, 'C:\\proj');
    expect(noModel.providers.map((p) => p.id)).toEqual(['ollama']);
    expect(noModel.skipped).toEqual([{ id: 'openrouter', reason: 'no OPENROUTER_MODEL' }]);
    const withModel = loadConfig({ OPENROUTER_API_KEY: KEY_OR, OPENROUTER_MODEL: 'a/b', MAGNUS_PROVIDER_ORDER: 'openrouter' }, 'C:\\proj');
    expect(withModel.providers.map((p) => `${p.id}:${p.model}`)).toEqual(['openrouter:a/b', 'ollama:reecdev/qwen3.5-lowvram:9b']);
  });

  it('the default order has them after Groq: with a key (and, for OpenRouter, a model) they are in use; the consent is checked in main, before the key reaches the agent', () => {
    const cfgDefault = loadConfig({ ...env, OPENROUTER_MODEL: 'a/b' }, 'C:\\proj');
    expect(cfgDefault.providers.map((p) => p.id)).toEqual(['deepseek', 'openrouter', 'ollama']);
  });

  it('the secrets of the config include both keys (for the log scrubbers)', () => {
    expect(cfg().secrets).toEqual(expect.arrayContaining([KEY_DS, KEY_OR]));
  });
});

describe('DeepSeek request', () => {
  it('goes to the chat completions address with the key as a Bearer header, the chosen model and nothing extra', async () => {
    const { f, seen } = fakeFetch(() => json(completion()));
    const model = createModelFactories(cfg(), env).deepseek('deepseek-flash', { fetch: f });
    const r = await generateText({ model: model as never, prompt: 'Скажи привет' });
    expect(r.text).toBe('привет');
    expect(seen).toHaveLength(1);
    const s = seen[0]!;
    expect(s.url).toBe('https://api.deepseek.com/chat/completions');
    expect(s.method).toBe('POST');
    expect(s.headers['authorization']).toBe(`Bearer ${KEY_DS}`);
    expect(s.headers['content-type']).toMatch(/application\/json/);
    expect(s.body['model']).toBe('deepseek-flash');
    expect(JSON.stringify(s.body['messages'])).toContain('Скажи привет');
    // nothing that tells who we are, no outside fields
    for (const h of Object.keys(s.headers)) expect(h, h).not.toMatch(/referer|x-openrouter|x-title|cookie/i);
    expect(s.body['provider']).toBeUndefined();
  });

  it('the key is only in the header: not in the address, not in the body', async () => {
    const { f, seen } = fakeFetch(() => json(completion()));
    await generateText({ model: createModelFactories(cfg(), env).deepseek('deepseek-flash', { fetch: f }) as never, prompt: 'x' });
    expect(seen[0]!.url).not.toContain(KEY_DS);
    expect(seen[0]!.raw).not.toContain(KEY_DS);
  });

  it('the answer and the token count are read back', async () => {
    const { f } = fakeFetch(() => json(completion()));
    const r = await generateText({ model: createModelFactories(cfg(), env).deepseek('deepseek-flash', { fetch: f }) as never, prompt: 'x' });
    expect(r.usage.inputTokens).toBe(11);
    expect(r.usage.outputTokens).toBe(5);
  });

  it('a streamed answer arrives piece by piece', async () => {
    const sse = [
      `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { role: 'assistant', content: 'при' } }] })}\n\n`,
      `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { content: 'вет' }, finish_reason: 'stop' }] })}\n\n`,
      `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', choices: [], usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } })}\n\n`,
      'data: [DONE]\n\n',
    ].join('');
    const { f, seen } = fakeFetch(() => new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } }));
    const r = streamText({ model: createModelFactories(cfg(), env).deepseek('deepseek-flash', { fetch: f }) as never, prompt: 'x' });
    let text = '';
    for await (const part of r.textStream) text += part;
    expect(text).toBe('привет');
    expect(seen[0]!.body['stream']).toBe(true);
  });

  it('a tool call comes back as a tool call with its arguments', async () => {
    const { f, seen } = fakeFetch(() =>
      json(
        completion({
          choices: [{ index: 0, message: { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'list_dir', arguments: '{"path":"."}' } }] }, finish_reason: 'tool_calls' }],
        }),
      ),
    );
    const r = await generateText({
      model: createModelFactories(cfg(), env).deepseek('deepseek-flash', { fetch: f }) as never,
      prompt: 'покажи файлы',
      tools: { list_dir: tool({ description: 'list', inputSchema: z.object({ path: z.string() }) }) },
    });
    expect(r.toolCalls).toHaveLength(1);
    expect(r.toolCalls[0]).toMatchObject({ toolName: 'list_dir', input: { path: '.' } });
    const sentTools = seen[0]!.body['tools'] as Array<{ function: { name: string } }>;
    expect(sentTools.map((t) => t.function.name)).toEqual(['list_dir']);
  });

  it('an error answer carries no key (neither the message nor the request that is attached to it)', async () => {
    const { f } = fakeFetch(() => json(JSON.stringify({ error: { message: 'Authentication Fails', type: 'authentication_error' } }), 401));
    const err = await generateText({ model: createModelFactories(cfg(), env).deepseek('deepseek-flash', { fetch: f }) as never, prompt: 'x', maxRetries: 0 }).catch((e: unknown) => e as { message: string; statusCode?: number; requestBodyValues?: unknown });
    expect((err as { statusCode?: number }).statusCode).toBe(401);
    expect(String((err as Error).message)).not.toContain(KEY_DS);
    expect(JSON.stringify((err as { requestBodyValues?: unknown }).requestBodyValues ?? {})).not.toContain(KEY_DS);
  });
});

describe('OpenRouter request', () => {
  it('goes to its address with the key, the slug as it is, and asks providers that do not collect data (data_collection: deny)', async () => {
    const { f, seen } = fakeFetch(() => json(completion()));
    const model = createModelFactories(cfg(), env).openrouter('openai/some-model', { fetch: f });
    await generateText({ model: model as never, prompt: 'x' });
    const s = seen[0]!;
    expect(s.url).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect(s.headers['authorization']).toBe(`Bearer ${KEY_OR}`);
    expect(s.body['model']).toBe('openai/some-model');
    expect(s.body['provider']).toEqual({ data_collection: 'deny' });
    for (const h of Object.keys(s.headers)) expect(h, h).not.toMatch(/referer|x-openrouter|x-title|cookie/i);
    expect(s.raw).not.toContain(KEY_OR);
  });

  it('the "deny" cannot be switched off by the request: it is set for every request, over anything the caller put in', async () => {
    const { f, seen } = fakeFetch(() => json(completion()));
    const model = createModelFactories(cfg(), env).openrouter('a/b', { fetch: f });
    await generateText({ model: model as never, prompt: 'x', providerOptions: { openrouter: { provider: { data_collection: 'allow' } } } as never });
    expect(seen[0]!.body['provider']).toEqual({ data_collection: 'deny' });
  });
});

describe('the host guard in front of them', () => {
  it('each provider may call only its own host, even if the address in the request is another one', async () => {
    const { f, seen } = fakeFetch(() => json(completion()));
    const guarded = createHostGuardFetch({ allowedHosts: [presetById('deepseek')!.host], baseFetch: f });
    await generateText({ model: createModelFactories(cfg(), env).deepseek('deepseek-flash', { fetch: guarded }) as never, prompt: 'x' });
    expect(seen).toHaveLength(1);
    // the same model object pointed at another host would be refused before sending
    const wrong = createHostGuardFetch({ allowedHosts: ['openrouter.ai'], baseFetch: f });
    await expect(generateText({ model: createModelFactories(cfg(), env).deepseek('deepseek-flash', { fetch: wrong }) as never, prompt: 'x', maxRetries: 0 })).rejects.toBeTruthy();
    expect(seen).toHaveLength(1);
  });

  it('a fetch that fails does not leak the key in its error text through the factory', async () => {
    const failing = vi.fn(async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    const err = await generateText({ model: createModelFactories(cfg(), env).deepseek('deepseek-flash', { fetch: failing }) as never, prompt: 'x', maxRetries: 0 }).catch((e: unknown) => e);
    expect(String((err as Error).message)).not.toContain(KEY_DS);
  });
});
