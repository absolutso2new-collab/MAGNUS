import { OLLAMA_MODEL_NAME } from '../../core/ollama-models.js';
import type { DiscoveredServer, MemoryAdvice } from '../shared/discovery.js';

export type { DiscoveredServer, MemoryAdvice, ServerState } from '../shared/discovery.js';

/**
 * R3: finding the models that already run on this computer. Only 127.0.0.1, asked from the main process (the page never
 * connects anywhere), a short timeout per address, and the search connects NOTHING: the owner presses "Подключить" himself.
 */

export interface DiscoveryResult {
  servers: DiscoveredServer[];
  at: number;
}

export interface DiscoveryDeps {
  fetch: typeof fetch;
  exists: (path: string) => boolean;
  env: Readonly<Record<string, string | undefined>>;
  timeoutMs?: number;
  now: () => number;
  /** Starts a program that stays alive after Magnus (the owner pressed "Запустить"). */
  startProcess: (exe: string, args: string[]) => void;
  totalMemBytes?: () => number;
  vramMb?: () => Promise<number | undefined>;
}

const MAX_MODELS = 50;
const CACHE_MS = 10_000;
const OLLAMA_PORT = 11434;
const LMSTUDIO_PORT = 1234;
/** Usual ports of local servers with the OpenAI-style list of models (llama.cpp, vLLM, text-generation-webui, Jan, GPT4All). */
const OTHER_PORTS: readonly number[] = [8080, 8000, 5000, 1337, 4891];

export const LMSTUDIO_NOTE = 'LM Studio найден, но напрямую подключить его в этой версии нельзя: подключается Ollama. Чтобы пользоваться моделью, установите Ollama и скачайте модель в нём.';
const OTHER_NOTE = 'Найден локальный сервер моделей. Напрямую подключить его в этой версии нельзя: подключается Ollama.';

function namesFrom(list: unknown, pick: (item: unknown) => unknown): string[] {
  if (!Array.isArray(list)) return [];
  const names = list.flatMap((item) => {
    const v = pick(item);
    return typeof v === 'string' && OLLAMA_MODEL_NAME.test(v) ? [v] : [];
  });
  return [...new Set(names)].slice(0, MAX_MODELS);
}

/** Advice on the size of a model by the memory. No model names: those change, they are read on the site of the library. */
export function memoryAdvice(m: { ramGb: number; vramGb: number | undefined }): MemoryAdvice {
  const usable = Math.max(m.vramGb ?? 0, m.ramGb * 0.5);
  const maxBillions = Math.max(1, Math.floor((usable - 1.5) / 0.6));
  const mem = `${m.ramGb} ГБ памяти${m.vramGb !== undefined ? ` и ${m.vramGb} ГБ видеопамяти` : ''}`;
  const text = `У этого компьютера ${mem}. Подойдут модели размером примерно до ${maxBillions} млрд параметров (размер обычно виден в названии, например 3b или 7b). Чем модель меньше, тем она быстрее, но слабее отвечает и хуже работает с инструментами. Названия подходящих моделей смотрите в библиотеке на сайте Ollama (проверьте на сайте: список меняется).`;
  return { ramGb: m.ramGb, vramGb: m.vramGb, maxBillions, text };
}

export function createModelDiscovery(deps: DiscoveryDeps) {
  const timeoutMs = deps.timeoutMs ?? 1500;
  let cache: DiscoveryResult | undefined;

  async function getJson(url: string): Promise<unknown | undefined> {
    try {
      const res = await deps.fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) return undefined;
      return JSON.parse(await res.text()) as unknown;
    } catch {
      return undefined;
    }
  }

  const home = (name: string) => deps.env[name];
  const ollamaExes = (): string[] => [home('LOCALAPPDATA') && `${home('LOCALAPPDATA')}\\Programs\\Ollama\\ollama.exe`, home('ProgramFiles') && `${home('ProgramFiles')}\\Ollama\\ollama.exe`].filter((p): p is string => typeof p === 'string' && p !== '');
  const lmStudioMarks = (): string[] =>
    [home('LOCALAPPDATA') && `${home('LOCALAPPDATA')}\\Programs\\LM Studio\\LM Studio.exe`, home('ProgramFiles') && `${home('ProgramFiles')}\\LM Studio\\LM Studio.exe`, home('USERPROFILE') && `${home('USERPROFILE')}\\.lmstudio`].filter((p): p is string => typeof p === 'string' && p !== '');
  /** The tray program of Ollama (starts the server without a console window), when it is there. */
  const ollamaTrayApp = (): string | undefined => {
    const base = home('LOCALAPPDATA');
    const p = base ? `${base}\\Programs\\Ollama\\ollama app.exe` : undefined;
    return p !== undefined && deps.exists(p) ? p : undefined;
  };
  const installedOllama = () => ollamaExes().find((p) => deps.exists(p)) ?? ollamaTrayApp();

  async function probeOllama(): Promise<DiscoveredServer> {
    const body = (await getJson(`http://127.0.0.1:${OLLAMA_PORT}/api/tags`)) as { models?: unknown } | undefined;
    const models = body === undefined ? undefined : namesFrom(body.models, (m) => (m as { name?: unknown } | null)?.name);
    if (models !== undefined && Array.isArray(body?.models)) return { id: 'ollama', label: 'Ollama', port: OLLAMA_PORT, state: 'running', models, canConnect: true };
    return { id: 'ollama', label: 'Ollama', port: OLLAMA_PORT, state: installedOllama() !== undefined ? 'installed' : 'absent', models: [], canConnect: false };
  }

  async function openAiList(port: number): Promise<string[] | undefined> {
    const body = (await getJson(`http://127.0.0.1:${port}/v1/models`)) as { data?: unknown } | undefined;
    if (body === undefined || !Array.isArray(body.data)) return undefined;
    return namesFrom(body.data, (m) => (m as { id?: unknown } | null)?.id);
  }

  async function probeLmStudio(): Promise<DiscoveredServer> {
    const models = await openAiList(LMSTUDIO_PORT);
    if (models !== undefined) return { id: 'lmstudio', label: 'LM Studio', port: LMSTUDIO_PORT, state: 'running', models, canConnect: false, note: LMSTUDIO_NOTE };
    return { id: 'lmstudio', label: 'LM Studio', port: LMSTUDIO_PORT, state: lmStudioMarks().some((p) => deps.exists(p)) ? 'installed' : 'absent', models: [], canConnect: false };
  }

  async function probeOther(port: number): Promise<DiscoveredServer | undefined> {
    const models = await openAiList(port);
    return models === undefined ? undefined : { id: 'openai-compatible', label: `Локальный сервер (порт ${port})`, port, state: 'running', models, canConnect: false, note: OTHER_NOTE };
  }

  return {
    /** All addresses at once; the answer is kept for a few seconds. `force` asks again (the button "Искать снова"). */
    async scan(force = false): Promise<DiscoveryResult> {
      if (!force && cache !== undefined && deps.now() - cache.at < CACHE_MS) return cache;
      const [ollama, lmstudio, others] = await Promise.all([probeOllama(), probeLmStudio(), Promise.all(OTHER_PORTS.map(probeOther))]);
      cache = { servers: [ollama, lmstudio, ...others.filter((s): s is DiscoveredServer => s !== undefined)], at: deps.now() };
      return cache;
    },
    /** The button "Запустить": Ollama from its usual place, with the one argument `serve`. Nothing from a page decides the program. */
    async startOllama(): Promise<{ ok: boolean; text: string }> {
      const exe = installedOllama();
      if (exe === undefined) return { ok: false, text: 'Ollama не найден в обычных местах установки.' };
      const tray = ollamaTrayApp();
      try {
        if (tray !== undefined) deps.startProcess(tray, []);
        else deps.startProcess(exe, ['serve']);
      } catch {
        return { ok: false, text: 'Не удалось запустить Ollama. Запустите его из меню «Пуск».' };
      }
      cache = undefined;
      return { ok: true, text: 'Запускаю Ollama. Через пару секунд нажмите «Искать снова».' };
    },
    async advice(): Promise<MemoryAdvice> {
      const total = deps.totalMemBytes?.() ?? 0;
      const vram = await (deps.vramMb?.() ?? Promise.resolve(undefined)).catch(() => undefined);
      return memoryAdvice({ ramGb: Math.max(1, Math.round(total / 1024 ** 3)), vramGb: vram === undefined ? undefined : Math.round(vram / 1024) });
    },
  };
}

export type ModelDiscovery = ReturnType<typeof createModelDiscovery>;
