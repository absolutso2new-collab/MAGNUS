import { describe, expect, it, vi } from 'vitest';
import { HostGuardError } from '../src/core/host-guard.js';
import { shutdownOllama } from '../src/app/main/ollama-shutdown.js';

describe('shutdownOllama', () => {
  it('refuses any non-loopback host via HostGuardError', async () => {
    await expect(
      shutdownOllama({
        host: 'https://example.com',
        fetch: vi.fn() as never,
      }),
    ).rejects.toThrow(HostGuardError);
  });

  it('unloads every active model from /api/ps with keep_alive: 0 and kills Ollama processes', async () => {
    const calls: Array<{ url: string; method?: string; body?: string }> = [];
    const mockFetch = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method, body: typeof init?.body === 'string' ? init.body : undefined });
      if (url.endsWith('/api/ps')) {
        return new Response(JSON.stringify({ models: [{ name: 'qwen4-iq2m:latest' }, { name: 'richardyoung/xiaomi-ocr-0:latest' }] }), { status: 200 });
      }
      return new Response(JSON.stringify({ done: true }), { status: 200 });
    });
    const killed: string[] = [];
    const res = await shutdownOllama({
      host: 'http://127.0.0.1:11434',
      fetch: mockFetch as never,
      killImage: async (img) => {
        killed.push(img);
      },
    });

    expect(res.unloaded).toEqual(['qwen4-iq2m:latest', 'richardyoung/xiaomi-ocr-0:latest']);
    expect(res.killed).toEqual(['ollama app.exe', 'ollama.exe']);
    expect(killed).toEqual(['ollama app.exe', 'ollama.exe']);
    const unloads = calls.filter((c) => c.url.endsWith('/api/generate'));
    expect(unloads).toHaveLength(2);
    for (const u of unloads) {
      expect(JSON.parse(u.body!)).toMatchObject({ keep_alive: 0, stream: false, prompt: '' });
    }
  });

  it('still kills Ollama processes when /api/ps is unreachable', async () => {
    const killed: string[] = [];
    const res = await shutdownOllama({
      host: 'http://127.0.0.1:11434',
      fetch: vi.fn(async () => {
        throw new Error('connect ECONNREFUSED');
      }) as never,
      killImage: async (img) => {
        killed.push(img);
      },
    });
    expect(res.unloaded).toEqual([]);
    expect(killed).toEqual(['ollama app.exe', 'ollama.exe']);
  });
});
