import { recommendChat, recommendDescribe, VISION_MODEL, type SetupJob, type SetupJobKind, type SetupPlan } from '../shared/setup.js';
import type { Hardware } from './hardware.js';
import { pickModels } from './local-auto.js';

export interface SetupDeps {
  host: string;
  fetch: typeof fetch;
  /** `fresh`: ask the addresses again instead of the answer kept for a few seconds. */
  scan: (fresh: boolean) => Promise<{ servers: ReadonlyArray<{ id: string; state: string; models: readonly string[] }> }>;
  hardware: () => Promise<Hardware>;
  wingetOk: () => Promise<boolean>;
  runWinget: (args: string[]) => Promise<{ code: number | null; output: string }>;
  startOllama: () => Promise<{ ok: boolean; text: string }>;
  chosenChat: () => string | null;
  chosenVision: () => string | null;
  chosenDescribe: () => string | null;
  setDescribe: (model: string) => Promise<unknown>;
  setChat: (model: string) => Promise<unknown>;
  setVision: (model: string) => Promise<unknown>;
  notice: (text: string) => Promise<unknown>;
  journal: (what: string) => void;
  isStopped: () => boolean;
  sleep: (ms: number) => Promise<void>;
}

const WINGET_ALREADY = new Set([-1978335189, 2316632107]);
const OLLAMA_DOWNLOAD = 'https://ollama.com/download';
const STOPPED_TEXT = 'Приложение остановлено кнопкой аварийной остановки. Нажмите «Продолжить».';

const mb = (n: number): string => `${Math.round(n / 1024 / 1024)}`;

function statusText(row: { status?: unknown; total?: unknown; completed?: unknown }): string {
  const s = typeof row.status === 'string' ? row.status : '';
  if (typeof row.total === 'number' && row.total > 0 && typeof row.completed === 'number') return `Скачиваю: ${mb(row.completed)} из ${mb(row.total)} МБ`;
  if (s.startsWith('pulling manifest')) return 'Получаю список файлов';
  if (s.startsWith('verifying')) return 'Проверяю целостность файлов';
  if (s.startsWith('writing manifest') || s.startsWith('removing')) return 'Записываю модель';
  if (s === 'success') return 'Готово';
  return 'Скачиваю…';
}

/**
 * First run on a friend's computer: what is missing (Ollama, a main model that fits this video card, the model that reads pictures)
 * and the buttons that install it. Everything is started by a press of the owner of the computer; Ollama comes through winget for
 * the user (no administrator), the models through the local Ollama itself, which checks the files it downloads.
 */
export function createSetupService(deps: SetupDeps) {
  let job: SetupJob | null = null;
  let running: Promise<void> = Promise.resolve();
  let busy = false;
  let controller: AbortController | undefined;

  const update = (patch: Partial<SetupJob>) => {
    if (job) job = { ...job, ...patch };
  };

  async function plan(): Promise<SetupPlan> {
    const [found, hw, winget] = await Promise.all([deps.scan(false), deps.hardware(), deps.wingetOk().catch(() => false)]);
    const ollama = found.servers.find((s) => s.id === 'ollama');
    const installed = ollama?.state === 'running' ? [...ollama.models] : [];
    const pick = pickModels(installed, 99);
    const chosenChat = deps.chosenChat();
    const chosenVision = deps.chosenVision();
    const chosenDescribe = deps.chosenDescribe();
    return {
      hardware: { gpu: hw.gpu, vramGb: hw.vramGb, ramGb: hw.ramGb },
      ollama: (ollama?.state as SetupPlan['ollama'] | undefined) ?? 'absent',
      installed,
      chat: { has: chosenChat !== null || pick.chat !== undefined, model: chosenChat ?? pick.chat, recommended: recommendChat({ vramGb: hw.vramGb, ramGb: hw.ramGb }) },
      vision: { has: chosenVision !== null || pick.vision !== undefined, model: chosenVision ?? pick.vision, offered: { model: VISION_MODEL.model, sizeGb: VISION_MODEL.sizeGb, label: VISION_MODEL.label } },
      describe: { has: chosenDescribe !== null || pick.describe !== undefined, model: chosenDescribe ?? pick.describe, recommended: recommendDescribe({ vramGb: hw.vramGb, ramGb: hw.ramGb }) },
      job,
      wingetOk: winget,
    };
  }

  async function pull(model: string): Promise<void> {
    controller = new AbortController();
    const res = await deps.fetch(`${deps.host.replace(/\/$/, '')}/api/pull`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model, stream: true }), signal: controller.signal });
    if (!res.ok || !res.body) throw new Error(`Ollama ответила кодом ${res.status}.`);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let rest = '';
    let ok = false;
    const take = (line: string) => {
      if (line.trim() === '') return;
      let row: { status?: unknown; total?: unknown; completed?: unknown; error?: unknown };
      try {
        row = JSON.parse(line);
      } catch {
        return;
      }
      if (typeof row.error === 'string') throw new Error(row.error.slice(0, 300));
      if (row.status === 'success') ok = true;
      const percent = typeof row.total === 'number' && row.total > 0 && typeof row.completed === 'number' ? Math.min(99, Math.floor((row.completed / row.total) * 100)) : undefined;
      update({ text: statusText(row), ...(percent !== undefined ? { percent } : {}) });
    };
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      rest += decoder.decode(value, { stream: true });
      const lines = rest.split('\n');
      rest = lines.pop() ?? '';
      lines.forEach(take);
    }
    take(rest);
    if (!ok) throw new Error('Скачивание не завершилось.');
  }

  async function installOllama(): Promise<void> {
    const base = ['install', '--id', 'Ollama.Ollama', '--exact', '--source', 'winget', '--silent', '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity'];
    update({ text: 'Устанавливаю Ollama (это займёт пару минут)…' });
    let r = await deps.runWinget([...base, '--scope', 'user']);
    if (r.code !== 0 && !WINGET_ALREADY.has(r.code ?? 0) && /scope|область|0x8a150056|no applicable installer|подходящ/i.test(r.output)) r = await deps.runWinget(base);
    if (r.code !== 0 && !WINGET_ALREADY.has(r.code ?? 0)) throw new Error(`winget не установил Ollama (код ${r.code ?? 'нет'}). Скачайте её вручную: ${OLLAMA_DOWNLOAD}`);
    update({ text: 'Запускаю Ollama…', percent: 60 });
    await deps.startOllama();
    for (let i = 0; i < 40; i++) {
      await deps.sleep(1000);
      const found = await deps.scan(true);
      if (found.servers.some((s) => s.id === 'ollama' && s.state === 'running')) return;
    }
    throw new Error('Ollama установлена, но не запустилась. Запустите её из меню «Пуск» и нажмите «Проверить снова».');
  }

  function start(kind: SetupJobKind, model: string | undefined, work: () => Promise<void>): void {
    busy = true;
    job = { kind, ...(model !== undefined ? { model } : {}), percent: 0, text: 'Начинаю…', state: 'running' };
    deps.journal(`start:${kind}${model ? `:${model}` : ''}`);
    running = (async () => {
      try {
        await work();
        update({ state: 'done', percent: 100, text: 'Готово' });
        deps.journal(`done:${kind}`);
      } catch (e) {
        const aborted = e instanceof Error && e.name === 'AbortError';
        update({ state: 'error', text: aborted ? 'Скачивание отменено.' : e instanceof Error ? e.message.slice(0, 300) : 'Ошибка' });
        deps.journal(`error:${kind}`);
      } finally {
        busy = false;
        controller = undefined;
      }
    })();
  }

  async function run(action: 'install_ollama' | 'pull_chat' | 'pull_vision' | 'pull_describe' | 'cancel'): Promise<{ ok: boolean; text: string }> {
    if (action === 'cancel') {
      controller?.abort();
      return { ok: true, text: 'Отмена.' };
    }
    if (deps.isStopped()) return { ok: false, text: STOPPED_TEXT };
    if (busy) return { ok: false, text: 'Уже идёт другая установка. Дождитесь её конца.' };
    if (action === 'install_ollama') {
      if (!(await deps.wingetOk().catch(() => false))) return { ok: false, text: `В Windows нет winget, поэтому автоматически поставить Ollama не получится. Скачайте её здесь: ${OLLAMA_DOWNLOAD}, поставьте и нажмите «Проверить снова».` };
      start('ollama', undefined, installOllama);
      return { ok: true, text: 'Установка Ollama началась.' };
    }
    const found = await deps.scan(true);
    if (!found.servers.some((s) => s.id === 'ollama' && s.state === 'running')) return { ok: false, text: 'Сначала установите и запустите Ollama.' };
    if (action === 'pull_chat') {
      const model = recommendChat(await deps.hardware().then((h) => ({ vramGb: h.vramGb, ramGb: h.ramGb }))).model;
      start('chat', model, async () => {
        await pull(model);
        if (deps.chosenChat() === null) await deps.setChat(model);
        await deps.notice(`Скачана и подключена основная модель «${model}». Сменить её можно в «Моделях и ключах».`).catch(() => undefined);
      });
      return { ok: true, text: `Скачиваю «${model}».` };
    }
    if (action === 'pull_describe') {
      const model = recommendDescribe(await deps.hardware().then((h) => ({ vramGb: h.vramGb, ramGb: h.ramGb }))).model;
      start('describe', model, async () => {
        await pull(model);
        if (deps.chosenDescribe() === null) await deps.setDescribe(model);
        await deps.notice(`Скачана и подключена модель описания фотографий «${model}». Теперь Магнус понимает, что на фото.`).catch(() => undefined);
      });
      return { ok: true, text: `Скачиваю «${model}».` };
    }
    const model = VISION_MODEL.model;
    start('vision', model, async () => {
      await pull(model);
      if (deps.chosenVision() === null) await deps.setVision(model);
      await deps.notice(`Скачана и подключена модель зрения «${VISION_MODEL.label}»: она читает картинки, сканы и документы.`).catch(() => undefined);
    });
    return { ok: true, text: `Скачиваю «${model}».` };
  }

  return { plan, run, whenIdle: (): Promise<void> => running };
}

export type SetupService = ReturnType<typeof createSetupService>;
