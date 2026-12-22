import { describe, expect, it, vi } from 'vitest';
import { createModelDiscovery, memoryAdvice, type DiscoveryDeps } from '../src/app/main/model-discovery.js';

// R3: finding local models. Only 127.0.0.1 from main, a short timeout per address, nothing is connected by the search itself.

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

type Routes = Record<string, () => Response | Promise<Response>>;

function setup(routes: Routes, over: Partial<DiscoveryDeps> & { installed?: string[] } = {}) {
  const requested: string[] = [];
  const started: { exe: string; args: string[] }[] = [];
  const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    requested.push(u);
    const route = routes[u];
    if (!route) throw new TypeError('fetch failed');
    const signal = init?.signal;
    const res = route();
    return signal ? await Promise.race([Promise.resolve(res), new Promise<never>((_r, rej) => signal.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError'))))]) : res;
  });
  const deps: DiscoveryDeps = {
    fetch: fetchImpl as never,
    exists: (p) => (over.installed ?? []).some((i) => p.toLowerCase() === i.toLowerCase()),
    env: { LOCALAPPDATA: 'C:\\Users\\friend\\AppData\\Local', ProgramFiles: 'C:\\Program Files', USERPROFILE: 'C:\\Users\\friend' },
    timeoutMs: 40,
    now: () => 1000,
    startProcess: (exe, args) => void started.push({ exe, args }),
    ...over,
  };
  return { svc: createModelDiscovery(deps), requested, started, fetchImpl };
}

const OLLAMA = 'http://127.0.0.1:11434/api/tags';
const LMSTUDIO = 'http://127.0.0.1:1234/v1/models';
const OLLAMA_EXE = 'C:\\Users\\friend\\AppData\\Local\\Programs\\Ollama\\ollama.exe';

describe('R3: what the search finds', () => {
  it('Ollama that runs: its models, and it can be connected', async () => {
    const x = setup({ [OLLAMA]: () => json({ models: [{ name: 'llama3.2:3b' }, { name: 'tiny:1b' }] }) });
    const r = await x.svc.scan();
    const o = r.servers.find((s) => s.id === 'ollama')!;
    expect(o).toMatchObject({ state: 'running', models: ['llama3.2:3b', 'tiny:1b'], canConnect: true });
  });
  it('LM Studio that runs: its models are listed; it is found but cannot be connected in this version', async () => {
    const x = setup({ [LMSTUDIO]: () => json({ data: [{ id: 'some/model-7b' }] }) });
    const l = (await x.svc.scan()).servers.find((s) => s.id === 'lmstudio')!;
    expect(l).toMatchObject({ state: 'running', models: ['some/model-7b'], canConnect: false });
    expect(l.note).toMatch(/Ollama/);
  });
  it('another OpenAI-compatible server on a usual port is found', async () => {
    const x = setup({ 'http://127.0.0.1:8080/v1/models': () => json({ data: [{ id: 'gguf-model' }] }) });
    const s = (await x.svc.scan()).servers.find((v) => v.port === 8080)!;
    expect(s).toMatchObject({ id: 'openai-compatible', state: 'running', models: ['gguf-model'], canConnect: false });
  });
  it('something else on a port (a web page, an odd JSON) is not taken for a model server', async () => {
    const x = setup({
      'http://127.0.0.1:8080/v1/models': () => new Response('<html>hello</html>', { status: 200 }),
      'http://127.0.0.1:8000/v1/models': () => json({ hello: 'world' }),
      'http://127.0.0.1:5000/v1/models': () => json({ data: 'no' }),
      'http://127.0.0.1:1337/v1/models': () => json({}, 404),
    });
    expect((await x.svc.scan()).servers.filter((s) => s.state === 'running')).toEqual([]);
  });
  it('Ollama installed but not running: said so, and it can be started from the known place only', async () => {
    const x = setup({}, { installed: [OLLAMA_EXE] });
    const o = (await x.svc.scan()).servers.find((s) => s.id === 'ollama')!;
    expect(o).toMatchObject({ state: 'installed', models: [], canConnect: false });
    expect(await x.svc.startOllama()).toMatchObject({ ok: true });
    expect(x.started).toEqual([{ exe: OLLAMA_EXE, args: ['serve'] }]);
  });
  it('the tray program of Ollama is preferred to a console: it starts the server without a window', async () => {
    const tray = 'C:\\Users\\friend\\AppData\\Local\\Programs\\Ollama\\ollama app.exe';
    const x = setup({}, { installed: [OLLAMA_EXE, tray] });
    await x.svc.startOllama();
    expect(x.started).toEqual([{ exe: tray, args: [] }]);
  });
  it('starting Ollama when it is not installed starts nothing', async () => {
    const x = setup({});
    expect((await x.svc.startOllama()).ok).toBe(false);
    expect(x.started).toEqual([]);
  });
  it('nothing at all: Ollama and LM Studio are "absent", nothing else is listed', async () => {
    const x = setup({});
    const r = await x.svc.scan();
    expect(r.servers.map((s) => `${s.id}:${s.state}`)).toEqual(['ollama:absent', 'lmstudio:absent']);
  });
  it('LM Studio installed (its folder is there) but not running', async () => {
    const x = setup({}, { installed: ['C:\\Users\\friend\\.lmstudio'] });
    expect((await x.svc.scan()).servers.find((s) => s.id === 'lmstudio')!.state).toBe('installed');
  });
});

describe('R3: safety and speed', () => {
  it('only 127.0.0.1 is asked, nothing else', async () => {
    const x = setup({ [OLLAMA]: () => json({ models: [] }) });
    await x.svc.scan();
    expect(x.requested.length).toBeGreaterThan(0);
    for (const u of x.requested) expect(new URL(u).hostname).toBe('127.0.0.1');
  });
  it('an address that hangs is given up after the timeout; the search does not throw and does not wait for it', async () => {
    const x = setup({ [OLLAMA]: () => new Promise<Response>(() => undefined), [LMSTUDIO]: () => json({ data: [{ id: 'm' }] }) });
    const t = Date.now();
    const r = await x.svc.scan();
    expect(Date.now() - t).toBeLessThan(1500);
    expect(r.servers.find((s) => s.id === 'lmstudio')!.state).toBe('running');
    expect(r.servers.find((s) => s.id === 'ollama')!.state).toBe('absent');
  });
  it('a refused connection and a broken answer do not throw', async () => {
    const x = setup({ [OLLAMA]: () => new Response('not json', { status: 200 }) });
    await expect(x.svc.scan()).resolves.toBeDefined();
  });
  it('names with odd characters are dropped and the list is cut', async () => {
    const many = Array.from({ length: 80 }, (_v, i) => ({ name: `m${i}:1b` }));
    const x = setup({ [OLLAMA]: () => json({ models: [{ name: '<script>alert(1)</script>' }, { name: 'ok:1b' }, ...many] }) });
    const o = (await x.svc.scan()).servers.find((s) => s.id === 'ollama')!;
    expect(o.models).not.toContain('<script>alert(1)</script>');
    expect(o.models[0]).toBe('ok:1b');
    expect(o.models.length).toBeLessThanOrEqual(50);
  });
  it('the search has no way to connect anything: the service exposes scan, startOllama and the advice only', () => {
    const x = setup({});
    expect(Object.keys(x.svc).sort()).toEqual(['advice', 'scan', 'startOllama']);
  });
  it('a second scan within a few seconds uses the first answer, unless it is forced', async () => {
    const x = setup({ [OLLAMA]: () => json({ models: [] }) });
    await x.svc.scan();
    const n = x.fetchImpl.mock.calls.length;
    await x.svc.scan();
    expect(x.fetchImpl.mock.calls.length).toBe(n);
    await x.svc.scan(true);
    expect(x.fetchImpl.mock.calls.length).toBeGreaterThan(n);
  });
});

describe('R3: the advice on the size of a model', () => {
  const FAMILIES = /(?<![oO])llama|qwen|gemma|mistral|phi|deepseek|mixtral|tinyllama|falcon|vicuna|yi-|command|granite|smol/i;
  it('depends on the memory and names no model', () => {
    for (const [ram, vram] of [[4, undefined], [8, undefined], [16, undefined], [32, undefined], [64, undefined], [16, 8], [16, 24]] as const) {
      const a = memoryAdvice({ ramGb: ram, vramGb: vram });
      expect(a.text, `${ram}/${vram}`).not.toMatch(FAMILIES);
      expect(a.text).toMatch(/проверьте на сайте/i);
      expect(a.maxBillions).toBeGreaterThan(0);
    }
  });
  it('more memory allows a bigger model; the video memory counts when it is known', () => {
    expect(memoryAdvice({ ramGb: 8, vramGb: undefined }).maxBillions).toBeLessThan(memoryAdvice({ ramGb: 32, vramGb: undefined }).maxBillions);
    expect(memoryAdvice({ ramGb: 8, vramGb: 24 }).maxBillions).toBeGreaterThan(memoryAdvice({ ramGb: 8, vramGb: undefined }).maxBillions);
  });
  it('the service reads the memory from the system', async () => {
    const x = setup({}, { totalMemBytes: () => 16 * 1024 ** 3, vramMb: async () => undefined });
    const a = await x.svc.advice();
    expect(a.ramGb).toBe(16);
    expect(a.vramGb).toBeUndefined();
  });
});
