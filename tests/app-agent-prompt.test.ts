import { MockLanguageModelV3, simulateReadableStream } from 'ai/test';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRunner } from '../src/app/agent/runner.js';
import { loadConfig } from '../src/config/providers.js';
import { createAppLogger } from '../src/core/app-log.js';
import { createMagnus } from '../src/mastra/agent.js';
import type { RunAccess } from '../src/security/access-policy.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

const usage = { inputTokens: { total: 3, noCache: 3, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 2, text: 2, reasoning: 0 } };

let p: TmpProject;
beforeEach(() => void (p = makeTmpProject()));
afterEach(() => p.cleanup());

/** The real agent with a model that remembers the system text it was sent. */
function build(opts: { permissions?: { readFiles: boolean; writeFiles: boolean }; access?: () => RunAccess; now?: () => Date } = {}) {
  const seen: string[] = [];
  const model = () =>
    new MockLanguageModelV3({
      doStream: async (o: { prompt: Array<{ role: string; content: unknown }> }) => {
        seen.push(o.prompt.filter((m) => m.role === 'system').map((m) => String(m.content)).join('\n'));
        return {
          stream: simulateReadableStream({
            chunks: [
              { type: 'stream-start', warnings: [] },
              { type: 'text-start', id: '1' },
              { type: 'text-delta', id: '1', delta: 'ok' },
              { type: 'text-end', id: '1' },
              { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage },
            ] as never,
          }),
        };
      },
    });
  const config = loadConfig({ GEMINI_API_KEY: 'k-gemini-123456' }, p.root);
  const { agent } = createMagnus({
    config,
    appLog: createAppLogger({ dir: `${p.root}/logs` }),
    actionLog: { append: () => undefined },
    permissions: opts.permissions ?? { readFiles: true, writeFiles: false },
    factories: { gemini: model, groq: model, ollama: model },
    ...(opts.access ? { access: opts.access } : {}),
    ...(opts.now ? { now: opts.now } : {}),
  });
  const runner = createRunner({ agent: agent as never, redactText: (t) => t });
  const run = (isPrivate: boolean) => runner.run({ runId: 'r1', messages: [{ role: 'user', content: 'hi' }], private: isPrivate }, () => undefined);
  return { seen, run, agent, config };
}

describe('the system prompt the real agent sends', () => {
  it('has the real model and provider, the tools that were really given and the permission state', async () => {
    const { seen, run, config } = build();
    await run(false);
    const text = seen[0]!;
    expect(text).toContain(`${config.providers[0]!.model} (${config.providers[0]!.id}) first`);
    expect(text).toContain('Tools you have right now: read_file, list_dir.');
    expect(text).toContain('writing files OFF');
    expect(text).toContain('Access level 1');
  });

  it('a private run names only the local model', async () => {
    const { seen, run } = build();
    await run(true);
    expect(seen[0]).toContain('(ollama) first');
    expect(seen[0]).not.toContain('(gemini)');
  });

  it('is built again for every run: a changed permission and a changed level show up in the next request', async () => {
    const perms = { readFiles: true, writeFiles: false };
    let access: RunAccess = { level: 1, folders: [], localOnly: true };
    const { seen, run } = build({ permissions: perms, access: () => access });
    await run(true);
    perms.writeFiles = true;
    access = { level: 2, folders: ['D:\Work'], localOnly: true };
    await run(true);
    expect(seen[0]).toContain('writing files OFF');
    expect(seen[1]).toContain('write_file');
    expect(seen[1]).toContain('Access level 2');
    expect(seen[1]).toContain('D:\Work');
  });

  it('a level 3 that already ended is described as level 1', async () => {
    const T = Date.parse('2026-10-28T10:00:00Z');
    const { seen, run } = build({ access: () => ({ level: 3, folders: [], localOnly: true, until: T - 1 }), now: () => new Date(T) });
    await run(true);
    expect(seen[0]).toContain('Access level 1');
    expect(seen[0]).not.toContain('Access level 3');
  });

  it('level 3 with no deadline from main is described as level 1 too', async () => {
    const { seen, run } = build({ access: () => ({ level: 3, folders: [], localOnly: true }) });
    await run(true);
    expect(seen[0]).toContain('Access level 1');
  });
});

