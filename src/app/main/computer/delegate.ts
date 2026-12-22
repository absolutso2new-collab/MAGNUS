import { randomUUID } from 'node:crypto';
import { presetById } from '../../../config/provider-presets.js';
import { redact } from '../../../core/redact.js';
import type { ActionEntry } from '../../../security/action-log.js';
import { filterSecrets } from '../../../security/secret-filter.js';
import { wrapUntrusted } from '../../shared/data-label.js';
import { brokerPlaceholder, type NetReply, type NetRequest } from '../../shared/key-broker.js';
import type { ComputerCallMessage } from '../../shared/computer.js';

export interface DelegateDeps {
  /** The cloud models that can be used right now (a key and the owner's consent), in the owner's order. */
  providers: () => readonly { id: string; model: string }[];
  /** The key broker of main: it adds the real key to the headers. This module only ever holds the placeholder. */
  broker: { handle(m: NetRequest | { type: 'net_abort'; id: string }, reply: (r: NetReply) => void): Promise<void> };
  known: () => readonly (string | undefined)[];
  actionLog: { append(e: ActionEntry): void };
  timeoutMs?: number;
}

const MAX_ANSWER = 60_000;
const SYSTEM = 'You are a strong assistant for coding and large tasks. Answer with the result only: code in full, files named, steps short. You cannot run anything; the caller writes the files and runs the tests.';

function build(provider: string, model: string, task: string): { url: string; headers: Record<string, string>; body: string } | undefined {
  const preset = presetById(provider);
  if (!preset) return undefined;
  const key = brokerPlaceholder(preset.keyName);
  if (provider === 'gemini') {
    return {
      url: `${preset.baseUrl}/models/${encodeURIComponent(model)}:generateContent`,
      headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({ systemInstruction: { parts: [{ text: SYSTEM }] }, contents: [{ role: 'user', parts: [{ text: task }] }] }),
    };
  }
  return {
    url: `${preset.baseUrl}/chat/completions`,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify({ model, messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: task }], max_tokens: 8000 }),
  };
}

function answerOf(provider: string, raw: string): string | undefined {
  try {
    const j = JSON.parse(raw) as { choices?: { message?: { content?: unknown } }[]; candidates?: { content?: { parts?: { text?: unknown }[] } }[] };
    if (provider === 'gemini') {
      const t = (j.candidates?.[0]?.content?.parts ?? []).map((p) => (typeof p.text === 'string' ? p.text : '')).join('');
      return t === '' ? undefined : t;
    }
    const c = j.choices?.[0]?.message?.content;
    return typeof c === 'string' && c !== '' ? c : undefined;
  } catch {
    return undefined;
  }
}

/**
 * model_delegate: a big or coding task goes to a strong cloud model through main. The request is built here with a placeholder instead of the
 * key; the key broker checks the host and puts the real key into the headers. Secrets are cut out of the task before it leaves and out of the
 * answer before the agent reads it; the answer is data. The journal keeps only sizes.
 */
export function createDelegate(deps: DelegateDeps) {
  const audit = (decision: ActionEntry['decision'], result: unknown, args: Record<string, unknown>, runId: string) => {
    try {
      deps.actionLog.append({ tool: 'computer:model_delegate', args, decision, result, taskId: runId });
    } catch {
      // the journal must not block
    }
  };

  return {
    async call(args: { task: string; provider?: string | undefined }, msg: ComputerCallMessage): Promise<{ ok: boolean; text: string }> {
      if (msg.localOnly) {
        audit('denied', { rule: 'private' }, {}, msg.runId);
        return { ok: false, text: 'В режиме «Приватно» облачные модели не вызываются. Выполни задачу локально или попроси владельца выключить «Приватно».' };
      }
      const list = deps.providers();
      const pick = args.provider === undefined ? list[0] : list.find((p) => p.id === args.provider);
      if (!pick) {
        audit('denied', { rule: 'no_provider' }, {}, msg.runId);
        return { ok: false, text: args.provider === undefined ? 'Нет доступной облачной модели: нужен ключ и согласие владельца в разделе «Модели и ключи».' : `Облачная модель «${args.provider.slice(0, 40)}» недоступна (нет ключа, согласия или такого провайдера). Доступны: ${list.map((p) => p.id).join(', ') || 'нет'}.` };
      }
      const known = deps.known();
      const task = filterSecrets(redact(args.task, known), { known });
      const req = build(pick.id, pick.model, task);
      if (!req) return { ok: false, text: 'Провайдер не найден.' };
      const id = randomUUID().slice(0, 12);
      let status = 0;
      let raw = '';
      let failure: string | undefined;
      const call = deps.broker.handle({ type: 'net_request', id, provider: pick.id, url: req.url, method: 'POST', headers: req.headers, body: req.body }, (r) => {
        if (r.type === 'net_head') status = r.status;
        else if (r.type === 'net_chunk') raw += Buffer.from(r.data, 'base64').toString('utf8');
        else if (r.type === 'net_error') failure = r.message;
      });
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timedOut = new Promise<'timeout'>((resolve) => {
        timer = setTimeout(() => resolve('timeout'), deps.timeoutMs ?? 180_000);
      });
      const outcome = await Promise.race([call.then(() => 'done' as const), timedOut]);
      clearTimeout(timer);
      const meta = { provider: pick.id, taskLength: args.task.length };
      if (outcome === 'timeout') {
        void deps.broker.handle({ type: 'net_abort', id }, () => undefined);
        audit('error', { timeout: true }, meta, msg.runId);
        return { ok: false, text: 'Сильная модель не ответила вовремя. Продолжи другим способом.' };
      }
      if (failure !== undefined) {
        audit('error', { failure: true }, meta, msg.runId);
        return { ok: false, text: `Запрос к сильной модели не удался: ${filterSecrets(redact(failure, known), { known }).slice(0, 200)}` };
      }
      if (status < 200 || status >= 300) {
        audit('error', { status }, meta, msg.runId);
        return { ok: false, text: `Сильная модель вернула ошибку ${status}. Продолжи другим способом.` };
      }
      const text = answerOf(pick.id, raw);
      if (text === undefined) {
        audit('error', { empty: true }, meta, msg.runId);
        return { ok: false, text: 'Сильная модель вернула пустой или непонятный ответ.' };
      }
      audit('auto', { status, answerLength: text.length }, meta, msg.runId);
      return { ok: true, text: wrapUntrusted('model_delegate', filterSecrets(redact(text.slice(0, MAX_ANSWER), known), { known })) };
    },
  };
}

export type Delegate = ReturnType<typeof createDelegate>;
