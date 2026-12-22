import { describe, expect, it, vi } from 'vitest';
import { createComputerTools } from '../src/mastra/computer-tools.js';
import { inventedChat, noteRequest, quickRunDone } from '../src/mastra/quick-stop.js';

describe('inventedChat: a @username, a link or a phone number must come from the owner', () => {
  it('refuses a handle that the owner never wrote, and points to ask_owner or to the word he said', () => {
    noteRequest('открой аурограм разверни и напиши любимой что я её люблю');
    const why = inventedChat('@w3ritt');
    expect(why).toBeTypeOf('string');
    expect(why).toContain('ask_owner');
    expect(why).toContain('любимая');
    expect(inventedChat('https://t.me/some_chat')).toBeTypeOf('string');
    expect(inventedChat('+7 912 345-67-89')).toBeTypeOf('string');
  });

  it('lets through what the owner wrote in this conversation or in a note', () => {
    noteRequest('напиши ей', 'открой чат @alina_love\nнапиши ей\nЛюбимая — Алина, номер +79123456789');
    expect(inventedChat('@alina_love')).toBeUndefined();
    expect(inventedChat('alina_love')).toBeUndefined();
    expect(inventedChat('+7 912 345 67 89')).toBeUndefined();
  });

  it('a name or a word is a search in the messenger and is never refused', () => {
    noteRequest('напиши любимой');
    expect(inventedChat('любимая')).toBeUndefined();
    expect(inventedChat('Алина')).toBeUndefined();
    expect(inventedChat('Избранное')).toBeUndefined();
  });
});

describe('opening a chat is not the end when the owner asked to write', () => {
  it('telegram_open goes on, telegram_send ends', () => {
    noteRequest('открой чат с любимой и напиши ей привет');
    const step = (tool: string) => [{ toolCalls: [{ toolName: tool, toolCallId: 'c', input: {} }], toolResults: [{ toolName: tool, toolCallId: 'c', output: { ok: true, text: 'ok' } }] }];
    expect(quickRunDone(step('telegram_open'))).toBe(false);
    expect(quickRunDone(step('telegram_send'))).toBe(true);
  });
});

describe('the tool itself', () => {
  const ctx = { requestContext: { get: (k: string) => (k === 'taskId' ? 'r1' : k === 'private' ? true : undefined) }, agent: { toolCallId: 'c1' } };
  const run = async (chat: string) => {
    const call = vi.fn(async () => ({ ok: true, text: 'Открыт чат.' }));
    const tools = createComputerTools({ bridge: { call } as never });
    const out = await (tools.telegram_open as unknown as { execute: (i: unknown, c: unknown) => Promise<{ ok: boolean; text: string }> }).execute({ chat }, ctx);
    return { out, call };
  };

  it('does not send an invented handle to Telegram', async () => {
    noteRequest('напиши любимой что я её люблю');
    const { out, call } = await run('@w3ritt');
    expect(out.ok).toBe(false);
    expect(call).not.toHaveBeenCalled();
  });

  it('sends the word of the owner', async () => {
    noteRequest('напиши любимой что я её люблю');
    const { out, call } = await run('любимая');
    expect(out.ok).toBe(true);
    expect(call).toHaveBeenCalledTimes(1);
  });
});
