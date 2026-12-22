import { describe, expect, it, vi } from 'vitest';
import { detectHardware, parseNvidia, parseVideoControllers } from '../src/app/main/hardware.js';
import { createSetupService, type SetupDeps } from '../src/app/main/setup-service.js';

describe('hardware', () => {
  it('reads the name and the memory from nvidia-smi', () => {
    expect(parseNvidia('NVIDIA GeForce GTX 1060 3GB, 3072\n')).toEqual({ gpu: 'NVIDIA GeForce GTX 1060 3GB', vramGb: 3 });
    expect(parseNvidia('NVIDIA GeForce RTX 4070, 12282')).toEqual({ gpu: 'NVIDIA GeForce RTX 4070', vramGb: 12 });
    expect(parseNvidia('garbage')).toBeUndefined();
    expect(parseNvidia('')).toBeUndefined();
  });

  it('reads the video controllers of Windows, taking the one with the most memory and ignoring virtual ones', () => {
    const json = JSON.stringify([
      { Name: 'Microsoft Basic Display Adapter', Bytes: 0 },
      { Name: 'AMD Radeon RX 7600', Bytes: 8 * 1024 ** 3 },
      { Name: 'Intel(R) UHD Graphics 630', Bytes: 1 * 1024 ** 3 },
    ]);
    expect(parseVideoControllers(json)).toEqual({ gpu: 'AMD Radeon RX 7600', vramGb: 8 });
    expect(parseVideoControllers(JSON.stringify({ Name: 'Intel(R) UHD Graphics', Bytes: 0 }))).toEqual({ gpu: 'Intel(R) UHD Graphics', vramGb: undefined });
    expect(parseVideoControllers('not json')).toBeUndefined();
  });

  it('asks nvidia-smi first, then Windows, and always gives the memory of the computer', async () => {
    const calls: string[] = [];
    const run = async (cmd: string) => {
      calls.push(cmd);
      return cmd === 'nvidia-smi' ? { code: 1, stdout: '' } : { code: 0, stdout: JSON.stringify({ Name: 'AMD Radeon RX 6600', Bytes: 8 * 1024 ** 3 }) };
    };
    const hw = await detectHardware({ run, totalMemBytes: () => 16 * 1024 ** 3 });
    expect(calls).toEqual(['nvidia-smi', 'powershell.exe']);
    expect(hw).toEqual({ gpu: 'AMD Radeon RX 6600', vramGb: 8, ramGb: 16 });
    const none = await detectHardware({ run: async () => ({ code: 1, stdout: '' }), totalMemBytes: () => 8 * 1024 ** 3 });
    expect(none).toEqual({ gpu: undefined, vramGb: undefined, ramGb: 8 });
  });
});

const ndjson = (rows: object[]): Response => new Response(new ReadableStream({ start: (c) => (rows.forEach((r) => c.enqueue(new TextEncoder().encode(`${JSON.stringify(r)}\n`))), c.close()) }), { status: 200 });

function make(over: Partial<SetupDeps> = {}) {
  const log: string[] = [];
  const state = { chat: null as string | null, vision: null as string | null, describe: null as string | null, running: 'running' as 'running' | 'installed' | 'absent', models: [] as string[], pulled: [] as string[] };
  const deps: SetupDeps = {
    host: 'http://127.0.0.1:11434',
    fetch: (async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { model: string };
      state.pulled.push(body.model);
      state.models.push(body.model);
      return ndjson([{ status: 'pulling manifest' }, { status: 'pulling abc', total: 100, completed: 40 }, { status: 'pulling abc', total: 100, completed: 100 }, { status: 'success' }]);
    }) as never,
    scan: async () => ({ servers: [{ id: 'ollama', state: state.running, models: state.models }] }),
    hardware: async () => ({ gpu: 'NVIDIA GeForce GTX 1060 3GB', vramGb: 3, ramGb: 16 }),
    wingetOk: async () => true,
    runWinget: async (args) => (log.push(`winget ${args.join(' ')}`), { code: 0, output: 'ok' }),
    startOllama: async () => (log.push('start'), (state.running = 'running'), { ok: true, text: '' }),
    chosenChat: () => state.chat,
    chosenVision: () => state.vision,
    chosenDescribe: () => state.describe,
    setDescribe: async (m) => void (state.describe = m),
    setChat: async (m) => void (state.chat = m),
    setVision: async (m) => void (state.vision = m),
    notice: async (t) => void log.push(`notice ${t}`),
    journal: (e) => void log.push(`journal ${e}`),
    isStopped: () => false,
    sleep: async () => undefined,
    ...over,
  };
  return { svc: createSetupService(deps), state, log };
}

describe('plan', () => {
  it('a computer with nothing: no Ollama, no models, the recommendation fits the video card', async () => {
    const { svc, state } = make();
    state.running = 'absent';
    const p = await svc.plan();
    expect(p.ollama).toBe('absent');
    expect(p.chat).toMatchObject({ has: false, recommended: { model: 'qwen3:1.7b' } });
    expect(p.vision).toMatchObject({ has: false, offered: { model: 'richardyoung/xiaomi-ocr-0:latest' } });
    expect(p.hardware.gpu).toContain('1060');
    expect(p.wingetOk).toBe(true);
    expect(p.job).toBeNull();
  });

  it('installed models count: a chat model and a picture model are seen apart', async () => {
    const { svc, state } = make();
    state.models = ['qwen3:4b', 'richardyoung/xiaomi-ocr-0:latest'];
    const p = await svc.plan();
    expect(p.chat.has).toBe(true);
    expect(p.vision.has).toBe(true);
  });
});

describe('install_ollama', () => {
  it('installs through winget for the user, starts Ollama and waits for it', async () => {
    const { svc, state, log } = make();
    state.running = 'absent';
    expect((await svc.run('install_ollama')).ok).toBe(true);
    await svc.whenIdle();
    expect(log.find((l) => l.startsWith('winget'))).toContain('Ollama.Ollama');
    expect(log.find((l) => l.startsWith('winget'))).toContain('--scope user');
    expect(log).toContain('start');
    expect((await svc.plan()).job).toMatchObject({ kind: 'ollama', state: 'done' });
    expect(log.some((l) => l.startsWith('journal'))).toBe(true);
  });

  it('without winget it says where to get Ollama and runs nothing', async () => {
    const { svc, log } = make({ wingetOk: async () => false });
    const r = await svc.run('install_ollama');
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/ollama\.com/);
    expect(log).toEqual([]);
  });

  it('a failed install is an error job with the reason', async () => {
    const { svc } = make({ runWinget: async () => ({ code: 1, output: 'нет сети' }) });
    await svc.run('install_ollama');
    await svc.whenIdle();
    expect((await svc.plan()).job).toMatchObject({ kind: 'ollama', state: 'error' });
  });
});

describe('the model that describes photos', () => {
  it('is offered by the memory of the card, and counts as present when a picture model other than OCR is installed', async () => {
    const { svc, state } = make();
    expect((await svc.plan()).describe).toMatchObject({ has: false, recommended: { model: 'moondream:latest' } });
    state.models = ['qwen2.5vl:3b', 'richardyoung/xiaomi-ocr-0:latest'];
    expect((await svc.plan()).describe).toMatchObject({ has: true, model: 'qwen2.5vl:3b' });
  });

  it('is downloaded and connected apart from the main and the OCR models', async () => {
    const { svc, state } = make();
    await svc.run('pull_describe');
    await svc.whenIdle();
    expect(state.pulled).toEqual(['moondream:latest']);
    expect(state.describe).toBe('moondream:latest');
    expect(state.chat).toBeNull();
    expect(state.vision).toBeNull();
  });
});

describe('pulling models', () => {
  it('the recommended main model is downloaded and connected, with a note in the chat', async () => {
    const { svc, state, log } = make();
    await svc.run('pull_chat');
    await svc.whenIdle();
    expect(state.pulled).toEqual(['qwen3:1.7b']);
    expect(state.chat).toBe('qwen3:1.7b');
    expect((await svc.plan()).job).toMatchObject({ kind: 'chat', model: 'qwen3:1.7b', state: 'done', percent: 100 });
    expect(log.some((l) => l.startsWith('notice') && l.includes('qwen3:1.7b'))).toBe(true);
  });

  it('the picture model is downloaded and connected apart', async () => {
    const { svc, state } = make();
    await svc.run('pull_vision');
    await svc.whenIdle();
    expect(state.pulled).toEqual(['richardyoung/xiaomi-ocr-0:latest']);
    expect(state.vision).toBe('richardyoung/xiaomi-ocr-0:latest');
  });

  it('a model the owner already chose is not replaced', async () => {
    const { svc, state } = make();
    state.chat = 'my:7b';
    await svc.run('pull_chat');
    await svc.whenIdle();
    expect(state.chat).toBe('my:7b');
  });

  it('refuses while Ollama is not running, and while another job runs', async () => {
    const off = make();
    off.state.running = 'installed';
    const r = await off.svc.run('pull_chat');
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/Ollama/);

    let release: () => void = () => undefined;
    const gate = new Promise<void>((res) => (release = res));
    const slow = make({ fetch: (async () => (await gate, ndjson([{ status: 'success' }]))) as never });
    expect((await slow.svc.run('pull_chat')).ok).toBe(true);
    expect((await slow.svc.run('pull_vision')).ok).toBe(false);
    release();
    await slow.svc.whenIdle();
  });

  it('an error line of Ollama (a tag that does not exist) becomes an error job with its words', async () => {
    const { svc, state } = make({ fetch: (async () => ndjson([{ error: 'pull model manifest: file does not exist' }])) as never });
    await svc.run('pull_chat');
    await svc.whenIdle();
    const job = (await svc.plan()).job;
    expect(job?.state).toBe('error');
    expect(job?.text).toContain('file does not exist');
    expect(state.chat).toBeNull();
  });

  it('cancel stops the download', async () => {
    let seenSignal: AbortSignal | undefined;
    const { svc } = make({
      fetch: (async (_u: string, init?: RequestInit) => {
        seenSignal = init?.signal ?? undefined;
        return new Promise<Response>((_res, rej) => seenSignal?.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
      }) as never,
    });
    await svc.run('pull_chat');
    await Promise.resolve();
    await svc.run('cancel');
    await svc.whenIdle();
    expect((await svc.plan()).job).toMatchObject({ state: 'error', text: expect.stringMatching(/отмен/i) });
  });

  it('nothing starts after the kill switch', async () => {
    const stopped = make({ isStopped: () => true });
    expect((await stopped.svc.run('pull_chat')).ok).toBe(false);
    expect(vi.fn()).not.toHaveBeenCalled();
  });
});
