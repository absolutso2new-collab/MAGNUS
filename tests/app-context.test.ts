import { describe, expect, it } from 'vitest';
import { buildContext } from '../src/app/main/context.js';
import type { ChatMessage } from '../src/app/shared/chat.js';

let id = 0;
const msg = (role: 'user' | 'assistant', text: string, over: Partial<ChatMessage> = {}): ChatMessage => ({
  id: ++id,
  ts: id,
  role,
  text,
  private: false,
  status: 'ok',
  ...over,
});
/** a question and its answer; the answer inherits the private flag */
const pair = (q: string, a: string, priv = false): ChatMessage[] => [msg('user', q, { private: priv }), msg('assistant', a, { private: priv })];

const texts = (ctx: { content: string }[]) => ctx.map((m) => m.content);

describe('buildContext: privacy rule', () => {
  const history = [...pair('открытый вопрос 1', 'открытый ответ 1'), ...pair('СЕКРЕТНЫЙ вопрос', 'СЕКРЕТНЫЙ ответ', true), ...pair('открытый вопрос 2', 'открытый ответ 2')];

  it('a cloud request never contains a private message or the answer to it', () => {
    const ctx = buildContext(history, 'новый вопрос', { private: false });
    expect(JSON.stringify(ctx)).not.toContain('СЕКРЕТНЫЙ');
    expect(texts(ctx)).toEqual(['открытый вопрос 1', 'открытый ответ 1', 'открытый вопрос 2', 'открытый ответ 2', 'новый вопрос']);
  });

  it('a private request sees everything', () => {
    const ctx = buildContext(history, 'приватный вопрос', { private: true });
    expect(JSON.stringify(ctx)).toContain('СЕКРЕТНЫЙ вопрос');
    expect(JSON.stringify(ctx)).toContain('СЕКРЕТНЫЙ ответ');
    expect(ctx.at(-1)).toEqual({ role: 'user', content: 'приватный вопрос' });
  });

  it('an assistant message flagged private is excluded even if the flag of its question was lost', () => {
    const h = [msg('user', 'вопрос', { private: false }), msg('assistant', 'ПРИВАТНЫЙ ОТВЕТ', { private: true })];
    expect(JSON.stringify(buildContext(h, 'x', { private: false }))).not.toContain('ПРИВАТНЫЙ ОТВЕТ');
  });

  it('the privacy filter runs before the limit: private messages do not push public ones out', () => {
    const h = [...pair('публичный', 'ответ'), ...pair('п1', 'а1', true), ...pair('п2', 'а2', true), ...pair('п3', 'а3', true)];
    const ctx = buildContext(h, 'q', { private: false, limit: 10 });
    expect(texts(ctx)).toEqual(['публичный', 'ответ', 'q']);
  });
});

describe('buildContext: size rules', () => {
  it('keeps the last 10 eligible messages, then the new one', () => {
    const h = Array.from({ length: 8 }, (_, i) => pair(`q${i}`, `a${i}`)).flat(); // 16 messages
    const ctx = buildContext(h, 'now', { private: false });
    expect(ctx).toHaveLength(11);
    expect(texts(ctx)[0]).toBe('q3');
    expect(ctx.at(-1)).toEqual({ role: 'user', content: 'now' });
  });

  it('drops the oldest messages when the text is too long, but never the new message', () => {
    const h = [...pair('a'.repeat(400), 'b'.repeat(400)), ...pair('c'.repeat(400), 'd'.repeat(400))];
    const ctx = buildContext(h, 'новый', { private: false, maxChars: 1000 });
    expect(texts(ctx)).toEqual(['c'.repeat(400), 'd'.repeat(400), 'новый']);
    const huge = 'x'.repeat(5000);
    expect(buildContext(h, huge, { private: false, maxChars: 1000 })).toEqual([{ role: 'user', content: huge }]);
  });

  it('skips stopped and failed answers (partial text is not context)', () => {
    const h = [msg('user', 'q'), msg('assistant', 'частичный', { status: 'stopped' }), msg('user', 'q2'), msg('assistant', 'ошибка', { status: 'error' })];
    expect(texts(buildContext(h, 'now', { private: false }))).toEqual(['q', 'q2', 'now']);
  });

  it('works with an empty history', () => {
    expect(buildContext([], 'привет', { private: false })).toEqual([{ role: 'user', content: 'привет' }]);
  });
});
