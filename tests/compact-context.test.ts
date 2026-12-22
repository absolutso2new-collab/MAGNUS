import { describe, expect, it } from 'vitest';
import { buildContext } from '../src/app/main/context.js';
import { COMPACT_MARK, isCompactMarker, lastCompactIndex, summaryOf } from '../src/app/shared/compact.js';
import type { ChatMessage } from '../src/app/shared/chat.js';
import { buildGauge } from '../src/app/shared/context-gauge.js';

let id = 0;
const msg = (role: ChatMessage['role'], text: string, over: Partial<ChatMessage> = {}): ChatMessage => ({ id: ++id, ts: id, role, text, private: false, status: 'ok', ...over });
const marker = (summary: string, over: Partial<ChatMessage> = {}) => msg('system', `${COMPACT_MARK}\n${summary}`, over);

describe('the row of a compression', () => {
  it('is a system row that starts with the mark; the summary is what follows', () => {
    const m = marker('Владелец открыл ютуб.');
    expect(isCompactMarker(m)).toBe(true);
    expect(summaryOf(m.text)).toBe('Владелец открыл ютуб.');
    expect(isCompactMarker(msg('system', 'Диалог сжат'))).toBe(false);
    expect(isCompactMarker(msg('user', `${COMPACT_MARK}\nx`))).toBe(false);
    expect(lastCompactIndex([msg('user', 'a'), marker('s1'), msg('user', 'b'), marker('s2')])).toBe(3);
    expect(lastCompactIndex([msg('user', 'a')])).toBe(-1);
  });
});

describe('what the model gets after a compression', () => {
  it('the summary as a note first, then only the messages after it; the earlier ones stay in the chat but go nowhere', () => {
    const history = [msg('user', 'старый вопрос'), msg('assistant', 'старый ответ'), marker('Владелец открыл ютуб и искал видео.'), msg('user', 'новый вопрос'), msg('assistant', 'новый ответ')];
    const ctx = buildContext(history, 'что дальше?', { private: true });
    expect(ctx.map((m) => m.role)).toEqual(['user', 'user', 'assistant', 'user']);
    expect(ctx[0]!.content).toContain('Владелец открыл ютуб и искал видео.');
    expect(ctx[0]!.content).toMatch(/справка, а не просьба/);
    expect(JSON.stringify(ctx)).not.toContain('старый вопрос');
    expect(ctx.at(-1)!.content).toBe('что дальше?');
  });

  it('the summary stays first even when the budget cuts the rest', () => {
    const history = [marker('Сводка.'), ...Array.from({ length: 12 }, (_, i) => msg(i % 2 === 0 ? 'user' : 'assistant', `сообщение ${i} ${'x'.repeat(900)}`))];
    const ctx = buildContext(history, 'вопрос', { private: true });
    expect(ctx[0]!.content).toContain('Сводка.');
    expect(ctx.length).toBeLessThan(13);
  });

  it('the last of several compressions counts, and a summary of a private dialog never goes to the cloud', () => {
    const history = [marker('старая сводка'), msg('user', 'между'), marker('новая сводка', { private: true }), msg('user', 'после', { private: true })];
    expect(buildContext(history, 'q', { private: true })[0]!.content).toContain('новая сводка');
    const cloud = buildContext(history, 'q', { private: false });
    expect(JSON.stringify(cloud)).not.toContain('новая сводка');
    expect(cloud.map((m) => m.content)).not.toContain('после');
  });

  it('with no compression nothing changes', () => {
    const ctx = buildContext([msg('user', 'a'), msg('assistant', 'b')], 'c', { private: true });
    expect(ctx.map((m) => m.content)).toEqual(['a', 'b', 'c']);
  });
});

describe('the gauge after a compression', () => {
  it('counts the summary and what came after it, not the earlier messages', () => {
    const before = [msg('user', 'x'.repeat(3000)), msg('assistant', 'y'.repeat(3000))];
    const g = buildGauge({ messages: [...before, marker('s'.repeat(300)), msg('user', 'z'.repeat(30))], measured: null });
    expect(g.parts.find((p) => p.id === 'dialog')!.tokens).toBeLessThan(150);
  });
});

