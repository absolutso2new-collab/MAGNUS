import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentClient } from '../src/app/main/agent-client.js';
import { createChatService } from '../src/app/main/chat-service.js';
import { openHistoryStore, type HistoryStore } from '../src/app/main/history-store.js';
import type { AgentEvent, AgentRunRequest } from '../src/app/shared/agent-protocol.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

let p: TmpProject;
let store: HistoryStore;
const url = (name: string) => `file:${join(p.root, name).split(String.fromCharCode(92)).join('/')}`;

beforeEach(async () => {
  p = makeTmpProject();
  store = await openHistoryStore({ url: url('state.db'), secrets: () => [] });
});
afterEach(async () => {
  await store.close();
  try {
    p.cleanup();
  } catch {
    // libsql keeps the file handle until garbage collection on Windows
  }
});

function build() {
  const sent: AgentRunRequest[] = [];
  const client: AgentClient = {
    run: vi.fn(async (req: AgentRunRequest, onEvent: (e: AgentEvent) => void) => {
      sent.push(req);
      onEvent({ type: 'text', text: 'ок' });
      onEvent({ type: 'finish' });
    }),
    abort: vi.fn(),
    decideApproval: vi.fn(),
  };
  let n = 0;
  const service = createChatService({ store, agent: client, emit: () => undefined, setState: () => undefined, newRunId: () => `run-${++n}`, log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } });
  return { service, sent };
}

describe('the retry with the full set of tools', () => {
  it('passes fullMode to the agent only when asked', async () => {
    const { service, sent } = build();
    await service.send({ text: 'открой', private: true });
    await service.whenIdle();
    await service.send({ text: 'открой', private: true, full: true });
    await service.whenIdle();
    expect(sent[0]!.fullMode).toBeUndefined();
    expect(sent[1]!.fullMode).toBe(true);
  });
});
