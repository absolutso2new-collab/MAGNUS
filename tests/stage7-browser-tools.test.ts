import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MockLanguageModelV3, simulateReadableStream } from 'ai/test';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAgentHost } from '../src/app/agent/bootstrap.js';
import type { AgentEvent, FromAgent, ToAgent } from '../src/app/shared/agent-protocol.js';
import { makeTmpProject, type TmpProject } from './helpers.js';
import { buildSystemPrompt } from '../src/mastra/system-prompt.js';
import { LEVEL_ONE } from '../src/security/access-policy.js';
import { toModelOutput } from '../src/mastra/browser-tools.js';

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
const call = (id: string, name: string, args: unknown) => [
  { type: 'stream-start', warnings: [] },
  { type: 'tool-call', toolCallId: id, toolName: name, input: JSON.stringify(args) },
  { type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage },
];
const answer = (text: string) => [
  { type: 'stream-start', warnings: [] },
  { type: 'text-start', id: '1' },
  { type: 'text-delta', id: '1', delta: text },
  { type: 'text-end', id: '1' },
  { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage },
];

let p: TmpProject;
beforeEach(() => void (p = makeTmpProject()));
afterEach(() => {
  try {
    p.cleanup();
  } catch {
    // libsql keeps file handles on Windows
  }
});

type Init = Extract<ToAgent, { type: 'init' }>;

function build(script: unknown[][], init: Partial<Init> = {}) {
  const offered: string[][] = [];
  const prompts: string[] = [];
  const posted: FromAgent[] = [];
  let n = 0;
  const model = new MockLanguageModelV3({
    doStream: async (options: any) => {
      offered.push((options?.tools ?? []).map((t: { name: string }) => t.name).sort());
      prompts.push(JSON.stringify(options?.prompt ?? ''));
      return { stream: simulateReadableStream({ chunks: (script[Math.min(n++, script.length - 1)] ?? answer('...')) as never }) };
    },
  });
  const host = createAgentHost({
    init: { type: 'init', projectRoot: p.root, env: {}, secrets: { GEMINI_API_KEY: 'AIzaFAKE-KEY-FOR-TESTS-123456' }, permissions: { readFiles: true, writeFiles: true }, ...init },
    storageUrl: ':memory:',
    post: (m) => void posted.push(m),
    factories: { gemini: () => model, groq: () => model, ollama: () => model },
  });
  const events = () => posted.filter((m): m is Extract<FromAgent, { type: 'event' }> => m.type === 'event').map((m) => m.event);
  const browserCalls = () => posted.filter((m): m is Extract<FromAgent, { type: 'browser_call' }> => m.type === 'browser_call');
  const waitFor = async (pred: () => boolean, ms = 8000) => {
    const t0 = Date.now();
    while (!pred()) {
      if (Date.now() - t0 > ms) throw new Error(`timeout; events: ${JSON.stringify(events().map((e: AgentEvent) => e.type))}`);
      await new Promise((r) => setTimeout(r, 10));
    }
  };
  /** Plays the part of main: answers every browser call with `reply`. */
  const answerCalls = (reply: (c: Extract<FromAgent, { type: 'browser_call' }>) => { ok: boolean; text: string; image?: string }) => {
    let done = 0;
    const timer = setInterval(() => {
      const all = browserCalls();
      while (done < all.length) {
        const c = all[done++]!;
        const r = reply(c);
        void host.handle({ type: 'browser_result', callId: c.callId, ok: r.ok, text: r.text, ...(r.image ? { image: r.image } : {}) });
      }
    }, 5);
    return () => clearInterval(timer);
  };
  const start = (isPrivate = false, runId = 'run1') => host.handle({ type: 'run', runId, messages: [{ role: 'user', content: 'найди' }], private: isPrivate });
  return { host, offered, prompts, events, browserCalls, waitFor, start, answerCalls };
}

const READ_TOOLS = ['browser_open', 'browser_search', 'browser_read', 'browser_links', 'browser_screenshot', 'browser_scroll', 'browser_back'];
const INPUT_TOOLS = ['browser_click', 'browser_type'];

describe('which browser tools the agent is given', () => {
  it('all of them when Read and Write are on, with the queue of suggested notes', async () => {
    const t = build([answer('ok')]);
    await t.start();
    await t.waitFor(() => t.events().some((e) => e.type === 'finish'));
    for (const name of [...READ_TOOLS, ...INPUT_TOOLS, 'memory_propose']) expect(t.offered[0], name).toContain(name);
  });
  it('Read off: none of the reading web tools (the same two layers as the files); the queue stays', async () => {
    const t = build([answer('ok')], { permissions: { readFiles: false, writeFiles: true } });
    await t.start();
    await t.waitFor(() => t.events().some((e) => e.type === 'finish'));
    for (const name of READ_TOOLS) expect(t.offered[0], name).not.toContain(name);
    expect(t.offered[0]).toContain('memory_propose');
  });
  it('Write off: no clicking and typing', async () => {
    const t = build([answer('ok')], { permissions: { readFiles: true, writeFiles: false } });
    await t.start();
    await t.waitFor(() => t.events().some((e) => e.type === 'finish'));
    for (const name of INPUT_TOOLS) expect(t.offered[0], name).not.toContain(name);
    expect(t.offered[0]).toContain('browser_open');
  });
  it('the system prompt names the real tools, the research steps, the frame for web text and what comes later', async () => {
    const t = build([answer('ok')]);
    await t.start();
    await t.waitFor(() => t.events().some((e) => e.type === 'finish'));
    const prompt = t.prompts[0]!;
    for (const needle of ['Web research', 'browser_search', 'sources', 'ДАННЫЕ ИНСТРУМЕНТА', 'Управление компьютером', 'memory_propose', 'at most 6 pages']) expect(prompt, needle).toContain(needle);
    expect(prompt).not.toMatch(/no web/i);
  });
});

describe('a browser tool call travels to main and back', () => {
  it('browser_open is forwarded with the run facts; the answer of main is what the model reads next', async () => {
    const t = build([call('c1', 'browser_open', { url: 'https://example.com/' }), answer('готово')]);
    const stop = t.answerCalls(() => ({ ok: true, text: 'ОТВЕТ-БРАУЗЕРА-12345' }));
    await t.start();
    await t.waitFor(() => t.events().some((e) => e.type === 'finish'));
    stop();
    const c = t.browserCalls()[0]!;
    expect(c).toMatchObject({ type: 'browser_call', runId: 'run1', tool: 'browser_open', args: { url: 'https://example.com/' }, holdsPrivate: false });
    expect(t.prompts.at(-1)).toContain('ОТВЕТ-БРАУЗЕРА-12345');
  });
  it('a private run says so (localOnly)', async () => {
    const t = build([call('c1', 'browser_open', { url: 'https://example.com/' }), answer('ok')]);
    const stop = t.answerCalls(() => ({ ok: true, text: 'x' }));
    await t.start(true);
    await t.waitFor(() => t.events().some((e) => e.type === 'finish'));
    stop();
    expect(t.browserCalls()[0]!.localOnly).toBe(true);
  });
  it('after the run read a file, its next web call says "holdsPrivate" (main then refuses the network tools)', async () => {
    writeFileSync(join(p.sandbox, 'note.txt'), 'личное');
    const t = build([call('c1', 'read_file', { path: 'note.txt' }), call('c2', 'browser_open', { url: 'https://example.com/' }), answer('ok')]);
    const stop = t.answerCalls(() => ({ ok: false, text: 'закрыто' }));
    await t.start();
    await t.waitFor(() => t.events().some((e) => e.type === 'finish'));
    stop();
    expect(t.browserCalls()[0]!.holdsPrivate).toBe(true);
  });
  it('and a web call made BEFORE any file was read says false', async () => {
    writeFileSync(join(p.sandbox, 'note.txt'), 'личное');
    const t = build([call('c1', 'browser_open', { url: 'https://example.com/' }), call('c2', 'read_file', { path: 'note.txt' }), answer('ok')]);
    const stop = t.answerCalls(() => ({ ok: true, text: 'x' }));
    await t.start();
    await t.waitFor(() => t.events().some((e) => e.type === 'finish'));
    stop();
    expect(t.browserCalls()[0]!.holdsPrivate).toBe(false);
  });
  it('memory_propose is forwarded as a call too', async () => {
    const t = build([call('c1', 'memory_propose', { title: 'Принтер', text: 'Драйвер ставится из раздела поддержки.', source: 'https://example.com/help' }), answer('ok')]);
    const stop = t.answerCalls(() => ({ ok: true, text: 'в очереди' }));
    await t.start();
    await t.waitFor(() => t.events().some((e) => e.type === 'finish'));
    stop();
    expect(t.browserCalls()[0]).toMatchObject({ tool: 'memory_propose', args: { title: 'Принтер', source: 'https://example.com/help' } });
  });
  it('a call with arguments of the wrong shape never leaves the agent process', async () => {
    const t = build([call('c1', 'browser_open', { url: 5 }), answer('ok')]);
    const stop = t.answerCalls(() => ({ ok: true, text: 'x' }));
    await t.start();
    await t.waitFor(() => t.events().some((e) => e.type === 'finish'));
    stop();
    expect(t.browserCalls()).toHaveLength(0);
  });
});

describe('clicking and typing are not run without the owner', () => {
  it('browser_click waits for the approval: the request is raised and nothing is sent to main', async () => {
    const t = build([call('c1', 'browser_click', { n: 3 }), answer('ok')]);
    const stop = t.answerCalls(() => ({ ok: true, text: 'x' }));
    void t.start();
    await t.waitFor(() => t.events().some((e) => e.type === 'approval_request'));
    await new Promise((r) => setTimeout(r, 100));
    stop();
    await t.host.handle({ type: 'abort', runId: 'run1' });
    const req = t.events().find((e) => e.type === 'approval_request');
    expect(req).toMatchObject({ tool: 'browser_click', args: { n: 3 } });
    expect(t.browserCalls()).toHaveLength(0);
  });
  it('browser_type too', async () => {
    const t = build([call('c1', 'browser_type', { n: 2, text: 'кот' }), answer('ok')]);
    void t.start();
    await t.waitFor(() => t.events().some((e) => e.type === 'approval_request'));
    expect(t.browserCalls()).toHaveLength(0);
    await t.host.handle({ type: 'abort', runId: 'run1' });
  });
});

describe('the answer of a browser tool for the model', () => {
  it('is text; a picture only when main sent one', () => {
    expect(toModelOutput({ ok: true, text: 'привет' })).toEqual({ type: 'text', value: 'привет' });
    expect(toModelOutput({ ok: true, text: 'снимок', image: 'AAAA' })).toEqual({ type: 'content', value: [{ type: 'text', text: 'снимок' }, { type: 'image-data', data: 'AAAA', mediaType: 'image/png' }] });
    expect(toModelOutput(null)).toEqual({ type: 'text', value: '' });
  });
});

describe('the prompt without the browser (old runs, mastra dev)', () => {
  it('says the web tools are missing and why, and still sends the other requests to the later stage', () => {
    const text = buildSystemPrompt({ models: [], permissions: { readFiles: false, writeFiles: false }, access: LEVEL_ONE, sandboxDir: 'S', docsDir: 'D', nowMs: 0 });
    expect(text).toContain('You have no web tools right now');
    expect(text).toContain('Управление компьютером');
    expect(readFileSync('src/mastra/system-prompt.ts', 'utf8')).not.toContain('NO_BROWSER_ANSWER');
  });
});
