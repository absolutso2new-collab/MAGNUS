import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApprovalService } from '../src/app/main/approval-service.js';
import type { ApprovalDecisionMessage } from '../src/app/shared/agent-protocol.js';
import { openApprovalStore, type ApprovalStore } from '../src/app/main/approval-store.js';
import type { ApprovalPreview } from '../src/app/shared/approval.js';
import { bindRealPath, hashToolArgs } from '../src/security/approval-hash.js';

const FIVE_MIN = 5 * 60_000;
const ARGS = { path: 'a.txt', content: 'SECRET-CONTENT-OF-THE-FILE' };

let store: ApprovalStore;
let t: number;
let ids: number;
let order: string[];

function setup() {
  const journal: any[] = [];
  const decisions: ApprovalDecisionMessage[] = [];
  const notices: { runId: string; text: string; private: boolean }[] = [];
  const ui = { update: vi.fn(), show: vi.fn(), notifyUser: vi.fn() };
  const preview = vi.fn(
    (tool: string, args: any): ApprovalPreview => ({ title: 'Записать файл', tool, path: `C:\\sandbox\\${String(args?.path)}`, mode: 'create', bytes: 26, contentPreview: String(args?.content), truncated: false, allowable: args?.path !== 'bad' }),
  );
  const svc = createApprovalService({
    store,
    actionLog: { append: (e) => void (order.push(`journal:${e.decision}`), journal.push(e)) },
    agent: { decideApproval: (m) => void (order.push(`agent:${m.decision}`), decisions.push(m)) },
    buildPreview: preview,
    ui,
    notice: (runId, text, isPrivate) => void (order.push('notice'), notices.push({ runId, text, private: isPrivate })),
    now: () => t,
    newId: () => `id${++ids}`,
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  });
  const req = (over: Record<string, unknown> = {}) => svc.request({ runId: 'run1', private: false, toolCallId: 'call1', tool: 'write_file', args: ARGS, ...over });
  return { svc, journal, decisions, notices, ui, preview, req };
}

beforeEach(async () => {
  store = await openApprovalStore({ url: ':memory:' });
  t = 1_000_000;
  ids = 0;
  order = [];
});
afterEach(async () => store.close());

describe('a request is built from the real arguments', () => {
  it('shows the window, tells the user, and the view comes from our preview (not from model words)', async () => {
    const { req, ui, preview, svc } = setup();
    const view = await req();
    expect(preview).toHaveBeenCalledWith('write_file', ARGS);
    expect(view).toMatchObject({ id: 'id1', runId: 'run1', tool: 'write_file', createdAt: t, expiresAt: t + FIVE_MIN, armedAt: t + 1500, private: false });
    expect(view.preview.path).toBe('C:\\sandbox\\a.txt');
    expect(view.hashShort).toBe(hashToolArgs('write_file', bindRealPath('write_file', ARGS, 'C:\\sandbox\\a.txt')).slice(0, 12));
    expect(ui.show).toHaveBeenCalled();
    expect(svc.snapshot().views.map((v) => v.id)).toEqual(['id1']);
    expect(svc.snapshot().now).toBe(t);
  });

  it('the notification never contains the file content', async () => {
    const { req, ui } = setup();
    await req();
    expect(JSON.stringify(ui.notifyUser.mock.calls)).not.toContain('SECRET-CONTENT');
    expect(ui.notifyUser).toHaveBeenCalled();
  });

  it('two identical calls are two separate requests: each needs its own decision', async () => {
    const { req, svc, decisions } = setup();
    await req({ toolCallId: 'callA' });
    await req({ toolCallId: 'callB' });
    expect(svc.snapshot().views).toHaveLength(2);
    t += 2000;
    await svc.decide('id1', 'allow');
    expect(svc.snapshot().views.map((v) => v.id)).toEqual(['id2']); // the second one is still waiting
    expect(decisions.map((d) => d.toolCallId)).toEqual(['callA']);
  });

  it('requests are listed oldest first', async () => {
    const { req, svc } = setup();
    await req({ toolCallId: 'c1' });
    t += 10;
    await req({ toolCallId: 'c2' });
    expect(svc.snapshot().views.map((v) => v.id)).toEqual(['id1', 'id2']);
  });
});

describe('Allow', () => {
  it('records "approved" in the journal, tells the agent with the exact hash, removes the request', async () => {
    const { req, svc, journal, decisions } = setup();
    await req();
    t += 1500;
    expect(await svc.decide('id1', 'allow')).toEqual({ ok: true });
    expect(journal.map((e) => e.decision)).toEqual(['approved']);
    expect(journal[0]).toMatchObject({ tool: 'write_file', taskId: 'run1', args: { approvalId: 'id1', path: 'C:\\sandbox\\a.txt' } });
    expect(decisions).toEqual([{ runId: 'run1', toolCallId: 'call1', approvalId: 'id1', decision: 'allow', argsHash: hashToolArgs('write_file', bindRealPath('write_file', ARGS, 'C:\\sandbox\\a.txt')) }]);
    expect(svc.snapshot().views).toEqual([]);
  });

  it('is refused before the arming time (accidental click), and still possible right after', async () => {
    const { req, svc, journal, decisions } = setup();
    await req();
    t += 1499;
    expect(await svc.decide('id1', 'allow')).toEqual({ ok: false, reason: 'too_early' });
    expect(decisions).toEqual([]);
    expect(journal).toEqual([]);
    expect(svc.snapshot().views).toHaveLength(1); // nothing was closed by the early click
    t += 1;
    expect((await svc.decide('id1', 'allow')).ok).toBe(true);
  });

  it('cannot allow what the path guard refused (the owner can only decline)', async () => {
    const { req, svc, decisions } = setup();
    await req({ args: { path: 'bad', content: 'x' } });
    t += 5000;
    expect(await svc.decide('id1', 'allow')).toEqual({ ok: false, reason: 'not_allowable' });
    expect(decisions).toEqual([]);
    expect((await svc.decide('id1', 'decline')).ok).toBe(true);
  });

  it('the journal entry has the path and the hash but never the file content', async () => {
    const { req, svc, journal } = setup();
    await req();
    t += 1500;
    await svc.decide('id1', 'allow');
    expect(JSON.stringify(journal)).not.toContain('SECRET-CONTENT');
  });
});

describe('manual Decline is written to the journal (finding no. 2 of stage 1)', () => {
  it('journal "declined", the agent gets a decline (the model is told, with no arguments in the reason), the user sees a message', async () => {
    const { req, svc, journal, decisions, notices } = setup();
    await req();
    expect(await svc.decide('id1', 'decline')).toEqual({ ok: true });
    expect(journal.map((e) => e.decision)).toEqual(['declined']);
    expect(decisions).toHaveLength(1);
    expect(decisions[0]).toMatchObject({ decision: 'decline', toolCallId: 'call1' });
    expect(JSON.stringify(decisions)).not.toContain('SECRET-CONTENT');
    expect(notices).toHaveLength(1);
    expect(notices[0]!.text).toMatch(/отклонили/i);
    expect(notices[0]!.text).toContain('a.txt');
    expect(notices[0]!.text).toMatch(/не выполнено/i);
  });

  it('Decline works at any moment, also before the arming time', async () => {
    const { req, svc } = setup();
    await req();
    expect((await svc.decide('id1', 'decline')).ok).toBe(true);
  });
});

describe('timeout (fake clock, no real waiting)', () => {
  it('nothing happens before 5 minutes; at exactly 5 minutes the request is declined with "timeout"', async () => {
    const { req, svc, journal, decisions, notices } = setup();
    await req();
    t += FIVE_MIN - 1;
    expect(await svc.expireDue()).toBe(0);
    expect(journal).toEqual([]);
    t += 1;
    expect(await svc.expireDue()).toBe(1);
    expect(journal.map((e) => e.decision)).toEqual(['timeout']);
    expect(decisions).toEqual([expect.objectContaining({ decision: 'decline', toolCallId: 'call1' })]);
    expect(notices[0]!.text).toMatch(/5 минут/);
    expect(notices[0]!.text).toMatch(/не выполнено/i);
    expect(svc.snapshot().views).toEqual([]);
  });

  it('a timed-out request cannot be allowed afterwards', async () => {
    const { req, svc, decisions } = setup();
    await req();
    t += FIVE_MIN;
    await svc.expireDue();
    t += 1000;
    expect(await svc.decide('id1', 'allow')).toEqual({ ok: false, reason: 'closed' });
    expect(decisions.filter((d) => d.decision === 'allow')).toEqual([]);
  });

  it('the timer started by start() calls expireDue by itself (the window may be hidden in the tray)', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const { req, svc, journal } = setup();
      await req();
      svc.start();
      t += FIVE_MIN;
      await vi.advanceTimersByTimeAsync(1000);
      expect(journal.map((e) => e.decision)).toEqual(['timeout']);
      svc.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('only the overdue requests time out', async () => {
    const { req, svc, journal } = setup();
    await req({ toolCallId: 'old' });
    t += 200_000;
    await req({ toolCallId: 'new' });
    t += 100_000; // old: 300 s, new: 100 s
    expect(await svc.expireDue()).toBe(1);
    expect(journal).toHaveLength(1);
    expect(svc.snapshot().views.map((v) => v.id)).toEqual(['id2']);
  });
});

describe('a decision is final: the second one is ignored and logged', () => {
  const cases: [string, 'allow' | 'decline', 'allow' | 'decline'][] = [
    ['allow then decline', 'allow', 'decline'],
    ['decline then allow', 'decline', 'allow'],
    ['allow then allow', 'allow', 'allow'],
    ['decline then decline', 'decline', 'decline'],
  ];
  for (const [name, first, second] of cases) {
    it(name, async () => {
      const { req, svc, journal, decisions } = setup();
      await req();
      t += 2000;
      expect((await svc.decide('id1', first)).ok).toBe(true);
      expect(await svc.decide('id1', second)).toEqual({ ok: false, reason: 'closed' });
      expect(decisions).toHaveLength(1); // the agent is told once
      expect(journal.map((e) => e.decision)).toEqual([first === 'allow' ? 'approved' : 'declined', 'ignored']);
      expect(journal[1]).toMatchObject({ args: { approvalId: 'id1' }, result: expect.stringMatching(/already/i) });
    });
  }

  it('two decisions at the very same moment: exactly one wins', async () => {
    const { req, svc, decisions } = setup();
    await req();
    t += 2000;
    const results = await Promise.all([svc.decide('id1', 'allow'), svc.decide('id1', 'decline'), svc.decide('id1', 'allow')]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(decisions).toHaveLength(1);
  });

  it('an unknown id is refused and logged', async () => {
    const { svc, journal } = setup();
    expect(await svc.decide('nope', 'allow')).toEqual({ ok: false, reason: 'unknown' });
    expect(journal.map((e) => e.decision)).toEqual(['ignored']);
  });
});

describe('kill switch', () => {
  it('first the run is cancelled, then the requests are declined as "killed"; the agent is not asked anything', async () => {
    const { req, svc, journal, decisions, notices } = setup();
    await req({ toolCallId: 'c1' });
    await req({ toolCallId: 'c2' });
    order.length = 0;
    const abortRun = vi.fn(() => void order.push('abort-run'));
    expect(await svc.killAll(abortRun)).toBe(2);
    expect(order[0]).toBe('abort-run'); // cancellation first, before any decision is recorded
    expect(journal.map((e) => e.decision)).toEqual(['killed', 'killed']);
    expect(decisions).toEqual([]);
    expect(svc.snapshot().views).toEqual([]);
    expect(notices).toHaveLength(2);
    expect(notices[0]!.text).toMatch(/аварийн|остановлен/i);
    expect(notices[0]!.text).toMatch(/не выполнено/i);
  });

  it('works while the run cancellation is slow (it is awaited)', async () => {
    const { req, svc, journal } = setup();
    await req();
    order.length = 0;
    await svc.killAll(async () => {
      await new Promise((r) => setTimeout(r, 20));
      order.push('abort-done');
    });
    expect(order.indexOf('abort-done')).toBeLessThan(order.indexOf('journal:killed'));
    expect(journal).toHaveLength(1);
  });

  it('a second kill, and a kill with nothing pending, are harmless', async () => {
    const { req, svc, journal } = setup();
    await req();
    await svc.killAll(() => undefined);
    expect(await svc.killAll(() => undefined)).toBe(0);
    expect(journal).toHaveLength(1);
  });

  it('a request cannot be allowed after the kill', async () => {
    const { req, svc, decisions } = setup();
    await req();
    await svc.killAll(() => undefined);
    t += 2000;
    expect(await svc.decide('id1', 'allow')).toEqual({ ok: false, reason: 'closed' });
    expect(decisions).toEqual([]);
  });

  it('if cancelling the run fails, the requests are still closed (fail closed)', async () => {
    const { req, svc, journal } = setup();
    await req();
    await svc.killAll(() => {
      throw new Error('cannot abort');
    });
    expect(journal.map((e) => e.decision)).toEqual(['killed']);
  });
});

describe('restart: abandoned_on_restart', () => {
  it('requests left from the previous session are closed in our list and the journal, with a message; the agent is not touched', async () => {
    const { req, svc } = setup();
    await req({ toolCallId: 'c1', runId: 'oldRun' });
    await req({ toolCallId: 'c2', runId: 'oldRun' });
    // the app restarts: a fresh service over the same store
    const journal2: any[] = [];
    const decisions2: ApprovalDecisionMessage[] = [];
    const notices2: any[] = [];
    const svc2 = createApprovalService({
      store,
      actionLog: { append: (e) => void journal2.push(e) },
      agent: { decideApproval: (m) => void decisions2.push(m) },
      buildPreview: () => ({ title: 'Записать файл', tool: 'write_file', path: 'C:\\sandbox\\a.txt', allowable: true }),
      ui: { update: vi.fn(), show: vi.fn(), notifyUser: vi.fn() },
      notice: (runId, text) => void notices2.push({ runId, text }),
      now: () => t + 60_000,
      newId: () => 'x',
      log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });
    expect(svc.snapshot().views).toHaveLength(2);
    expect(await svc2.abandonOnStart()).toBe(2);
    expect(journal2.map((e) => e.decision)).toEqual(['abandoned_on_restart', 'abandoned_on_restart']);
    expect(decisions2).toEqual([]); // nothing is sent to the agent: no model call at start, nothing is executed
    expect(notices2).toHaveLength(2);
    expect(notices2[0].text).toMatch(/перезапущено/i);
    expect(notices2[0].text).toMatch(/не выполнено/i);
    expect(notices2[0].runId).toBe('oldRun');
    expect(svc2.snapshot().views).toEqual([]);
    expect(await svc2.abandonOnStart()).toBe(0); // idempotent
    expect(await store.listPending()).toEqual([]);
  });

  it('an abandoned request can never be allowed later', async () => {
    const { req, svc, decisions } = setup();
    await req();
    await store.abandonAllPending(t);
    t += 2000;
    expect(await svc.decide('id1', 'allow')).toEqual({ ok: false, reason: 'closed' });
    expect(decisions).toEqual([]);
  });

  it('keeps the private flag of the old task on the message', async () => {
    const { req } = setup();
    await req({ private: true, runId: 'secretRun' });
    const notices: any[] = [];
    const svc2 = createApprovalService({
      store,
      actionLog: { append: vi.fn() },
      agent: { decideApproval: vi.fn() },
      buildPreview: () => ({ title: 't', tool: 'write_file', allowable: true }),
      ui: { update: vi.fn(), show: vi.fn(), notifyUser: vi.fn() },
      notice: (runId, text, isPrivate) => void notices.push({ runId, text, private: isPrivate }),
      now: () => t,
      newId: () => 'y',
      log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });
    await svc2.abandonOnStart();
    expect(notices[0].private).toBe(true);
  });
});

describe('arguments changed after the approval', () => {
  it('the agent reports a mismatch: the request is marked, journaled as a refusal, the user is told', async () => {
    const { req, svc, journal, notices } = setup();
    await req();
    t += 2000;
    await svc.decide('id1', 'allow');
    journal.length = 0;
    await svc.argsChanged('id1');
    expect((await store.get('id1'))?.status).toBe('args_changed');
    expect(journal.map((e) => e.decision)).toEqual(['denied']);
    expect(journal[0].result).toMatch(/changed/i);
    expect(notices.at(-1)!.text).toMatch(/изменились/i);
    expect(notices.at(-1)!.text).toMatch(/не выполнено/i);
  });

  it('a mismatch report for a request that was never approved changes nothing', async () => {
    const { req, svc, journal } = setup();
    await req();
    await svc.argsChanged('id1');
    expect((await store.get('id1'))?.status).toBe('pending');
    expect(journal).toEqual([]);
  });
});

describe('Stop of the task while a request is waiting', () => {
  it('the request of that run is closed as declined, not sent to the agent, and the user is told', async () => {
    const { req, svc, journal, decisions, notices } = setup();
    await req({ runId: 'runA', toolCallId: 'c1' });
    await req({ runId: 'runB', toolCallId: 'c2' });
    await svc.closeForRun('runA', 'stopped');
    expect(journal.map((e) => [e.decision, e.taskId])).toEqual([['declined', 'runA']]);
    expect(decisions).toEqual([]);
    expect(notices[0]!.text).toMatch(/остановили/i);
    expect(svc.snapshot().views.map((v) => v.runId)).toEqual(['runB']);
  });

  it('if the agent process ended, its requests are closed as killed', async () => {
    const { req, svc, journal } = setup();
    await req();
    await svc.closeForRun('run1', 'agent_ended');
    expect(journal.map((e) => e.decision)).toEqual(['killed']);
  });
});

describe('listeners', () => {
  it('are told when a run has no more waiting requests', async () => {
    const { req, svc } = setup();
    const seen: unknown[] = [];
    svc.onResolved((e) => void seen.push(e));
    await req({ toolCallId: 'c1' });
    await req({ toolCallId: 'c2' });
    t += 2000;
    await svc.decide('id1', 'decline');
    await svc.decide('id2', 'decline');
    expect(seen).toEqual([
      { runId: 'run1', remainingForRun: 1 },
      { runId: 'run1', remainingForRun: 0 },
    ]);
  });
});
