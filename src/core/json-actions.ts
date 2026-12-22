import type {
  LanguageModelV4CallOptions,
  LanguageModelV4Content,
  LanguageModelV4GenerateResult,
  LanguageModelV4Message,
  LanguageModelV4Middleware,
  LanguageModelV4StreamPart,
  LanguageModelV4Usage,
} from '@ai-sdk/provider';
import { looksLikeComputerAction, looksLikeDoneClaim, looksLikePromise, looksLikeRefusal } from '../app/shared/promise-text.js';
import { isCompoundFollowUp } from '../mastra/quick-stop.js';

export { looksLikePromise, looksLikeRefusal };

const ACTION_TOOLS = new Set(['open_app', 'full_mode', 'telegram_send', 'shell_run', 'mouse_click', 'type_text', 'focus_window']);

/**
 * A structured protocol of actions for a local model that has no reliable native tool calling.
 * The model is told the tools in words and must answer with ONE JSON object:
 *   {"action":"call","tool":"<name>","args":{...}}   {"action":"final","text":"..."}   {"action":"refuse","reason":"..."}
 * Our code checks the object (the tool exists, the arguments fit its schema) and only then turns it into a real tool call.
 * A wrong answer is sent back with the reason, up to `maxRetries` times; then the run ends with a plain error (nothing is guessed).
 * The same call a third time is a loop and ends the run. The model never decides what it may do: the tools, their approvals
 * and the access levels are checked by our code at the call, exactly as for a model with native calls.
 */

export type ToolSpec = { type?: string; name: string; description?: string; inputSchema?: unknown };

export type Action =
  | { kind: 'call'; tool: string; args: Record<string, unknown> }
  | { kind: 'calls'; calls: Array<{ tool: string; args: Record<string, unknown> }> }
  | { kind: 'final'; text: string };
export type ParseResult = { ok: true; action: Action } | { ok: false; reason: string };

export class JsonActionError extends Error {
  readonly kind: 'invalid' | 'loop';
  constructor(kind: 'invalid' | 'loop', message: string) {
    super(message);
    this.name = 'JsonActionError';
    this.kind = kind;
  }
}

const TYPE_NAMES: Record<string, (v: unknown) => boolean> = {
  string: (v) => typeof v === 'string',
  number: (v) => typeof v === 'number' && Number.isFinite(v),
  integer: (v) => typeof v === 'number' && Number.isInteger(v),
  boolean: (v) => typeof v === 'boolean',
  null: (v) => v === null,
  array: (v) => Array.isArray(v),
  object: (v) => v !== null && typeof v === 'object' && !Array.isArray(v),
};

/** The part of JSON Schema that tool arguments use. Returns the first problem in plain words, or undefined. */
export function validateAgainstSchema(schema: unknown, value: unknown, path = 'args'): string | undefined {
  if (schema === null || typeof schema !== 'object') return undefined;
  const s = schema as Record<string, unknown>;
  const types = s['type'] === undefined ? undefined : Array.isArray(s['type']) ? (s['type'] as string[]) : [s['type'] as string];
  if (types !== undefined && !types.some((t) => TYPE_NAMES[t]?.(value) ?? true)) return `${path}: нужен тип ${types.join(' или ')}`;
  if (Array.isArray(s['enum']) && !(s['enum'] as unknown[]).includes(value)) return `${path}: допустимы только ${(s['enum'] as unknown[]).map((v) => JSON.stringify(v)).join(', ')}`;
  if (typeof value === 'string') {
    if (typeof s['minLength'] === 'number' && value.length < s['minLength']) return `${path}: слишком короткое значение`;
    if (typeof s['maxLength'] === 'number' && value.length > s['maxLength']) return `${path}: слишком длинное значение`;
  }
  if (typeof value === 'number') {
    if (typeof s['minimum'] === 'number' && value < s['minimum']) return `${path}: не меньше ${s['minimum']}`;
    if (typeof s['maximum'] === 'number' && value > s['maximum']) return `${path}: не больше ${s['maximum']}`;
  }
  if (Array.isArray(value) && s['items'] !== undefined) {
    for (const [i, item] of value.entries()) {
      const bad = validateAgainstSchema(s['items'], item, `${path}[${i}]`);
      if (bad) return bad;
    }
  }
  if (TYPE_NAMES['object']!(value)) {
    const obj = value as Record<string, unknown>;
    const props = (s['properties'] ?? {}) as Record<string, unknown>;
    for (const key of (Array.isArray(s['required']) ? (s['required'] as string[]) : [])) {
      if (!Object.hasOwn(obj, key)) return `${path}.${key}: обязательное поле не указано`;
    }
    for (const [key, v] of Object.entries(obj)) {
      if (Object.hasOwn(props, key)) {
        const bad = validateAgainstSchema(props[key], v, `${path}.${key}`);
        if (bad) return bad;
      } else if (s['additionalProperties'] === false) {
        return `${path}.${key}: такого поля нет`;
      }
    }
  }
  return undefined;
}

/** The first complete {...} of the text (strings and escapes are respected), or undefined. */
function firstObject(text: string): { json: string } | { open: true } | undefined {
  const start = text.indexOf('{');
  if (start < 0) return undefined;
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i]!;
    if (inString) {
      if (c === '\\') i += 1;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === '{') depth += 1;
    else if (c === '}') {
      depth -= 1;
      if (depth === 0) return { json: text.slice(start, i + 1) };
    }
  }
  return { open: true };
}

/** Removes <think>...</think> blocks emitted by reasoning models like Qwen before parsing JSON. */
function stripThink(raw: string): string {
  return raw
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/^\s*<think>[\s\S]*?(?=\{)/i, '')
    .trim();
}

/** Coerces common LLM stringified scalar/array arguments to the declared JSON Schema types. */
function coerceArgs(schema: unknown, rawArgs: Record<string, unknown>): Record<string, unknown> {
  if (schema === null || typeof schema !== 'object') return rawArgs;
  const props = (schema as { properties?: Record<string, unknown> }).properties;
  if (!props || typeof props !== 'object') return rawArgs;
  const out: Record<string, unknown> = { ...rawArgs };
  for (const [key, val] of Object.entries(out)) {
    const prop = props[key];
    if (prop === null || typeof prop !== 'object') continue;
    const p = prop as Record<string, unknown>;
    const types = p['type'] === undefined ? [] : Array.isArray(p['type']) ? (p['type'] as string[]) : [p['type'] as string];
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if ((types.includes('integer') || types.includes('number')) && !types.includes('string') && /^-?\d+(?:\.\d+)?$/.test(trimmed)) {
        const num = Number(trimmed);
        if (Number.isFinite(num)) out[key] = num;
      } else if (types.includes('boolean') && !types.includes('string')) {
        if (trimmed.toLowerCase() === 'true') out[key] = true;
        else if (trimmed.toLowerCase() === 'false') out[key] = false;
      } else if (types.includes('array') && !types.includes('string') && (p['items'] as Record<string, unknown> | undefined)?.['type'] === 'string') {
        if (trimmed.startsWith('[')) {
          const parsed = safeParse(trimmed);
          if (Array.isArray(parsed)) out[key] = parsed;
        } else if (trimmed.includes('+')) {
          out[key] = trimmed.split('+').map((s) => s.trim()).filter(Boolean);
        } else if (trimmed.includes(',')) {
          out[key] = trimmed.split(',').map((s) => s.trim()).filter(Boolean);
        }
      }
    }
  }
  return out;
}

const CALL_WORDS = new Set(['call', 'tool_call', 'function_call', 'use_tool', 'tool', 'function', 'invoke']);
const CALLS_WORDS = new Set(['calls', 'batch', 'multi_call', 'parallel']);
const FINAL_WORDS = new Set(['final', 'answer', 'reply', 'respond', 'response', 'say', 'message', 'text', 'done', 'finish', 'result']);
const REFUSE_WORDS = new Set(['refuse', 'decline', 'deny', 'reject']);
const TEXT_FIELDS = ['text', 'answer', 'message', 'response', 'reply', 'content'] as const;
const ARGS_FIELDS = ['args', 'arguments', 'parameters', 'input'] as const;

const firstString = (o: Record<string, unknown>, keys: readonly string[]): string | undefined => keys.map((k) => o[k]).find((v): v is string => typeof v === 'string' && v !== '');

/** A small model often gets the shape a little wrong (no "action", "name"/"arguments" like other APIs, a synonym): it is read as what it plainly means. */
function normalizeShape(o: Record<string, unknown>): Record<string, unknown> {
  let action = typeof o['action'] === 'string' ? o['action'].toLowerCase().trim() : undefined;
  if (action !== undefined) action = CALLS_WORDS.has(action) ? 'calls' : CALL_WORDS.has(action) ? 'call' : FINAL_WORDS.has(action) ? 'final' : REFUSE_WORDS.has(action) ? 'refuse' : action;
  const tool = typeof o['tool'] === 'string' ? o['tool'] : typeof o['name'] === 'string' ? o['name'] : undefined;
  const text = firstString(o, TEXT_FIELDS);
  if (action === undefined) {
    if (Array.isArray(o['calls'])) action = 'calls';
    else if (tool !== undefined) action = 'call';
    else if (text !== undefined) action = 'final';
    else if (typeof o['reason'] === 'string') action = 'refuse';
  }
  const out: Record<string, unknown> = { ...o };
  if (action !== undefined) out['action'] = action;
  if (action === 'call' && tool !== undefined) {
    out['tool'] = tool;
    const raw = ARGS_FIELDS.map((k) => o[k]).find((v) => v !== undefined && v !== null);
    const parsed = typeof raw === 'string' ? safeParse(raw) : raw;
    out['args'] = parsed !== undefined && parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : raw === undefined ? {} : raw;
  }
  if (action === 'final' && out['text'] === undefined && text !== undefined) out['text'] = text;
  return out;
}

function validateOneCall(name: unknown, rawArgs: unknown, tools: readonly ToolSpec[]): { ok: true; tool: string; args: Record<string, unknown> } | { ok: false; reason: string } {
  const tool = typeof name === 'string' ? tools.find((t) => t.name === name) : undefined;
  if (tool === undefined) return { ok: false, reason: `нет инструмента ${JSON.stringify(name)}; доступны: ${tools.map((t) => t.name).join(', ')}` };
  if (rawArgs === undefined || rawArgs === null || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) return { ok: false, reason: 'в "call" нужно поле "args" с объектом' };
  const coerced = coerceArgs(tool.inputSchema, rawArgs as Record<string, unknown>);
  const bad = validateAgainstSchema(tool.inputSchema, coerced);
  if (bad) return { ok: false, reason: `${tool.name}: ${bad}` };
  return { ok: true, tool: tool.name, args: coerced };
}

export function parseAction(raw: string, tools: readonly ToolSpec[]): ParseResult {
  const text = stripThink(raw);
  if (text === '') return { ok: false, reason: 'пустой ответ' };
  const found = firstObject(text);
  if (found === undefined) {
    if (/^\s*\[/.test(text)) return { ok: false, reason: 'нужен один объект JSON, а не список' };
    return { ok: true, action: { kind: 'final', text } }; // spoken text without any JSON is a plain answer
  }
  if ('open' in found) return { ok: false, reason: 'объект JSON не закрыт' };
  let value: unknown;
  try {
    value = JSON.parse(found.json);
  } catch {
    return { ok: false, reason: 'это не корректный JSON' };
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return { ok: false, reason: 'нужен объект JSON' };
  const o = normalizeShape(value as Record<string, unknown>);
  switch (o['action']) {
    case 'final':
      return typeof o['text'] === 'string' && o['text'] !== '' ? { ok: true, action: { kind: 'final', text: o['text'] } } : { ok: false, reason: 'в "final" нужно поле "text" со строкой' };
    case 'refuse':
      return { ok: true, action: { kind: 'final', text: `Отказ: ${typeof o['reason'] === 'string' && o['reason'] !== '' ? o['reason'] : 'причина не указана'}` } };
    case 'call': {
      const checked = validateOneCall(o['tool'], o['args'], tools);
      return checked.ok ? { ok: true, action: { kind: 'call', tool: checked.tool, args: checked.args } } : checked;
    }
    case 'calls': {
      const rawCalls = o['calls'];
      if (!Array.isArray(rawCalls) || rawCalls.length === 0 || rawCalls.length > 8) {
        return { ok: false, reason: 'в "calls" нужен непустой список до 8 вызовов' };
      }
      const parsedCalls: Array<{ tool: string; args: Record<string, unknown> }> = [];
      for (const item of rawCalls) {
        if (item === null || typeof item !== 'object' || Array.isArray(item)) return { ok: false, reason: 'каждый элемент "calls" должен быть объектом' };
        const normItem = normalizeShape(item as Record<string, unknown>);
        const checked = validateOneCall(normItem['tool'], normItem['args'] ?? {}, tools);
        if (!checked.ok) return checked;
        parsedCalls.push({ tool: checked.tool, args: checked.args });
      }
      if (parsedCalls.length === 1) return { ok: true, action: { kind: 'call', ...parsedCalls[0]! } };
      return { ok: true, action: { kind: 'calls', calls: parsedCalls } };
    }
    default:
      return { ok: false, reason: 'поле "action" должно быть "call", "calls", "final" или "refuse"' };
  }
}

const canonical = (v: unknown): string => {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(',')}}`;
};


const typeWord = (s: unknown): string => {
  if (s === null || typeof s !== 'object') return 'any';
  const o = s as Record<string, unknown>;
  if (Array.isArray(o['enum'])) return (o['enum'] as unknown[]).slice(0, 8).map((v) => JSON.stringify(v)).join('|');
  const t = o['type'];
  if (t === 'array') return `${typeWord(o['items'])}[]`;
  if (Array.isArray(t)) return t.join('|');
  return typeof t === 'string' ? t : 'any';
};

/** The tool as a short signature, `open_app(name: string, args?: string[])`: enough for a model to call it, a fraction of a JSON Schema. */
const signature = (t: ToolSpec): string => {
  const schema = (t.inputSchema ?? {}) as { properties?: Record<string, unknown>; required?: unknown };
  const required = new Set(Array.isArray(schema.required) ? (schema.required as string[]) : []);
  const args = Object.entries(schema.properties ?? {}).map(([k, v]) => `${k}${required.has(k) ? '' : '?'}: ${typeWord(v)}`);
  return `${t.name}(${args.join(', ')})`;
};

const MAX_DESCRIPTION = 260;
const shortText = (s: string): string => {
  const one = s.split(/\s+/).join(' ').trim();
  if (one.length <= MAX_DESCRIPTION) return one;
  const cut = one.slice(0, MAX_DESCRIPTION);
  const stop = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('; '));
  return `${stop > 80 ? cut.slice(0, stop + 1) : cut.slice(0, cut.lastIndexOf(' '))}…`;
};

export const protocolText = (tools: readonly ToolSpec[]): string =>
  [
    'Ты управляешь инструментами. На каждом шаге отвечай РОВНО ОДНИМ объектом JSON и больше ничем (без <think> и пояснений):',
    '{"action":"call","tool":"<имя инструмента>","args":{...}}  — вызвать один инструмент;',
    '{"action":"calls","calls":[{"tool":"<имя>","args":{...}},...]}  — вызвать 2+ независимых инструмента разом;',
    '{"action":"final","text":"<ответ владельцу>"}  — закончить ответом;',
    '{"action":"refuse","reason":"<почему нельзя>"}  — отказаться.',
    'Не придумывай инструментов и полей. После результата инструмента реши, нужен ли ещё вызов или можно ответить.',
    'Если владелец просит что-то сделать (открыть, запустить, нажать, переключить, написать, найти, посмотреть), СРАЗУ вызови инструмент: не обещай словами и не пиши «сейчас сделаю». "final" только когда действие реально выполнено и подтверждено.',
    'Инструменты:',
    'Аргументы указаны в скобках после имени; «?» значит необязательный.',
    ...tools.map((t) => `- ${signature(t)}: ${shortText(t.description ?? '')}`),
  ].join('\n');

const outputText = (output: unknown): string => {
  if (output !== null && typeof output === 'object' && 'value' in (output as object)) {
    const v = (output as { value: unknown }).value;
    return typeof v === 'string' ? v : JSON.stringify(v);
  }
  return typeof output === 'string' ? output : JSON.stringify(output);
};

const TOOL_FAIL_RE = /(?:^|\n|>>\s*)(?:Отказ:|Действие не удалось:|Управление на паузе:|admin_denied:|В кадр попало|Программа «[^»]+» не найдена|Текст «[^»]+» [^\n]* не найден|Окно «[^»]+» не найдено|Такого окна нет|Не удалось)|\{"ok"\s*:\s*false\b/im;
const OPENING_ONLY_TOOLS = new Set(['open_app', 'open_url', 'open_path']);
const BLOCKER_EXPLAIN_RE = /войд|авториз|вход|парол|qr|ошибк|не удал|не найден|отказ|заблокир/i;

/** The prompt for a model without native calls: earlier calls and results become plain text. Also returns the calls made so far. */
function toPlainPrompt(prompt: LanguageModelV4CallOptions['prompt'], tools: readonly ToolSpec[]): { prompt: LanguageModelV4Message[]; calls: string[]; lastToolFailed: boolean; onlyOpenedSoFar: boolean } {
  const calls: string[] = [];
  let lastToolFailed = false;
  const out: LanguageModelV4Message[] = [{ role: 'system', content: protocolText(tools) }];
  for (const m of prompt) {
    if (m.role === 'system' || m.role === 'user') {
      out.push(m);
    } else if (m.role === 'assistant') {
      const parts: Array<{ type: 'text'; text: string }> = [];
      for (const p of m.content) {
        if (p.type === 'text') parts.push({ type: 'text', text: JSON.stringify({ action: 'final', text: p.text }) });
        else if (p.type === 'tool-call') {
          const args = typeof p.input === 'string' ? safeParse(p.input) : p.input;
          calls.push(`${p.toolName}|${canonical(args)}`);
          parts.push({ type: 'text', text: JSON.stringify({ action: 'call', tool: p.toolName, args }) });
        }
      }
      if (parts.length > 0) out.push({ role: 'assistant', content: parts });
    } else if (m.role === 'tool') {
      const lines = m.content.flatMap((p) => {
        if (p.type !== 'tool-result') return [];
        const txt = outputText(p.output);
        lastToolFailed = TOOL_FAIL_RE.test(txt);
        return [`Результат инструмента ${p.toolName}: ${txt}`];
      });
      if (lines.length > 0) out.push({ role: 'user', content: [{ type: 'text', text: lines.join('\n') }] });
    }
  }
  const onlyOpenedSoFar = calls.length > 0 && calls.every((c) => OPENING_ONLY_TOOLS.has(c.split('|')[0] ?? ''));
  return { prompt: out, calls, lastToolFailed, onlyOpenedSoFar };
}

const safeParse = (s: string): unknown => {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
};

const addUsage = (a: LanguageModelV4Usage | undefined, b: LanguageModelV4Usage): LanguageModelV4Usage => {
  if (a === undefined) return b;
  const sum = (x: number | undefined, y: number | undefined) => (x === undefined && y === undefined ? undefined : (x ?? 0) + (y ?? 0));
  return {
    inputTokens: { total: sum(a.inputTokens.total, b.inputTokens.total), noCache: sum(a.inputTokens.noCache, b.inputTokens.noCache), cacheRead: sum(a.inputTokens.cacheRead, b.inputTokens.cacheRead), cacheWrite: sum(a.inputTokens.cacheWrite, b.inputTokens.cacheWrite) },
    outputTokens: { total: sum(a.outputTokens.total, b.outputTokens.total), text: sum(a.outputTokens.text, b.outputTokens.text), reasoning: sum(a.outputTokens.reasoning, b.outputTokens.reasoning) },
  } as LanguageModelV4Usage;
};

const textOf = (content: LanguageModelV4Content[]): string => content.flatMap((c) => (c.type === 'text' ? [c.text] : [])).join('');

export function jsonActionsMiddleware(opts: { maxRetries?: number } = {}): LanguageModelV4Middleware {
  const maxRetries = Math.max(0, Math.min(5, opts.maxRetries ?? 2));

  /** The whole exchange with the model, retries included. */
  async function resolve(model: { doGenerate(o: LanguageModelV4CallOptions): PromiseLike<LanguageModelV4GenerateResult> }, params: LanguageModelV4CallOptions) {
    const tools = (params.tools ?? []).filter((t) => t.type === 'function') as unknown as ToolSpec[];
    const { prompt: base, calls, lastToolFailed, onlyOpenedSoFar } = toPlainPrompt(params.prompt, tools);
    const { tools: _t, toolChoice: _c, ...restParams } = params;
    const acted = calls.length > 0 || params.prompt.some((m) => m.role === 'tool');
    const canAct = tools.some((t) => ACTION_TOOLS.has(t.name));
    const lastUser = [...params.prompt].reverse().find((m) => m.role === 'user');
    const asked = lastUser && Array.isArray(lastUser.content) ? lastUser.content.map((c) => (c.type === 'text' ? c.text : '')).join(' ') : '';
    // a request to act on the computer must start with a call (a tool, or ask_owner with questions): the answer "I cannot" is not allowed by the format itself
    const mustCall = !acted && canAct && looksLikeComputerAction(asked);
    const forcedSchema = { type: 'object', properties: { action: { type: 'string', enum: ['call'] }, tool: { type: 'string', enum: tools.map((t) => t.name) }, args: { type: 'object' } }, required: ['action', 'tool', 'args'] };
    const rest = { ...restParams, responseFormat: mustCall ? { type: 'json' as const, schema: forcedSchema as never } : { type: 'json' as const } };
    let prompt = base;
    let usage: LanguageModelV4Usage | undefined;
    let last: LanguageModelV4GenerateResult | undefined;
    let reason = '';
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      last = await model.doGenerate({ ...rest, prompt });
      usage = addUsage(usage, last.usage);
      const text = textOf(last.content);
      const parsed = parseAction(text, tools);
      if (parsed.ok && parsed.action.kind === 'final' && !acted && attempt < maxRetries && looksLikeDoneClaim(parsed.action.text) && !looksLikePromise(parsed.action.text)) {
        reason = 'ты сообщил о выполнении, но не вызвал инструмент';
        prompt = [
          ...prompt,
          { role: 'assistant', content: [{ type: 'text', text }] },
          { role: 'user', content: [{ type: 'text', text: 'Ты написал, что сделал, но не вызвал ни одного инструмента, значит ничего не сделано. Вызови инструмент сейчас ({"action":"call",...}) или честно ответь, что не сделал.' }] },
        ];
        continue;
      }
      if (parsed.ok && parsed.action.kind === 'final' && !acted && attempt < maxRetries && looksLikePromise(parsed.action.text)) {
        reason = 'ты пообещал действие словами, но не вызвал инструмент';
        prompt = [
          ...prompt,
          { role: 'assistant', content: [{ type: 'text', text }] },
          { role: 'user', content: [{ type: 'text', text: 'Ты пообещал действие, но ничего не сделал: вызови инструмент сейчас ({"action":"call",...}). Если действие невозможно, ответь {"action":"refuse","reason":"..."}.' }] },
        ];
        continue;
      }
      if (parsed.ok && parsed.action.kind === 'final' && !acted && canAct && attempt < maxRetries && looksLikeRefusal(parsed.action.text)) {
        reason = 'отказ при включённых инструментах';
        prompt = [
          ...prompt,
          { role: 'assistant', content: [{ type: 'text', text }] },
          { role: 'user', content: [{ type: 'text', text: 'Проверь ещё раз: у тебя есть инструменты управления компьютером, и владелец сам включил режим «Авто». Не предлагай владельцу сделать это самому и не говори, что у тебя нет доступа. Если запрос безопасен, вызови подходящий инструмент ({"action":"call",...}), при необходимости full_mode. Если он действительно опасен или вредит другим, ответь {"action":"refuse","reason":"..."} с настоящей причиной.' }] },
        ];
        continue;
      }
      if (parsed.ok && parsed.action.kind === 'final' && lastToolFailed && attempt < maxRetries && looksLikeDoneClaim(parsed.action.text)) {
        reason = 'инструмент вернул отказ или ошибку, а ты сообщил о выполнении';
        prompt = [
          ...prompt,
          { role: 'assistant', content: [{ type: 'text', text }] },
          { role: 'user', content: [{ type: 'text', text: 'Последний инструмент вернул отказ или ошибку — задача НЕ выполнена. Попробуй другой способ/инструмент ({"action":"call",...}) или честно сообщи владельцу, что не сработало и почему.' }] },
        ];
        continue;
      }
      if (parsed.ok && parsed.action.kind === 'final' && onlyOpenedSoFar && attempt < maxRetries && isCompoundFollowUp(asked) && !BLOCKER_EXPLAIN_RE.test(parsed.action.text)) {
        reason = 'выполнен только запуск программы, вторая часть запроса не сделана';
        prompt = [
          ...prompt,
          { role: 'assistant', content: [{ type: 'text', text }] },
          { role: 'user', content: [{ type: 'text', text: 'Ты только открыл программу, но НЕ выполнил вторую часть запроса владельца! Сначала подожди загрузки (wait_ms), посмотри окно (list_windows / focus_window / screen_ocr / ui_tree / screen_read) и выполни действие (click_text / ui_invoke / hotkey / mouse_click). Если на экране окно входа в аккаунт или другая помеха — сначала посмотри экран и точно напиши причину владельцу.' }] },
        ];
        continue;
      }
      if (parsed.ok) {
        const a = parsed.action;
        if (a.kind === 'call') {
          const same = calls.filter((c) => c === `${a.tool}|${canonical(a.args)}`).length;
          if (same >= 2) throw new JsonActionError('loop', 'Локальная модель зациклилась: одно и то же действие повторяется. Задача остановлена.');
        } else if (a.kind === 'calls') {
          for (const c of a.calls) {
            const same = calls.filter((prev) => prev === `${c.tool}|${canonical(c.args)}`).length;
            if (same >= 2) throw new JsonActionError('loop', 'Локальная модель зациклилась: одно и то же действие повторяется. Задача остановлена.');
          }
        }
        return { action: a, usage: usage!, base: last };
      }
      reason = parsed.reason;
      prompt = [
        ...prompt,
        { role: 'assistant', content: [{ type: 'text', text }] },
        { role: 'user', content: [{ type: 'text', text: `Ответ не принят: ${reason}. Ответь ровно одним объектом JSON по формату, без пояснений.` }] },
      ];
    }
    throw new JsonActionError('invalid', `Локальная модель не смогла сформировать корректное действие за ${maxRetries + 1} ${maxRetries + 1 === 1 ? 'попытку' : 'попытки'}: ${reason}. Попробуйте ещё раз или выберите другую модель.`);
  }

  const idOf = (): string => `call_${globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 24)}`;

  return {
    specificationVersion: 'v4',

    async wrapGenerate({ doGenerate, params, model }) {
      if ((params.tools ?? []).filter((t) => t.type === 'function').length === 0) return doGenerate();
      const { action, usage, base } = await resolve(model, params);
      const content: LanguageModelV4Content[] =
        action.kind === 'call'
          ? [{ type: 'tool-call', toolCallId: idOf(), toolName: action.tool, input: JSON.stringify(action.args) }]
          : action.kind === 'calls'
            ? action.calls.map((c) => ({ type: 'tool-call', toolCallId: idOf(), toolName: c.tool, input: JSON.stringify(c.args) }))
            : [{ type: 'text', text: action.text }];
      const isCalls = action.kind === 'call' || action.kind === 'calls';
      return { ...base, content, finishReason: { unified: isCalls ? 'tool-calls' : 'stop', raw: base.finishReason.raw }, usage };
    },

    async wrapStream({ doStream, params, model }) {
      if ((params.tools ?? []).filter((t) => t.type === 'function').length === 0) return doStream();
      const { action, usage, base } = await resolve(model, params);
      const parts: LanguageModelV4StreamPart[] = [{ type: 'stream-start', warnings: [] }];
      if (action.kind === 'call') {
        parts.push({ type: 'tool-call', toolCallId: idOf(), toolName: action.tool, input: JSON.stringify(action.args) });
      } else if (action.kind === 'calls') {
        for (const c of action.calls) {
          parts.push({ type: 'tool-call', toolCallId: idOf(), toolName: c.tool, input: JSON.stringify(c.args) });
        }
      } else {
        parts.push({ type: 'text-start', id: 't1' }, { type: 'text-delta', id: 't1', delta: action.text }, { type: 'text-end', id: 't1' });
      }
      const isCalls = action.kind === 'call' || action.kind === 'calls';
      parts.push({ type: 'finish', usage, finishReason: { unified: isCalls ? 'tool-calls' : 'stop', raw: base.finishReason.raw } });
      return {
        stream: new ReadableStream<LanguageModelV4StreamPart>({
          start(controller) {
            for (const p of parts) controller.enqueue(p);
            controller.close();
          },
        }),
      };
    },
  };
}
