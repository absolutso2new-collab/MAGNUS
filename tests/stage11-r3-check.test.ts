import { describe, expect, it, vi } from 'vitest';
import { checkLocalModel } from '../src/app/main/local-model-check.js';

// R3: a short test request tells whether a local model keeps the strict JSON that tools need, and says so in plain words.

const reply = (content: string, status = 200) => new Response(JSON.stringify({ message: { content } }), { status });

describe('R3: does the local model fit the tools', () => {
  it('JSON {"ok":true}: good', async () => {
    const f = vi.fn(async () => reply('{"ok":true}'));
    const r = await checkLocalModel({ host: 'http://127.0.0.1:11434', fetch: f as never }, 'llama3.2:3b');
    expect(r.verdict).toBe('good');
    expect(r.text).toMatch(/справится/);
  });
  it('JSON in a code fence or after a thinking block is still good', async () => {
    for (const c of ['```json\n{"ok":true}\n```', '<think>hm</think>{"ok":true}']) {
      expect((await checkLocalModel({ host: 'http://127.0.0.1:11434', fetch: (async () => reply(c)) as never }, 'm:1b')).verdict, c).toBe('good');
    }
  });
  it('an answer that is not JSON: weak, with the limit explained', async () => {
    const r = await checkLocalModel({ host: 'http://127.0.0.1:11434', fetch: (async () => reply('Конечно! Вот ответ.')) as never }, 'm:1b');
    expect(r.verdict).toBe('weak');
    expect(r.text).toMatch(/JSON/);
    expect(r.text).toMatch(/чата/);
  });
  it('other JSON: weak', async () => {
    expect((await checkLocalModel({ host: 'http://127.0.0.1:11434', fetch: (async () => reply('{"ok":false}')) as never }, 'm:1b')).verdict).toBe('weak');
  });
  it('an error, an empty answer, a timeout: fail', async () => {
    expect((await checkLocalModel({ host: 'http://127.0.0.1:11434', fetch: (async () => reply('', 500)) as never }, 'm:1b')).verdict).toBe('fail');
    expect((await checkLocalModel({ host: 'http://127.0.0.1:11434', fetch: (async () => reply('')) as never }, 'm:1b')).verdict).toBe('fail');
    expect((await checkLocalModel({ host: 'http://127.0.0.1:11434', fetch: (async () => { throw new Error('x'); }) as never }, 'm:1b')).verdict).toBe('fail');
  });
  it('only this computer is asked; an odd model name is refused before any request', async () => {
    const f = vi.fn(async () => reply('{"ok":true}'));
    expect((await checkLocalModel({ host: 'http://192.168.0.5:11434', fetch: f as never }, 'm:1b')).verdict).toBe('fail');
    expect((await checkLocalModel({ host: 'http://127.0.0.1:11434', fetch: f as never }, 'bad name;rm')).verdict).toBe('fail');
    expect(f).not.toHaveBeenCalled();
  });
  it('the request is sent to /api/chat of this computer without streaming', async () => {
    const f = vi.fn(async (_u: string, _i?: RequestInit) => reply('{"ok":true}'));
    await checkLocalModel({ host: 'http://127.0.0.1:11434', fetch: f as never }, 'm:1b');
    expect(f.mock.calls[0]![0]).toBe('http://127.0.0.1:11434/api/chat');
    expect(JSON.parse(String(f.mock.calls[0]![1]!.body))).toMatchObject({ model: 'm:1b', stream: false });
  });
});
