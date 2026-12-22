import { describe, expect, it } from 'vitest';
import { parseAction } from '../src/core/json-actions.js';

const tools = [
  { name: 'telegram_send', inputSchema: { type: 'object', properties: { chat: { type: 'string' }, text: { type: 'string' } }, required: ['chat', 'text'] } },
  { name: 'list_windows', inputSchema: { type: 'object', properties: {} } },
];

describe('a small model that gets the shape a little wrong is still understood', () => {
  it('a call with no "action" at all', () => {
    expect(parseAction('{"tool":"telegram_send","args":{"chat":"любим","text":"привет"}}', tools)).toEqual({ ok: true, action: { kind: 'call', tool: 'telegram_send', args: { chat: 'любим', text: 'привет' } } });
  });

  it('the shape of other APIs: name and arguments, as an object or as a JSON string', () => {
    expect(parseAction('{"name":"telegram_send","arguments":{"chat":"a","text":"b"}}', tools)).toMatchObject({ ok: true, action: { kind: 'call', tool: 'telegram_send' } });
    expect(parseAction('{"action":"call","tool":"telegram_send","arguments":"{\\"chat\\":\\"a\\",\\"text\\":\\"b\\"}"}', tools)).toMatchObject({ ok: true, action: { kind: 'call', args: { chat: 'a', text: 'b' } } });
  });

  it('a synonym of "call", of "final" and of "refuse" in the action field', () => {
    expect(parseAction('{"action":"tool_call","tool":"list_windows","args":{}}', tools)).toMatchObject({ ok: true, action: { kind: 'call', tool: 'list_windows' } });
    expect(parseAction('{"action":"answer","text":"Готово"}', tools)).toEqual({ ok: true, action: { kind: 'final', text: 'Готово' } });
    expect(parseAction('{"action":"decline","reason":"нельзя"}', tools)).toEqual({ ok: true, action: { kind: 'final', text: 'Отказ: нельзя' } });
  });

  it('an answer with no "action": a text, an answer or a message field', () => {
    expect(parseAction('{"text":"Привет!"}', tools)).toEqual({ ok: true, action: { kind: 'final', text: 'Привет!' } });
    expect(parseAction('{"answer":"Открыто"}', tools)).toEqual({ ok: true, action: { kind: 'final', text: 'Открыто' } });
    expect(parseAction('{"message":"Открыто"}', tools)).toEqual({ ok: true, action: { kind: 'final', text: 'Открыто' } });
  });

  it('a call of a tool with no arguments may leave "args" out', () => {
    expect(parseAction('{"action":"call","tool":"list_windows"}', tools)).toEqual({ ok: true, action: { kind: 'call', tool: 'list_windows', args: {} } });
  });

  it('what is wrong is still refused: an unknown tool, bad arguments, an unknown action, an empty object', () => {
    expect(parseAction('{"tool":"nope","args":{}}', tools).ok).toBe(false);
    expect(parseAction('{"tool":"telegram_send","args":{"chat":"a"}}', tools).ok).toBe(false);
    expect(parseAction('{"action":"dance"}', tools).ok).toBe(false);
    expect(parseAction('{}', tools).ok).toBe(false);
  });
});
