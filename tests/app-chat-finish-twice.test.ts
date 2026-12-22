import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { AgentClient } from '../src/app/main/agent-client.js';
import { createChatService } from '../src/app/main/chat-service.js';
import { openHistoryStore, type HistoryStore } from '../src/app/main/history-store.js';
import type { AgentEvent, AgentRunRequest } from '../src/app/shared/agent-protocol.js';
import type { ChatEvent } from '../src/app/shared/chat.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

let p: TmpProject;
let store: HistoryStore;

beforeEach(async () => {
  p = makeTmpProject();
  store = await openHistoryStore({ url: `file:${join(p.root, 'state.db').split(String.fromCharCode(92)).join('/')}`, secrets: () => [] });
});
afterEach(async () => {
  await store.close();
  try {
    p.cleanup();
  } catch {
    // libsql keeps the file handle until garbage collection on Windows
  }
});

describe('chat service: the end of a run happens once', () => {
  it('Stop and "aborted" arriving at the same time save one answer and send one "done"', async () => {
    const runs: { onEvent: (e: AgentEvent) => void; end: () => void }[] = [];
    const client: AgentClient & { abort: Mock<(runId: string) => void> } = {
      run: vi.fn((_req: AgentRunRequest, onEvent: (e: AgentEvent) => void) => new Promise<void>((end) => void runs.push({ onEvent, end }))),
      abort: vi.fn<(runId: string) => void>(),
      decideApproval: vi.fn(),
    };
    let releaseClose: () => void = () => undefined;
    const approvals = {
      request: vi.fn(),
      // closing the waiting requests is slow: the "aborted" event comes in meanwhile
      closeForRun: vi.fn(() => new Promise<void>((r) => void (releaseClose = r))),
      argsChanged: vi.fn(async () => undefined),
      onResolved: vi.fn(),
    };
    const events: ChatEvent[] = [];
    const service = createChatService({
      store,
      agent: client,
      emit: (e) => void events.push(e),
      setState: () => undefined,
      newRunId: () => 'run-twice',
      log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      approvals: approvals as never,
    });
    await service.send({ text: 'долго', private: false });
    runs[0]!.onEvent({ type: 'text', text: 'часть' });

    const stopping = service.stop(); // waits for closeForRun
    runs[0]!.onEvent({ type: 'aborted' }); // the agent confirms the abort first: finish() runs
    releaseClose(); // stop() continues and calls finish() the second time
    await stopping;
    runs[0]!.end(); // the agent's run call returns
    await service.whenIdle();

    expect(events.filter((e) => e.type === 'done')).toHaveLength(1);
    const saved = (await service.history({ limit: 10 })) as unknown as { role: string }[];
    expect(saved.filter((m) => m.role === 'assistant')).toHaveLength(1);
  });
});
