import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApprovalService } from '../src/app/main/approval-service.js';
import { openApprovalStore, type ApprovalStore } from '../src/app/main/approval-store.js';
import type { ApprovalDecisionMessage } from '../src/app/shared/agent-protocol.js';
import type { ApprovalPreview } from '../src/app/shared/approval.js';

const ARGS = { path: 'a.txt', content: 'x' };
let store: ApprovalStore;
let t: number;
let ids: number;

function setup(over: { toolAllowed?: (tool: string) => boolean } = {}) {
  const journal: any[] = [];
  const decisions: ApprovalDecisionMessage[] = [];
  const notices: string[] = [];
  const ui = { update: vi.fn(), show: vi.fn(), notifyUser: vi.fn() };
  const svc = createApprovalService({
    store,
    actionLog: { append: (e) => void journal.push(e) },
    agent: { decideApproval: (m) => void decisions.push(m) },
    buildPreview: (tool, args): ApprovalPreview => ({ title: 'Записать файл', tool, path: `C:\\sandbox\\${String((args as any)?.path)}`, mode: 'create', bytes: 1, contentPreview: 'x', truncated: false, allowable: true }),
    ui,
    notice: (_r, text) => void notices.push(text),
    now: () => t,
    newId: () => `id${++ids}`,
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    ...over,
  });
  const req = (o: Record<string, unknown> = {}) => svc.request({ runId: 'run1', private: false, toolCallId: 'call1', tool: 'write_file', args: ARGS, ...o });
  return { svc, journal, decisions, notices, ui, req };
}

beforeEach(async () => {
  store = await openApprovalStore({ url: ':memory:' });
  t = 1_000_000;
  ids = 0;
});
afterEach(async () => store.close());

describe('permission revoked while requests wait', () => {
  it('every waiting write request is closed as "permission_revoked", the agent is told to decline, the window empties', async () => {
    const { svc, req, journal, decisions, notices } = setup();
    await req({ toolCallId: 'c1' });
    await req({ toolCallId: 'c2' });
    expect(await svc.revokeTool('write_file')).toBe(2);
    expect(svc.snapshot().views).toHaveLength(0);
    expect(decisions.map((d) => [d.toolCallId, d.decision])).toEqual([['c1', 'decline'], ['c2', 'decline']]);
    expect(journal.filter((j) => j.decision === 'permission_revoked')).toHaveLength(2);
    expect((await store.get('id1'))?.status).toBe('permission_revoked');
    expect(notices.join(' ')).toMatch(/отозван/i);
  });

  it('requests of other tools are left alone', async () => {
    const { svc, req } = setup();
    await req({ toolCallId: 'c1', tool: 'read_file' });
    await req({ toolCallId: 'c2' });
    expect(await svc.revokeTool('write_file')).toBe(1);
    expect(svc.snapshot().views.map((v) => v.tool)).toEqual(['read_file']);
  });

  it('after the revoke an Allow click on the closed request does nothing', async () => {
    const { svc, req, decisions } = setup();
    await req();
    await svc.revokeTool('write_file');
    t += 5000;
    expect(await svc.decide('id1', 'allow')).toEqual({ ok: false, reason: 'closed' });
    expect(decisions.filter((d) => d.decision === 'allow')).toHaveLength(0);
  });

  it('a request that arrives AFTER the permission was turned off is closed at once: no window, no way to approve', async () => {
    const { req, svc, journal, decisions, ui } = setup({ toolAllowed: () => false });
    await req();
    expect(svc.snapshot().views).toHaveLength(0);
    expect(ui.show).not.toHaveBeenCalled();
    expect(decisions).toEqual([expect.objectContaining({ decision: 'decline', toolCallId: 'call1' })]);
    expect(journal.some((j) => j.decision === 'permission_revoked')).toBe(true);
  });

  it('a request for an allowed tool is shown as usual', async () => {
    const { req, svc } = setup({ toolAllowed: () => true });
    await req();
    expect(svc.snapshot().views).toHaveLength(1);
  });
});
