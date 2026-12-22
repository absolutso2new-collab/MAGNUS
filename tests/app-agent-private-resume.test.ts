import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { MockLanguageModelV3, simulateReadableStream } from 'ai/test';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAgentHost } from '../src/app/agent/bootstrap.js';
import type { AgentEvent, FromAgent } from '../src/app/shared/agent-protocol.js';
import { approvedHash, makeTmpProject, type TmpProject } from './helpers.js';

// Audit H1: a run that read a personal file outside the sandbox (allowed only because every provider was local)
// must stay local after the owner's approval, even if a cloud provider became available while it waited.
// Real agent host, real router, real Mastra, mock models.

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
const call = (tool: string, id: string, args: unknown) => [
  { type: 'stream-start', warnings: [] },
  { type: 'tool-call', toolCallId: id, toolName: tool, input: JSON.stringify(args) },
  { type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage },
];
const answer = (text: string) => [
  { type: 'stream-start', warnings: [] },
  { type: 'text-start', id: '1' },
  { type: 'text-delta', id: '1', delta: text },
  { type: 'text-end', id: '1' },
  { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage },
];
const scripted = (script: unknown[][]) => {
  let n = 0;
  return new MockLanguageModelV3({ doStream: async () => ({ stream: simulateReadableStream({ chunks: (script[Math.min(n++, script.length - 1)] ?? answer('...')) as never }) }) });
};

let p: TmpProject;
beforeEach(() => void (p = makeTmpProject()));
afterEach(() => {
  try {
    p.cleanup();
  } catch {
    // libsql keeps file handles on Windows
  }
});

const WRITE = { path: 'summary.txt', content: 'summary of the personal file' };

function build(opts: { cloudAtStart: boolean; script?: unknown[][] }) {
  const built: string[] = [];
  const posted: FromAgent[] = [];
  const outsideFile = join(p.elsewhere, 'secret.txt');
  const model = scripted(opts.script ?? [call('read_file', 'c1', { path: outsideFile }), call('write_file', 'c2', WRITE), answer('готово')]);
  const host = createAgentHost({
    init: {
      type: 'init',
      projectRoot: p.root,
      env: {},
      secrets: { GEMINI_API_KEY: 'AIzaFAKE-KEY-FOR-TESTS-123456' },
      permissions: { readFiles: true, writeFiles: true },
      cloud: opts.cloudAtStart,
    },
    storageUrl: ':memory:',
    post: (m) => void posted.push(m),
    factories: {
      gemini: () => (built.push('gemini'), scripted([answer('from gemini')])),
      groq: () => (built.push('groq'), scripted([answer('from groq')])),
      ollama: () => (built.push('ollama'), model),
    },
  });
  const events = () => posted.filter((m): m is Extract<FromAgent, { type: 'event' }> => m.type === 'event').map((m) => m.event);
  const waitFor = async (pred: (e: AgentEvent[]) => boolean, ms = 8000) => {
    const t0 = Date.now();
    while (!pred(events())) {
      if (Date.now() - t0 > ms) throw new Error(`timeout; events: ${JSON.stringify(events().map((e) => e.type))}`);
      await new Promise((r) => setTimeout(r, 10));
    }
  };
  const start = (isPrivate: boolean) =>
    host.handle({ type: 'run', runId: 'run1', messages: [{ role: 'user', content: 'сделай выжимку' }], private: isPrivate, access: { level: 3, folders: [], until: Date.now() + 3_600_000 } });
  return { host, built, outsideFile, events, waitFor, start };
}

describe('H1: a run that read outside the sandbox stays local after the approval', () => {
  it('Cloud is turned on while the approval waits: no cloud model is built on the continuation', async () => {
    const t = build({ cloudAtStart: false }); // every provider is local at the start, so the outside read is allowed
    const run = t.start(false);
    await t.waitFor((e) => e.some((x) => x.type === 'approval_request'));
    expect(t.events()).toContainEqual({ type: 'outside_read' });
    expect(t.built).not.toContain('gemini'); // before the approval only local models exist

    await t.host.handle({ type: 'permissions', readFiles: true, writeFiles: true, cloud: true }); // the owner turns Cloud on meanwhile
    await t.host.handle({ type: 'approval_decision', runId: 'run1', toolCallId: 'c2', approvalId: 'ap-c2', decision: 'allow', argsHash: approvedHash(p.sandbox, WRITE) } as never);
    await run;

    expect(existsSync(join(p.sandbox, 'summary.txt'))).toBe(true); // the run did continue
    expect(t.built).not.toContain('gemini');
    expect(t.built).not.toContain('groq');
  });

  it('a run that started local-only stays local for its whole life: the read outside comes AFTER the approval', async () => {
    const t = build({ cloudAtStart: false, script: [call('write_file', 'c1', WRITE), call('read_file', 'c2', { path: join(p.elsewhere, 'secret.txt') }), answer('готово')] });
    const run = t.start(false);
    await t.waitFor((e) => e.some((x) => x.type === 'approval_request'));
    await t.host.handle({ type: 'permissions', readFiles: true, writeFiles: true, cloud: true });
    await t.host.handle({ type: 'approval_decision', runId: 'run1', toolCallId: 'c1', approvalId: 'ap-c1', decision: 'allow', argsHash: approvedHash(p.sandbox, WRITE) } as never);
    await run;
    expect(t.events()).toContainEqual({ type: 'outside_read' });
    expect(t.built).not.toContain('gemini');
    expect(t.built).not.toContain('groq');
  });
});
