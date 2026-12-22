import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createChatService } from '../src/app/main/chat-service.js';
import type { AgentClient } from '../src/app/main/agent-client.js';
import { openHistoryStore, type HistoryStore } from '../src/app/main/history-store.js';
import { openSettingsStore, type SettingsStore } from '../src/app/main/settings-store.js';
import { createUsageService, type UsageService } from '../src/app/main/usage-service.js';
import type { AgentEvent, AgentRunRequest, ModelCallEvent } from '../src/app/shared/agent-protocol.js';
import type { ChatEvent } from '../src/app/shared/chat.js';
import { USAGE_MIN_LIMIT } from '../src/app/shared/usage.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

// P7: the counter of tokens and calls per provider and day, the daily cap per provider, and what the cap does to the order.
// Only numbers are kept: no text of a request or an answer.

let p: TmpProject;
let settings: SettingsStore;
let usage: UsageService;
let history: HistoryStore;
let clock = new Date(2026, 9, 28, 12, 0, 0).getTime();
const audit = vi.fn();
const url = () => `file:${join(p.root, 'state.db').split(String.fromCharCode(92)).join('/')}`;

beforeEach(async () => {
  p = makeTmpProject();
  clock = new Date(2026, 9, 28, 12, 0, 0).getTime();
  audit.mockClear();
  settings = await openSettingsStore({ url: url(), actionLog: { append: vi.fn() } });
  history = await openHistoryStore({ url: url(), secrets: () => [] });
  usage = await createUsageService({ url: url(), settings, actionLog: { append: audit }, now: () => clock });
});
afterEach(async () => {
  await usage.close();
  await settings.close();
  await history.close();
  try {
    p.cleanup();
  } catch {
    // libsql keeps the file handle until garbage collection on Windows
  }
});

const call = (provider: string, over: Partial<ModelCallEvent> = {}): ModelCallEvent => ({ provider, model: 'm', status: 200, ms: 5, ...over });
const rowOf = async (provider: string) => (await usage.panel()).today.find((r) => r.provider === provider);

describe('the counter', () => {
  it('counts calls, failed calls and tokens per provider for today', async () => {
    await usage.recordCall(call('deepseek'));
    await usage.recordCall(call('deepseek'));
    await usage.recordCall(call('deepseek', { status: 429, fallbackReason: 'rate_limit' }));
    await usage.addTokens('deepseek', 1200);
    await usage.addTokens('deepseek', 300);
    await usage.recordCall(call('groq'));
    expect(await rowOf('deepseek')).toMatchObject({ calls: 3, errors: 1, tokens: 1500 });
    expect(await rowOf('groq')).toMatchObject({ calls: 1, errors: 0, tokens: 0 });
    expect(await rowOf('openrouter')).toBeUndefined();
  });

  it('a new day starts from zero; the day before stays in the table', async () => {
    await usage.recordCall(call('deepseek'));
    await usage.addTokens('deepseek', 500);
    clock += 24 * 3600_000;
    expect(await rowOf('deepseek')).toBeUndefined();
    await usage.addTokens('deepseek', 70);
    expect(await rowOf('deepseek')).toMatchObject({ calls: 0, tokens: 70 });
    expect((await usage.panel()).day).toBe('2026-10-29');
  });

  it('keeps only numbers: the table has no column for text', async () => {
    const { createClient } = await import('@libsql/client');
    const db = createClient({ url: url() });
    const cols = (await db.execute('PRAGMA table_info(usage)')).rows.map((r) => `${r['name']}:${r['type']}`);
    db.close();
    expect(cols).toEqual(['day:TEXT', 'provider:TEXT', 'calls:INTEGER', 'errors:INTEGER', 'tokens:INTEGER']);
  });

  it('ignores a token count that is not a positive whole number, and a provider that is not a plain id', async () => {
    for (const bad of [-5, 0, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) await usage.addTokens('deepseek', bad);
    await usage.recordCall(call('../../etc'));
    await usage.recordCall(call(''));
    expect((await usage.panel()).today).toEqual([]);
  });
});

describe('the daily cap', () => {
  it('is set per provider, stored, shown, audited with the numbers only; and removed with null', async () => {
    await usage.setLimit('deepseek', 50_000);
    expect((await usage.panel()).limits).toEqual({ deepseek: 50_000 });
    expect(audit.mock.calls[0]![0]).toMatchObject({ tool: 'setting:usage_limit_deepseek', args: { tokens: 50_000 }, decision: 'auto' });
    const again = await createUsageService({ url: url(), settings, actionLog: { append: vi.fn() }, now: () => clock });
    expect((await again.panel()).limits).toEqual({ deepseek: 50_000 });
    await again.close();
    await usage.setLimit('deepseek', null);
    expect((await usage.panel()).limits).toEqual({});
  });

  it('only a known cloud provider, a whole number from the floor up; anything else is refused and nothing is written', async () => {
    await expect(usage.setLimit('ollama', 50_000)).rejects.toThrow(/Неизвестный провайдер/);
    await expect(usage.setLimit('nonsense', 50_000)).rejects.toThrow(/Неизвестный провайдер/);
    await expect(usage.setLimit('deepseek', USAGE_MIN_LIMIT - 1)).rejects.toThrow(/не меньше/);
    await expect(usage.setLimit('deepseek', 1.5)).rejects.toThrow();
    await expect(usage.setLimit('deepseek', 1e12)).rejects.toThrow();
    await expect(usage.setLimit('deepseek', '5000' as never)).rejects.toThrow();
    expect((await usage.panel()).limits).toEqual({});
    expect(audit).not.toHaveBeenCalled();
  });

  it('a damaged stored value means "no caps" for that read, not a crash', async () => {
    await settings.setRaw('usage_limits', '{"deepseek":"lots","groq":5,"gemini":100000}');
    const u = await createUsageService({ url: url(), settings, actionLog: { append: vi.fn() }, now: () => clock });
    expect((await u.panel()).limits).toEqual({ gemini: 100_000 });
    await u.close();
  });

  it('a provider is "exhausted" from the moment its tokens today reach the cap; the next day it is free again', async () => {
    await usage.setLimit('deepseek', 10_000);
    await usage.addTokens('deepseek', 9_999);
    expect(await usage.exhausted()).toEqual([]);
    await usage.addTokens('deepseek', 1);
    expect(await usage.exhausted()).toEqual(['deepseek']);
    clock += 24 * 3600_000;
    expect(await usage.exhausted()).toEqual([]);
  });

  it('a provider with no cap is never exhausted, however much it has used', async () => {
    await usage.addTokens('groq', 9_999_999);
    expect(await usage.exhausted()).toEqual([]);
  });
});

describe('in the chat service', () => {
  function build(over: { providerOrder?: () => string[] | undefined; cloudIds?: () => string[] } = {}) {
    const sent: AgentRunRequest[] = [];
    const events: ChatEvent[] = [];
    let script: AgentEvent[] = [];
    const client: AgentClient = {
      run: vi.fn(async (req: AgentRunRequest, onEvent: (e: AgentEvent) => void) => {
        sent.push(req);
        for (const e of script) onEvent(e);
      }),
      abort: vi.fn(),
      decideApproval: vi.fn(),
    };
    let n = 0;
    const service = createChatService({
      store: history,
      agent: client,
      emit: (e) => void events.push(e),
      setState: () => undefined,
      newRunId: () => `r${++n}`,
      log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      usage,
      ...(over.providerOrder ? { providerOrder: over.providerOrder } : {}),
      ...(over.cloudIds ? { cloudIds: over.cloudIds } : {}),
    });
    return { service, sent, events, script: (s: AgentEvent[]) => void (script = s) };
  }
  const finishWith = (events: AgentEvent[]): AgentEvent[] => [...events, { type: 'text', text: 'ответ' }, { type: 'finish' }];

  it('counts every model call, and the tokens of each step go to the provider that answered', async () => {
    const f = build();
    f.script(
      finishWith([
        { type: 'model_call', call: call('groq', { status: 429, fallbackReason: 'rate_limit' }) },
        { type: 'model_call', call: call('deepseek') },
        { type: 'usage', steps: 1, tokens: 400, elapsedMs: 1 },
        { type: 'usage', steps: 2, tokens: 1000, elapsedMs: 2 },
      ]),
    );
    await f.service.send({ text: 'q', private: false });
    await f.service.whenIdle();
    expect(await rowOf('groq')).toMatchObject({ calls: 1, errors: 1, tokens: 0 });
    expect(await rowOf('deepseek')).toMatchObject({ calls: 1, errors: 0, tokens: 1000 });
  });

  it('a run that answered locally counts for the local model too (its tokens are free, but they are real)', async () => {
    const f = build();
    f.script(finishWith([{ type: 'model_call', call: call('ollama') }, { type: 'usage', steps: 1, tokens: 80, elapsedMs: 1 }]));
    await f.service.send({ text: 'q', private: true });
    await f.service.whenIdle();
    expect(await rowOf('ollama')).toMatchObject({ calls: 1, tokens: 80 });
  });

  it('a provider that reached its cap is left out of the order sent with the next request, and the chat says so once', async () => {
    await usage.setLimit('deepseek', 10_000);
    await usage.addTokens('deepseek', 10_000);
    const f = build({ providerOrder: () => ['gemini', 'deepseek', 'groq'] });
    f.script(finishWith([]));
    await f.service.send({ text: 'q', private: false });
    await f.service.whenIdle();
    expect(f.sent[0]!.providerOrder).toEqual(['gemini', 'groq']);
    const notice = f.events.filter((e) => e.type === 'notice').map((e) => (e as Extract<ChatEvent, { type: 'notice' }>).message.text);
    expect(notice).toHaveLength(1);
    expect(notice[0]).toContain('deepseek');
    expect(notice[0]).toMatch(/дневной лимит/i);
    await f.service.send({ text: 'ещё', private: false });
    await f.service.whenIdle();
    expect(f.sent[1]!.providerOrder).toEqual(['gemini', 'groq']);
    expect(f.events.filter((e) => e.type === 'notice')).toHaveLength(1); // once per provider per day
  });

  it('with no saved order the usable cloud providers are listed and the exhausted one is taken out; with every cloud provider exhausted the order is empty (local only)', async () => {
    await usage.setLimit('deepseek', 10_000);
    await usage.setLimit('groq', 10_000);
    await usage.addTokens('deepseek', 10_000);
    const f = build({ providerOrder: () => undefined, cloudIds: () => ['gemini', 'groq', 'deepseek'] });
    f.script(finishWith([]));
    await f.service.send({ text: 'q', private: false });
    await f.service.whenIdle();
    expect(f.sent[0]!.providerOrder).toEqual(['gemini', 'groq']);
    await usage.addTokens('groq', 10_000);
    await usage.setLimit('gemini', 10_000);
    await usage.addTokens('gemini', 10_000);
    await f.service.send({ text: 'q2', private: false });
    await f.service.whenIdle();
    expect(f.sent[1]!.providerOrder).toEqual([]);
  });

  it('nothing is cut when nothing is exhausted: the order goes as it is, or is not sent at all', async () => {
    const f = build({ providerOrder: () => ['groq', 'gemini'] });
    f.script(finishWith([]));
    await f.service.send({ text: 'q', private: false });
    await f.service.whenIdle();
    expect(f.sent[0]!.providerOrder).toEqual(['groq', 'gemini']);
    const g = build({ providerOrder: () => undefined });
    g.script(finishWith([]));
    await g.service.send({ text: 'q', private: false });
    await g.service.whenIdle();
    expect('providerOrder' in g.sent[0]!).toBe(false);
  });

  it('a counter that fails does not stop the chat', async () => {
    const broken = { recordCall: vi.fn(async () => Promise.reject(new Error('disk'))), addTokens: vi.fn(async () => Promise.reject(new Error('disk'))), exhausted: vi.fn(async () => Promise.reject(new Error('disk'))) };
    const events: ChatEvent[] = [];
    const client: AgentClient = {
      run: vi.fn(async (_r: AgentRunRequest, onEvent: (e: AgentEvent) => void) => {
        onEvent({ type: 'model_call', call: call('groq') });
        onEvent({ type: 'usage', steps: 1, tokens: 5, elapsedMs: 1 });
        onEvent({ type: 'text', text: 'ответ' });
        onEvent({ type: 'finish' });
      }),
      abort: vi.fn(),
      decideApproval: vi.fn(),
    };
    const service = createChatService({ store: history, agent: client, emit: (e) => void events.push(e), setState: () => undefined, newRunId: () => 'r', log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }, usage: broken });
    await service.send({ text: 'q', private: false });
    await service.whenIdle();
    expect(events.find((e) => e.type === 'done')).toBeDefined();
  });
});
