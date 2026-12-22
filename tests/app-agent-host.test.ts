import { MockLanguageModelV3, simulateReadableStream } from 'ai/test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAgentHost } from '../src/app/agent/bootstrap.js';
import { withModelCallHook } from '../src/app/agent/model-call-hook.js';
import type { FromAgent, ToAgent } from '../src/app/shared/agent-protocol.js';
import { createAppLogger } from '../src/core/app-log.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
const okModel = (text: string) =>
  new MockLanguageModelV3({
    doStream: async () => ({
      stream: simulateReadableStream({
        chunks: [
          { type: 'stream-start', warnings: [] },
          { type: 'text-start', id: '1' },
          { type: 'text-delta', id: '1', delta: text },
          { type: 'text-end', id: '1' },
          { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage },
        ] as never,
      }),
    }),
  });
const failingModel = (message: string) =>
  new MockLanguageModelV3({
    doStream: async () => {
      throw new Error(message);
    },
  });

let p: TmpProject;
beforeEach(() => void (p = makeTmpProject()));
afterEach(() => p.cleanup());

type Init = Extract<ToAgent, { type: 'init' }>;
const initMsg = (over: Partial<Init> = {}): Init => ({
  type: 'init',
  projectRoot: p.root,
  env: {},
  secrets: { GEMINI_API_KEY: 'AIzaSECRETKEY-123456', GROQ_API_KEY: 'gsk_SECRET-123456', MAGNUS_GEMINI_PROXY: 'http://proxyuser:S3cretPw@10.0.0.5:8080' },
  permissions: { readFiles: true, writeFiles: false },
  ...over,
});

describe('withModelCallHook', () => {
  it('forwards model calls with the task id of the logger that made them', () => {
    const hook = vi.fn();
    const log = withModelCallHook(createAppLogger({ dir: `${p.root}/logs` }), hook);
    log.child({ taskId: 'task-7' }).modelCall({ provider: 'gemini', model: 'm', ms: 5, status: 200 });
    expect(hook).toHaveBeenCalledWith('task-7', { provider: 'gemini', model: 'm', ms: 5, status: 200 });
  });
  it('other log calls still work and a throwing hook cannot break logging', () => {
    const log = withModelCallHook(createAppLogger({ dir: `${p.root}/logs` }), () => {
      throw new Error('hook failed');
    });
    expect(() => log.child({ taskId: 't' }).modelCall({ provider: 'g', model: 'm', ms: 1 })).not.toThrow();
    expect(() => log.info('hello')).not.toThrow();
  });
});

describe('agent host (the agent process, without Electron)', () => {
  it('does not put the keys into the process environment', () => {
    const before = { ...process.env };
    createAgentHost({ init: initMsg(), storageUrl: ':memory:', post: () => undefined, factories: { gemini: () => okModel('g'), groq: () => okModel('q'), ollama: () => okModel('o') } });
    expect(process.env.GEMINI_API_KEY).toBe(before.GEMINI_API_KEY);
    expect(process.env.GROQ_API_KEY).toBe(before.GROQ_API_KEY);
    expect(process.env.MAGNUS_GEMINI_PROXY).toBe(before.MAGNUS_GEMINI_PROXY);
  });

  it('runs a private request on the local model only and posts the events to main', async () => {
    const built: string[] = [];
    const posted: FromAgent[] = [];
    const host = createAgentHost({
      init: initMsg(),
      storageUrl: ':memory:',
      post: (m) => void posted.push(m),
      factories: {
        gemini: () => (built.push('gemini'), okModel('cloud')),
        groq: () => (built.push('groq'), okModel('cloud')),
        ollama: () => (built.push('ollama'), okModel('локальный ответ')),
      },
    });
    await host.handle({ type: 'run', runId: 'r1', messages: [{ role: 'user', content: 'тайна' }], private: true });
    expect(built).not.toContain('gemini');
    expect(built).not.toContain('groq');
    const text = posted.filter((m) => m.type === 'event' && m.event.type === 'text').map((m) => (m as { event: { text: string } }).event.text);
    expect(text.join('')).toBe('локальный ответ');
    expect(posted.filter((m) => m.type === 'event').at(-1)).toMatchObject({ type: 'event', runId: 'r1', event: { type: 'finish' } });
  });

  it('error text sent to main has the keys and the proxy address removed', async () => {
    const posted: FromAgent[] = [];
    const host = createAgentHost({
      init: initMsg(),
      storageUrl: ':memory:',
      post: (m) => void posted.push(m),
      factories: {
        gemini: () => failingModel('x'),
        groq: () => failingModel('x'),
        ollama: () => failingModel('cannot reach http://proxyuser:S3cretPw@10.0.0.5:8080 with key AIzaSECRETKEY-123456'),
      },
    });
    await host.handle({ type: 'run', runId: 'r1', messages: [{ role: 'user', content: 'x' }], private: true });
    const dump = JSON.stringify(posted);
    expect(dump).toContain('"type":"error"');
    expect(dump).not.toMatch(/S3cretPw|AIzaSECRETKEY|10\.0\.0\.5|gsk_SECRET/);
  });

  it('the permission ceiling of the environment wins: MAGNUS_ALLOW_READ=off keeps read_file away even if main asks for it', () => {
    const host = createAgentHost({
      init: initMsg({ env: { MAGNUS_ALLOW_READ: 'off' }, permissions: { readFiles: true, writeFiles: true } }),
      storageUrl: ':memory:',
      post: () => undefined,
      factories: { gemini: () => okModel('g'), groq: () => okModel('q'), ollama: () => okModel('o') },
    });
    expect(host.permissions).toEqual({ readFiles: false, writeFiles: true });
  });

  it('removes temp files of an interrupted write from the sandbox at start', async () => {
    const { writeFileSync, existsSync } = await import('node:fs');
    const { join } = await import('node:path');
    const leftover = join(p.sandbox, '.a.txt.magnus-tmp-deadbeef');
    writeFileSync(leftover, 'half');
    createAgentHost({ init: initMsg(), storageUrl: ':memory:', post: () => undefined, factories: { gemini: () => okModel('g'), groq: () => okModel('q'), ollama: () => okModel('o') } });
    expect(existsSync(leftover)).toBe(false);
  });
});
