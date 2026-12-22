export const OLLAMA_MODEL_NAME = /^[A-Za-z0-9._:/~-]{1,100}$/;
const MAX_MODELS = 200;

export type InstalledModels = { ok: true; models: string[] } | { ok: false; reason: string };

export const isThisComputer = (host: string): URL | undefined => {
  try {
    const u = new URL(host);
    if (u.protocol !== 'http:' || u.username !== '' || u.password !== '') return undefined;
    const h = u.hostname;
    return h === 'localhost' || h === '[::1]' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h) ? u : undefined;
  } catch {
    return undefined;
  }
};

/**
 * The models installed in Ollama, asked from Ollama itself (GET /api/tags). Only an address on this computer is accepted:
 * nothing goes out to the network. Names are plain text only.
 */
export async function listInstalledModels(host: string, fetchFn: typeof fetch = fetch, timeoutMs = 3000): Promise<InstalledModels> {
  const base = isThisComputer(host);
  if (base === undefined) return { ok: false, reason: 'Адрес Ollama должен быть на этом компьютере.' };
  try {
    const res = await fetchFn(`${base.origin}/api/tags`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return { ok: false, reason: `Ollama ответил ошибкой ${res.status}.` };
    const body = (await res.json()) as { models?: unknown };
    if (!Array.isArray(body.models)) return { ok: false, reason: 'Ollama вернул список в неожиданном виде.' };
    const names = body.models.flatMap((m) => (m !== null && typeof m === 'object' && typeof (m as { name?: unknown }).name === 'string' && OLLAMA_MODEL_NAME.test((m as { name: string }).name) ? [(m as { name: string }).name] : []));
    return { ok: true, models: [...new Set(names)].slice(0, MAX_MODELS) };
  } catch {
    return { ok: false, reason: 'Ollama не запущен или не отвечает на этом компьютере.' };
  }
}
