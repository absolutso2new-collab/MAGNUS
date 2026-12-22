import { describe, expect, it, vi } from 'vitest';
import { CODE_LENGTH, CODE_PATTERN, MAX_CODE_ATTEMPTS, codesMatch, decodeChallenge, newCode, renderChallenge } from '../src/security/owner-challenge.js';
import { createApprovalService, type ApprovalServiceDeps } from '../src/app/main/approval-service.js';
import { approvalDecideSchema } from '../src/app/shared/approval.js';
import type { ApprovalRow, ApprovalStore } from '../src/app/main/approval-store.js';

// Audit F2: a script of the agent (SendInput, PostMessage, UI Automation) can click the window, but it cannot read a code that
// is drawn as pixels in a window hidden from screen capture. With a code, the click alone approves nothing.

const seq = (values: number[]) => {
  let i = 0;
  return (n: number) => values[i++ % values.length]! % n;
};

describe('F2: the code and its picture', () => {
  it('a code is CODE_LENGTH digits', () => {
    for (let i = 0; i < 50; i++) expect(newCode()).toMatch(CODE_PATTERN);
    expect(newCode(seq([1, 2, 3, 4, 5]))).toBe('12345');
    expect(CODE_LENGTH).toBe(5);
  });
  it('the picture decodes back to the code, with any jitter', () => {
    for (const code of ['00000', '12345', '67890', '98765', '31415']) {
      for (const seed of [[0], [1], [2], [0, 1, 2, 1, 0], [2, 2, 1, 0, 2]]) {
        expect(decodeChallenge(renderChallenge(code, seq(seed)))).toBe(code);
      }
    }
  });
  it('the picture is only bits: no digit characters of the code travel with it', () => {
    const bm = renderChallenge('73519', seq([1, 2]));
    expect(bm.bits).toMatch(/^[01]+$/);
    expect(bm.bits.length).toBe(bm.w * bm.h);
    expect(JSON.stringify(bm)).not.toContain('73519');
  });
  it('different digits give different pictures', () => {
    const seen = new Set<string>();
    for (const d of '0123456789') seen.add(renderChallenge(d.repeat(5), seq([0])).bits);
    expect(seen.size).toBe(10);
  });
  it('codesMatch is exact', () => {
    expect(codesMatch('12345', '12345')).toBe(true);
    expect(codesMatch('12345', '12346')).toBe(false);
    expect(codesMatch('12345', '1234')).toBe(false);
    expect(codesMatch('12345', '')).toBe(false);
  });
  it('the decide message accepts only a five-digit code', () => {
    expect(approvalDecideSchema.safeParse({ id: 'a', decision: 'allow', code: '12345' }).success).toBe(true);
    expect(approvalDecideSchema.safeParse({ id: 'a', decision: 'allow' }).success).toBe(true);
    for (const bad of ['1234', '123456', 'abcde', '12 45', '１２３４５', '12345\n']) {
      expect(approvalDecideSchema.safeParse({ id: 'a', decision: 'allow', code: bad }).success, bad).toBe(false);
    }
    expect(approvalDecideSchema.safeParse({ id: 'a', decision: 'allow', code: '12345', extra: 1 }).success).toBe(false);
  });
});

function memoryStore(): ApprovalStore {
  const rows = new Map<string, ApprovalRow>();
  return {
    async create(r: ApprovalRow) {
      rows.set(r.id, r);
    },
    async get(id: string) {
      return rows.get(id);
    },
    async resolve(id: string, status: ApprovalRow['status'], via: string, at: number) {
      const r = rows.get(id);
      if (!r || r.status !== 'pending') return false;
      rows.set(id, { ...r, status, decidedAt: at, decidedVia: via } as ApprovalRow);
      return true;
    },
    async abandonAllPending() {
      return [];
    },
    async markArgsChanged() {
      return true;
    },
  } as unknown as ApprovalStore;
}

function setup(over: { required?: () => boolean; rand?: (n: number) => number } = {}) {
  let t = 1_000_000;
  let n = 0;
  const told: { decision: string }[] = [];
  const notices: string[] = [];
  const journal: { tool: string; decision: string; result: unknown }[] = [];
  const deps: ApprovalServiceDeps = {
    store: memoryStore(),
    actionLog: { append: (e: never) => void journal.push(e) } as never,
    agent: { decideApproval: (m) => void told.push({ decision: m.decision }) },
    buildPreview: (tool) => ({ title: tool, tool, allowable: true }),
    ui: { update: () => undefined, show: () => undefined, notifyUser: () => undefined },
    notice: async (_r, text) => void notices.push(text),
    now: () => t,
    newId: () => `id${++n}`,
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
    challenge: { required: over.required ?? (() => true), rand: over.rand ?? seq([4, 2, 7, 1, 9]) },
  };
  const svc = createApprovalService(deps);
  const req = () => svc.request({ runId: 'r1', private: false, toolCallId: `tc${n}`, tool: 'shell_run', args: { command: 'dir' } });
  return { svc, req, told, notices, journal, advance: (ms: number) => void (t += ms) };
}

describe('F2: the approval service with the code', () => {
  it('a request carries a picture of the code, never the digits', async () => {
    const x = setup();
    const view = await x.req();
    expect(view.challenge).toBeDefined();
    expect(decodeChallenge(view.challenge!)).toBe('42719');
    expect(JSON.stringify(x.svc.snapshot())).not.toContain('42719');
    expect(JSON.stringify(x.journal)).not.toContain('42719');
  });
  it('a click without the code approves nothing and the request stays open', async () => {
    const x = setup();
    const view = await x.req();
    x.advance(2000);
    expect(await x.svc.decide(view.id, 'allow')).toEqual({ ok: false, reason: 'code_required' });
    expect(x.told).toHaveLength(0);
    expect(x.svc.pendingCount()).toBe(1);
  });
  it('the right code approves, once', async () => {
    const x = setup();
    const view = await x.req();
    x.advance(2000);
    expect(await x.svc.decide(view.id, 'allow', 'user', '42719')).toEqual({ ok: true });
    expect(x.told).toEqual([{ decision: 'allow' }]);
    expect(x.svc.pendingCount()).toBe(0);
  });
  it('a wrong code is refused, the count is kept, and the third wrong code declines the request', async () => {
    const x = setup();
    const view = await x.req();
    x.advance(2000);
    expect(await x.svc.decide(view.id, 'allow', 'user', '00000')).toEqual({ ok: false, reason: 'bad_code' });
    expect(await x.svc.decide(view.id, 'allow', 'user', '11111')).toEqual({ ok: false, reason: 'bad_code' });
    expect(x.told).toHaveLength(0);
    expect(await x.svc.decide(view.id, 'allow', 'user', '22222')).toEqual({ ok: false, reason: 'locked' });
    expect(x.told).toEqual([{ decision: 'decline' }]);
    expect(x.svc.pendingCount()).toBe(0);
    expect(x.notices.join(' ')).toMatch(/код/i);
    expect(MAX_CODE_ATTEMPTS).toBe(3);
  });
  it('the right code after wrong ones still works while attempts remain', async () => {
    const x = setup();
    const view = await x.req();
    x.advance(2000);
    await x.svc.decide(view.id, 'allow', 'user', '00000');
    expect(await x.svc.decide(view.id, 'allow', 'user', '42719')).toEqual({ ok: true });
  });
  it('a decline needs no code', async () => {
    const x = setup();
    const view = await x.req();
    expect(await x.svc.decide(view.id, 'decline')).toEqual({ ok: true });
    expect(x.told).toEqual([{ decision: 'decline' }]);
  });
  it('the timer of 1.5 s still comes first, then the code', async () => {
    const x = setup();
    const view = await x.req();
    expect(await x.svc.decide(view.id, 'allow', 'user', '42719')).toEqual({ ok: false, reason: 'too_early' });
  });
  it('when no code is required the old behaviour stays', async () => {
    const x = setup({ required: () => false });
    const view = await x.req();
    expect(view.challenge).toBeUndefined();
    x.advance(2000);
    expect(await x.svc.decide(view.id, 'allow')).toEqual({ ok: true });
  });
  it('a code that became required after the request was made is asked for at the click', async () => {
    let on = false;
    const x = setup({ required: () => on });
    const view = await x.req();
    x.advance(2000);
    on = true;
    expect(await x.svc.decide(view.id, 'allow')).toEqual({ ok: false, reason: 'code_required' });
    expect(x.svc.snapshot().views[0]!.challenge).toBeDefined();
  });
  it('wrong codes are in the journal without the digits', async () => {
    const x = setup();
    const view = await x.req();
    x.advance(2000);
    await x.svc.decide(view.id, 'allow', 'user', '98765');
    expect(JSON.stringify(x.journal)).not.toContain('98765');
    expect(x.journal.some((j) => j.tool === 'approval' && j.decision === 'ignored')).toBe(true);
  });
});
