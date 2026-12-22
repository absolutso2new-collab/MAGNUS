import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentClient } from '../src/app/main/agent-client.js';
import { createChatService, VOICE_BRIEF } from '../src/app/main/chat-service.js';
import { openHistoryStore, type HistoryStore } from '../src/app/main/history-store.js';
import type { AgentEvent, AgentRunRequest } from '../src/app/shared/agent-protocol.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

let p: TmpProject;
let store: HistoryStore;
beforeEach(async () => {
  p = makeTmpProject();
  store = await openHistoryStore({ url: `file:${join(p.root, 'state.db').replace(/\\/g, '/')}`, secrets: () => [] });
});
afterEach(async () => {
  await store.close();
  try {
    p.cleanup();
  } catch {
    // the file handle may stay open on Windows
  }
});

async function run(opts: { brief: boolean; source?: 'voice' | 'keyboard' }) {
  const requests: AgentRunRequest[] = [];
  const agent: AgentClient = {
    run: vi.fn((req: AgentRunRequest, onEvent: (e: AgentEvent) => void) => {
      requests.push(req);
      onEvent({ type: 'text', text: 'ok' });
      onEvent({ type: 'finish' });
      return Promise.resolve();
    }),
    abort: vi.fn(),
    decideApproval: vi.fn(),
  } as never;
  const service = createChatService({ store, agent, emit: () => undefined, setState: () => undefined, newRunId: () => 'r1', log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }, voiceBrief: () => opts.brief });
  await service.send({ text: 'который час', private: false, ...(opts.source ? { source: opts.source } : {}) });
  await service.whenIdle();
  return { requests, history: await store.list({ limit: 10 }) };
}

describe('short voice answers', () => {
  it('a voice request gets the short-answer instruction for the model, the stored message stays as it was said', async () => {
    const { requests, history } = await run({ brief: true, source: 'voice' });
    expect(requests[0]!.messages.at(-1)!.content).toContain('который час');
    expect(requests[0]!.messages.at(-1)!.content).toContain(VOICE_BRIEF);
    expect(VOICE_BRIEF).toMatch(/одной-двумя короткими фразами/);
    expect(history.find((m) => m.role === 'user')!.text).toBe('который час');
  });
  it('a typed request is not changed, and neither is a voice one when the setting is off', async () => {
    expect((await run({ brief: true, source: 'keyboard' })).requests[0]!.messages.at(-1)!.content).toBe('который час');
    expect((await run({ brief: true })).requests[0]!.messages.at(-1)!.content).toBe('который час');
    expect((await run({ brief: false, source: 'voice' })).requests[0]!.messages.at(-1)!.content).toBe('который час');
  });
});
