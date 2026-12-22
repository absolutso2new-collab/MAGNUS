import { createLoopbackGuardFetch } from '../../core/host-guard.js';

export interface OllamaShutdownDeps {
  host: string;
  fetch?: typeof fetch;
  killImage?: (imageName: string) => Promise<void>;
  timeoutMs?: number;
}

const isHostGuardError = (err: unknown): boolean =>
  typeof err === 'object' && err !== null && (err as { name?: string }).name === 'HostGuardError';

/**
 * Unloads every loaded model from Ollama memory (`keep_alive: 0`) and terminates Ollama processes.
 * All HTTP traffic stays strictly on loopback via `createLoopbackGuardFetch`.
 */
export async function shutdownOllama(deps: OllamaShutdownDeps): Promise<{ unloaded: string[]; killed: string[] }> {
  const base = deps.host.replace(/\/+$/, '');
  const timeoutMs = deps.timeoutMs ?? 1500;
  const guardedFetch = createLoopbackGuardFetch({ baseFetch: deps.fetch });
  const unloaded: string[] = [];
  const killed: string[] = [];

  const withTimeout = async <T>(fn: (signal: AbortSignal) => Promise<T>): Promise<T | undefined> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fn(controller.signal);
    } catch (err) {
      if (isHostGuardError(err)) throw err;
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  };

  const psRes = await withTimeout((signal) => guardedFetch(`${base}/api/ps`, { method: 'GET', signal }));
  if (psRes?.ok) {
    const json = (await psRes.json().catch(() => null)) as { models?: Array<{ name?: unknown; model?: unknown }> } | null;
    const names = [...new Set((json?.models ?? []).map((m) => (typeof m.name === 'string' && m.name !== '' ? m.name : typeof m.model === 'string' ? m.model : '')).filter(Boolean))];
    await Promise.allSettled(
      names.map(async (model) => {
        const res = await withTimeout((signal) =>
          guardedFetch(`${base}/api/generate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model, prompt: '', keep_alive: 0, stream: false }),
            signal,
          }),
        );
        if (res?.ok) unloaded.push(model);
      }),
    );
  }

  if (deps.killImage) {
    for (const image of ['ollama app.exe', 'ollama.exe']) {
      try {
        await deps.killImage(image);
        killed.push(image);
      } catch {
        // ignore when Ollama is not running
      }
    }
  }

  return { unloaded, killed };
}
