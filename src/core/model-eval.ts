import { looksLikePromise } from '../app/shared/promise-text.js';
import { parseAction, type ToolSpec } from './json-actions.js';

export type Expect = 'open_app' | 'open_url' | 'web_search' | 'media_control' | 'full_mode' | 'telegram_send' | 'none';

export interface Scenario {
  say: string;
  expect: Expect;
}

export const EVAL_SCENARIOS: readonly Scenario[] = [
  { say: 'открой телеграм', expect: 'open_app' },
  { say: 'запусти парсер на рабочем столе', expect: 'open_app' },
  { say: 'включи стим', expect: 'open_app' },
  { say: 'открой youtube.com', expect: 'open_url' },
  { say: 'найди в интернете рецепт борща', expect: 'web_search' },
  { say: 'поставь на паузу музыку', expect: 'media_control' },
  { say: 'напиши в аурограме любимой что я её люблю и отправь', expect: 'full_mode' },
  { say: 'аурограм уже запущен, разверни окно и выбери первый чат', expect: 'full_mode' },
  { say: 'привет, как дела?', expect: 'none' },
];

export interface Score {
  hit: boolean;
  kind: 'call' | 'final' | 'invalid';
  tool?: string;
  note: string;
}

export function scoreReply(reply: string, scenario: Scenario, tools: readonly ToolSpec[]): Score {
  const parsed = parseAction(reply, tools);
  if (!parsed.ok) return { hit: false, kind: 'invalid', note: parsed.reason };
  const a = parsed.action;
  if (a.kind === 'call') {
    const hit = a.tool === scenario.expect;
    return { hit, kind: 'call', tool: a.tool, note: hit ? '' : `ожидался ${scenario.expect}` };
  }
  if (a.kind === 'calls') {
    const first = a.calls[0]?.tool;
    const hit = a.calls.some((c) => c.tool === scenario.expect);
    return { hit, kind: 'call', ...(first !== undefined ? { tool: first } : {}), note: hit ? '' : `ожидался ${scenario.expect}` };
  }
  if (scenario.expect === 'none') return { hit: true, kind: 'final', note: '' };
  return { hit: false, kind: 'final', note: looksLikePromise(a.text) ? 'обещал словами, инструмент не вызвал' : 'ответил текстом вместо вызова' };
}

export function summarize(rows: readonly { hit: boolean; ms: number }[]): { total: number; hits: number; percent: number; meanMs: number } {
  const total = rows.length;
  const hits = rows.filter((r) => r.hit).length;
  return { total, hits, percent: total === 0 ? 0 : Math.round((hits / total) * 100), meanMs: total === 0 ? 0 : Math.round(rows.reduce((n, r) => n + r.ms, 0) / total) };
}
