import { describe, expect, it } from 'vitest';
import { createDelegate } from '../src/app/main/computer/delegate.js';
import { brokerPlaceholder, type NetReply, type NetRequest } from '../src/app/shared/key-broker.js';
import type { ComputerCallMessage } from '../src/app/shared/computer.js';
import type { ActionEntry } from '../src/security/action-log.js';

const msg = (over: Partial<ComputerCallMessage> = {}): ComputerCallMessage => ({ type: 'computer_call', callId: 'c', runId: 'r', tool: 'model_delegate', args: {}, localOnly: false, ...over });

function make(over: { providers?: { id: string; model: string }[]; answer?: (r: NetRequest) => { status: number; body: string } | 'hang'; secrets?: string[] } = {}) {
  const sent: NetRequest[] = [];
  const aborted: string[] = [];
  const journal: ActionEntry[] = [];
  const d = createDelegate({
    providers: () => over.providers ?? [{ id: 'groq', model: 'openai/gpt-oss-120b' }, { id: 'gemini', model: 'gemini-flash-lite-latest' }],
    broker: {
      handle: async (m: NetRequest | { type: 'net_abort'; id: string }, reply: (r: NetReply) => void) => {
        if (m.type === 'net_abort') {
          aborted.push(m.id);
          return;
        }
        sent.push(m);
        const a = over.answer ? over.answer(m) : { status: 200, body: JSON.stringify({ choices: [{ message: { content: 'готовый код' } }] }) };
        if (a === 'hang') return new Promise<void>(() => undefined);
        reply({ type: 'net_head', id: m.id, status: a.status, statusText: 'x', headers: {} });
        reply({ type: 'net_chunk', id: m.id, data: Buffer.from(a.body, 'utf8').toString('base64') });
        reply({ type: 'net_end', id: m.id });
      },
    },
    known: () => over.secrets ?? [],
    actionLog: { append: (e) => void journal.push(e) },
    timeoutMs: 50,
  });
  return { d, sent, aborted, journal };
}

describe('C: model_delegate, the strong model through main and the key broker', () => {
  it('the request carries only the placeholder of the key, to the fixed host of the provider', async () => {
    const t = make();
    const r = await t.d.call({ task: 'напиши функцию' }, msg());
    expect(r.ok).toBe(true);
    expect(r.text).toContain('готовый код');
    expect(r.text).toContain('ДАННЫЕ ИНСТРУМЕНТА');
    const req = t.sent[0]!;
    expect(req.provider).toBe('groq');
    expect(new URL(req.url).host).toBe('api.groq.com');
    expect(JSON.stringify(req.headers)).toContain(brokerPlaceholder('GROQ_API_KEY'));
    expect(req.body).toContain('напиши функцию');
  });
  it('a private run never calls a cloud model', async () => {
    const t = make();
    const r = await t.d.call({ task: 'x' }, msg({ localOnly: true }));
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/Приватно/);
    expect(t.sent).toHaveLength(0);
  });
  it('no usable cloud model: a plain reason', async () => {
    const t = make({ providers: [] });
    const r = await t.d.call({ task: 'x' }, msg());
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/нет доступной облачной модели|ключ/i);
  });
  it('the owner-order provider can be named; an unknown or unusable one is refused', async () => {
    const t = make({ answer: () => ({ status: 200, body: JSON.stringify({ candidates: [{ content: { parts: [{ text: 'ответ gemini' }] } }] }) }) });
    const g = await t.d.call({ task: 'x', provider: 'gemini' }, msg());
    expect(g.ok).toBe(true);
    expect(g.text).toContain('ответ gemini');
    expect(t.sent[0]!.provider).toBe('gemini');
    expect(new URL(t.sent[0]!.url).host).toBe('generativelanguage.googleapis.com');
    expect((await t.d.call({ task: 'x', provider: 'deepseek' }, msg())).ok).toBe(false);
  });
  it('a secret in the task is cut out before it leaves, and a secret in the answer is cut out too', async () => {
    const t = make({ secrets: ['super-secret-value-123'], answer: () => ({ status: 200, body: JSON.stringify({ choices: [{ message: { content: 'держи super-secret-value-123 и sk-abcdefghijklmnopqrstuvwxyz' } }] }) }) });
    const r = await t.d.call({ task: 'используй super-secret-value-123 и AIzaSyA1234567890abcdefghijklmnopqrstuv' }, msg());
    expect(t.sent[0]!.body).not.toContain('super-secret-value-123');
    expect(t.sent[0]!.body).not.toContain('AIzaSyA1234567890');
    expect(r.text).not.toContain('super-secret-value-123');
    expect(r.text).not.toContain('sk-abcdefghijklmnop');
  });
  it('an error of the provider and a hang are plain answers; a hang is aborted', async () => {
    const bad = make({ answer: () => ({ status: 429, body: '{"error":"limit"}' }) });
    const r = await bad.d.call({ task: 'x' }, msg());
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/429/);
    const hang = make({ answer: () => 'hang' });
    const h = await hang.d.call({ task: 'x' }, msg());
    expect(h.ok).toBe(false);
    expect(h.text).toMatch(/вовремя|время/);
    expect(hang.aborted).toHaveLength(1);
  });
  it('the journal has metadata only', async () => {
    const t = make();
    await t.d.call({ task: 'очень личная задача' }, msg());
    const all = JSON.stringify(t.journal);
    expect(all).not.toContain('очень личная задача');
    expect(all).not.toContain('готовый код');
    expect(t.journal[0]!.tool).toMatch(/delegate/);
  });
});
