import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createLocalModelService } from '../src/app/main/local-model-service.js';
import { listInstalledModels } from '../src/core/ollama-models.js';

const tags = (names: unknown[]) => ({ models: names.map((name) => ({ name })) });
const okFetch = (body: unknown, status = 200) => vi.fn(async () => new Response(JSON.stringify(body), { status }));

describe('listInstalledModels: only from this computer', () => {
  it('reads the names of the installed models', async () => {
    const f = okFetch(tags(['reecdev/qwen3.5-lowvram:9b', 'llama3.2:3b']));
    const r = await listInstalledModels('http://127.0.0.1:11434', f as never);
    expect(r).toEqual({ ok: true, models: ['reecdev/qwen3.5-lowvram:9b', 'llama3.2:3b'] });
    expect(String((f.mock.calls[0] as unknown[])[0])).toBe('http://127.0.0.1:11434/api/tags');
  });

  it('refuses any address that is not this computer and sends nothing', async () => {
    const f = okFetch(tags(['a']));
    for (const host of ['http://example.com:11434', 'https://192.168.1.5:11434', 'http://user:pw@127.0.0.1:11434', 'file:///etc', 'not a url']) {
      const r = await listInstalledModels(host, f as never);
      expect(r.ok, host).toBe(false);
    }
    expect(f).not.toHaveBeenCalled();
  });

  it('drops names with odd characters and caps the list', async () => {
    const many = Array.from({ length: 300 }, (_, i) => `m${i}:1b`);
    const r = await listInstalledModels('http://127.0.0.1:11434', okFetch(tags(['good:1b', 'bad name', '<script>', 42, null, ...many])) as never);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.models[0]).toBe('good:1b');
      expect(r.models.some((m) => /[<> ]/.test(m))).toBe(false);
      expect(r.models.length).toBeLessThanOrEqual(200);
    }
  });

  it('says plainly when Ollama is not running or answers badly', async () => {
    const down = await listInstalledModels('http://127.0.0.1:11434', (async () => { throw new Error('ECONNREFUSED'); }) as never);
    expect(down).toMatchObject({ ok: false });
    expect((down as { reason: string }).reason).toMatch(/не запущен|не отвечает/i);
    const bad = await listInstalledModels('http://127.0.0.1:11434', okFetch({ nope: 1 }) as never);
    expect(bad.ok).toBe(false);
    const err = await listInstalledModels('http://127.0.0.1:11434', okFetch({}, 500) as never);
    expect(err.ok).toBe(false);
  });
});

describe('the local model chosen in the Settings', () => {
  let store: Map<string, string>;
  let journal: any[];
  let changes: number;
  const make = (installed: string[] | 'down' = ['qwen:9b', 'llama:3b'], stopped = false) =>
    createLocalModelService({
      settings: { getRaw: async (k) => store.get(k), setRaw: async (k, v) => void store.set(k, v) },
      actionLog: { append: (e) => void journal.push(e) },
      host: 'http://127.0.0.1:11434',
      defaultModel: 'reecdev/qwen3.5-lowvram:9b',
      fetch: (async () => {
        if (installed === 'down') throw new Error('ECONNREFUSED');
        return new Response(JSON.stringify(tags(installed)));
      }) as never,
      isStopped: () => stopped,
      onChange: () => void (changes += 1),
    });
  beforeEach(() => {
    store = new Map();
    journal = [];
    changes = 0;
  });

  it('shows the current model (the default until another is chosen) and the installed ones', async () => {
    const svc = make();
    await svc.load();
    const s = await svc.state();
    expect(s).toMatchObject({ current: 'reecdev/qwen3.5-lowvram:9b', chosen: null, installed: ['qwen:9b', 'llama:3b'], reachable: true, tools: 'json' });
  });

  it('a model is chosen only from the list Ollama gives, saved, journaled and told to the agent', async () => {
    const svc = make();
    await svc.load();
    await svc.set('llama:3b');
    expect((await svc.state()).current).toBe('llama:3b');
    expect(svc.env()).toEqual({ OLLAMA_MODEL: 'llama:3b' });
    expect(store.get('ollama_model')).toBe('llama:3b');
    expect(journal.at(-1)).toMatchObject({ tool: 'setting:ollama_model', args: { model: 'llama:3b' } });
    expect(changes).toBe(1);
    const again = make();
    await again.load();
    expect(again.env()).toEqual({ OLLAMA_MODEL: 'llama:3b' });
  });

  it('a name that is not installed, or odd, is refused and nothing changes', async () => {
    const svc = make();
    await svc.load();
    await expect(svc.set('gpt-9000')).rejects.toThrow(/установлен/);
    await expect(svc.set('bad name; rm')).rejects.toThrow();
    expect(svc.env()).toEqual({ OLLAMA_MODEL: '' });
    expect(changes).toBe(0);
  });

  it('null goes back to the default', async () => {
    const svc = make();
    await svc.load();
    await svc.set('qwen:9b');
    await svc.set(null);
    expect(svc.env()).toEqual({ OLLAMA_MODEL: '' });
    expect((await svc.state()).current).toBe('reecdev/qwen3.5-lowvram:9b');
  });

  it('with Ollama down the list is empty with a reason, and a choice is refused', async () => {
    const svc = make('down');
    await svc.load();
    const s = await svc.state();
    expect(s).toMatchObject({ reachable: false, installed: [] });
    expect(s.reason).toBeTruthy();
    await expect(svc.set('qwen:9b')).rejects.toThrow();
  });

  it('is refused while the app is stopped', async () => {
    const svc = make(['qwen:9b'], true);
    await svc.load();
    await expect(svc.set('qwen:9b')).rejects.toThrow(/остановлено/i);
  });

  it('a damaged saved value is ignored', async () => {
    store.set('ollama_model', 'x y z; drop');
    const svc = make();
    await svc.load();
    expect(svc.env()).toEqual({ OLLAMA_MODEL: '' });
  });
});
