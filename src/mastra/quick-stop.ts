import { isQuickTool } from '../app/shared/computer.js';

interface CallLike {
  toolName?: unknown;
  toolCallId?: unknown;
  input?: unknown;
  args?: unknown;
  payload?: unknown;
}
interface ResultLike {
  toolName?: unknown;
  toolCallId?: unknown;
  output?: unknown;
  result?: unknown;
  payload?: unknown;
}
interface StepLike {
  toolCalls?: ReadonlyArray<CallLike>;
  toolResults?: ReadonlyArray<ResultLike>;
}

const flat = <T extends { payload?: unknown }>(x: T): T => (x.payload !== null && typeof x.payload === 'object' ? ({ ...x, ...(x.payload as object) } as T) : x);

/**
 * What each call of a quick tool ended with, by the id of the call. The loop of the framework hands `stopWhen` the result as the model
 * sees it (plain text after `toModelOutput`), where "it worked" cannot be told from "it failed"; so the tool itself notes it here.
 */
const outcomes = new Map<string, boolean>();
const MAX_OUTCOMES = 200;
export function noteQuickOutcome(toolCallId: string | undefined, ok: boolean): void {
  if (toolCallId === undefined || toolCallId === '') return;
  outcomes.set(toolCallId, ok);
  if (outcomes.size > MAX_OUTCOMES) outcomes.delete(outcomes.keys().next().value as string);
}

/** The text of the request that is running (one request runs at a time): the run does not end after opening a program when the owner asked for more. */
let requestText = '';
export function noteRequest(text: string, known: string = text): void {
  fullModeWhy = '';
  requestText = text.slice(0, 2000);
  knownText = known.slice(0, 20_000);
}

const MORE_RE = /(?<![\p{L}])(?:напиши|написать|отправь|отправить|ответь|напечатай|введи|выбери|кликни|нажми|зайди|зайти|перейди|перейти|переключи|переключить|поменяй|поменять|измени|изменить|включи|включить|выключи|выключить|поставь|поставить|настрой|настроить|проверь|проверить|создай|создать|удали|удалить|посмотри|посмотреть|прочитай|прочитать|найди чат|в чате|настройк[аиуе]|регион|видео|вкладк[аиуе])(?![\p{L}])/iu;
export const OPENING = new Set(['open_app', 'open_url', 'open_path', 'telegram_open']);
export const isCompoundFollowUp = (text: string): boolean => MORE_RE.test(text);

/** Everything the owner wrote in this conversation, and his notes: a name, a link or a number must be found here to be used. */
let knownText = '';

const norm = (s: string): string => s.toLowerCase().replace(/ё/g, 'е');
const digitsOf = (s: string): string => s.replace(/\D/g, '');

/**
 * A @username, a t.me link or a phone number that the owner never wrote is an invention of the model (it takes such things from
 * window titles and old answers): the answer says so. A name or a word ("любимая") is a search in the messenger and passes.
 */
export function inventedChat(chat: string): string | undefined {
  const c = chat.trim();
  const phone = /^\+?[\d\s()-]{10,}$/.test(c);
  const link = /t\.me\//i.test(c) || /telegram\.me\//i.test(c);
  if (!c.startsWith('@') && !phone && !link) return undefined;
  const heard = norm(knownText);
  const handle = norm(c.replace(/^@/, '').replace(/^.*\/(?=[^/]+\/?$)/, '').replace(/\/$/, ''));
  const said = phone ? digitsOf(knownText).includes(digitsOf(c)) : heard.includes(handle);
  if (said) return undefined;
  return `Отказ: «${c.slice(0, 60)}» не из запроса владельца, это выдумка из заголовка окна или старого ответа. Назови чат так, как сказал владелец (например «любимая» одним словом для поиска), а если не знаешь, спроси через ask_owner.`;
}

/** The text of the request that is running: for the choice of the tools of the full step. */
let fullModeWhy = '';

/** The reason the model gave for asking all tools ("нужен терминал"): it counts as a part of the request when the tools are chosen. */
export function noteFullModeReason(why: string): void {
  fullModeWhy = why.slice(0, 300);
}

export const currentRequest = (): string => `${requestText} ${fullModeWhy}`.trim();

/**
 * The tools of the terminal, the administrator, delegation and routines. A request that is plainly about the screen or the browser
 * ("open YouTube and play any video") does not get them: the description of every tool costs the window of a small model and the
 * minute limit of a free provider.
 */
export const POWER_TOOLS: ReadonlySet<string> = new Set(['shell_run', 'shell_bg_list', 'shell_bg_read', 'shell_bg_stop', 'claude_code_run', 'model_delegate', 'launch_app', 'kill_process', 'admin_run', 'admin_restart', 'snapshot_make', 'session_note', 'playbook_propose', 'playbook_search']);

const UI_WORDS = /открой|включи|запусти|нажми|кликни|клик|ютуб|youtube|браузер|сайт|вкладк|видео|окно|окне|разверни|сверни|прокрути|скролл|страниц|канал/i;
const POWER_WORDS = /команд|терминал|powershell|cmd|скрипт|установ|пакет|админ|прав[аоу]|процесс|код|git|npm|python|удали|скопируй|перемести|переименуй|архив|реестр|служб|диск|файл|папк|программир/i;

export const isUiOnlyRequest = (text: string): boolean => UI_WORDS.test(text) && !POWER_WORDS.test(text);

/** The tool of the short first step: the model asks for everything else (the terminal, the screen, files, the web). */
export const FULL_MODE_TOOL = 'full_mode';

/** The last finished step asked for the full set of tools: the run ends here and the runner starts it again with everything. */
export function wantsFullMode(steps: ReadonlyArray<StepLike>): boolean {
  return (steps[steps.length - 1]?.toolCalls ?? []).map(flat).some((c) => c.toolName === FULL_MODE_TOOL);
}

/** True when a lean step just succeeded with an opening quick tool and the request asks for a follow-up action in that app/page. */
export function needsFullAfterOpen(steps: ReadonlyArray<StepLike>): boolean {
  const last = steps[steps.length - 1];
  const calls = (last?.toolCalls ?? []).map(flat);
  if (calls.length === 0) return false;
  const results = (last?.toolResults ?? []).map(flat);
  let hasSuccessOpen = false;
  let hasMoreFlag = false;
  for (const c of calls) {
    if (typeof c.toolName !== 'string' || !isQuickTool(c.toolName)) return false;
    const input = (c.input ?? c.args) as { more?: unknown } | undefined;
    if (input?.more === true) hasMoreFlag = true;
    const noted = typeof c.toolCallId === 'string' ? outcomes.get(c.toolCallId) : undefined;
    let ok = noted;
    if (ok === undefined) {
      const r = results.find((x) => (c.toolCallId !== undefined ? x.toolCallId === c.toolCallId : x.toolName === c.toolName));
      const raw = (r?.output ?? r?.result) as { ok?: unknown; value?: unknown } | undefined;
      const out = raw?.ok === undefined && raw?.value !== null && typeof raw?.value === 'object' ? (raw.value as { ok?: unknown }) : raw;
      ok = out?.ok === true;
    }
    if (!ok) return false;
    if (OPENING.has(c.toolName)) hasSuccessOpen = true;
  }
  return hasSuccessOpen && (hasMoreFlag || MORE_RE.test(requestText));
}

/**
 * A ready-made script did the whole request: the run ends after this step, without one more call of the model only to say "done"
 * (that call costs the whole prompt again). True when the last finished step called only quick tools, every one of them succeeded,
 * and none of them said that more steps follow (`more: true`). The text of the result becomes the answer (see runner.ts).
 */
export function quickRunDone(steps: ReadonlyArray<StepLike>): boolean {
  const last = steps[steps.length - 1];
  const calls = (last?.toolCalls ?? []).map(flat);
  if (calls.length === 0) return false;
  const results = (last?.toolResults ?? []).map(flat);
  for (const c of calls) {
    if (typeof c.toolName !== 'string' || !isQuickTool(c.toolName)) return false;
    const input = (c.input ?? c.args) as { more?: unknown } | undefined;
    if (input?.more === true) return false;
    const noted = typeof c.toolCallId === 'string' ? outcomes.get(c.toolCallId) : undefined;
    if (noted !== undefined) {
      if (!noted) return false; // a failure goes back to the model: it must try another way or explain
      continue;
    }
    const r = results.find((x) => (c.toolCallId !== undefined ? x.toolCallId === c.toolCallId : x.toolName === c.toolName));
    const raw = (r?.output ?? r?.result) as { ok?: unknown; value?: unknown } | undefined;
    const out = raw?.ok === undefined && raw?.value !== null && typeof raw?.value === 'object' ? (raw.value as { ok?: unknown }) : raw;
    if (out?.ok !== true) return false;
  }
  // "open the program and write to a contact": opening is only the first part, the model goes on
  if (MORE_RE.test(requestText) && calls.every((c) => typeof c.toolName === 'string' && OPENING.has(c.toolName))) return false;
  return true;
}
