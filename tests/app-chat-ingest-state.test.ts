import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentClient } from '../src/app/main/agent-client.js';
import { createChatService } from '../src/app/main/chat-service.js';
import { openHistoryStore, type HistoryStore } from '../src/app/main/history-store.js';
import type { AgentEvent, AgentRunRequest } from '../src/app/shared/agent-protocol.js';
import type { AppState } from '../src/app/shared/chat.js';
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

const file = { name: 'a.txt', mime: 'text/plain', data: new Uint8Array([1]) };

function build(ingest: () => Promise<{ display: string; note: string }>) {
  const states: AppState[] = [];
  const client: AgentClient = {
    run: vi.fn(async (_req: AgentRunRequest, onEvent: (e: AgentEvent) => void) => {
      onEvent({ type: 'text', text: 'ок' });
      onEvent({ type: 'finish' });
    }),
    abort: vi.fn(),
    decideApproval: vi.fn(),
  };
  let n = 0;
  const service = createChatService({ store, agent: client, emit: () => undefined, setState: (s) => void states.push(s), newRunId: () => `run-${++n}`, log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }, attachments: { ingest } });
  return { service, states };
}

describe('reading the attachments takes time', () => {
  it('the window is told "thinking" at once, so a second Enter cannot slip in', async () => {
    let release: (v: { display: string; note: string }) => void = () => undefined;
    const slow = new Promise<{ display: string; note: string }>((res) => (release = res));
    const { service, states } = build(() => slow);
    const first = service.send({ text: 'тут кто', private: true, attachments: [file] });
    await Promise.resolve();
    await Promise.resolve();
    expect(states.at(-1)?.phase).toBe('thinking');
    await expect(service.send({ text: 'ещё', private: true })).rejects.toThrow(/ещё работает/);
    release({ display: '\n\n[Вложение]', note: '\n\n[Вложение]' });
    await first;
    await service.whenIdle();
    expect(states.at(-1)?.phase).toBe('idle');
  });

  it('a refused file puts the window back to idle', async () => {
    const { service, states } = build(async () => {
      throw new Error('boom');
    });
    await expect(service.send({ text: 'x', private: true, attachments: [file] })).rejects.toThrow();
    expect(states.at(-1)?.phase).toBe('idle');
  });
});
