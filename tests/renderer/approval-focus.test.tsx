// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApprovalApp } from '../../src/app/renderer/approval/ApprovalApp.js';
import type { ApprovalBridge, ApprovalSnapshot, ApprovalView } from '../../src/app/shared/approval.js';

// The approval window: "Отклонить" must have the focus at the moment the request becomes visible, not a moment later.
// A focus set in a passive effect (useEffect) runs after the browser may already have painted and accepted a key press.
// A test that waited for the button and then looked at the focus passed or failed depending on the order of two timers.

afterEach(cleanup);

const T0 = 1_000_000;
const view = (over: Partial<ApprovalView> = {}): ApprovalView => ({
  id: 'ap1',
  runId: 'run-77',
  tool: 'write_file',
  hashShort: 'abcdef012345',
  createdAt: T0,
  expiresAt: T0 + 300_000,
  armedAt: T0 + 1500,
  private: false,
  preview: { title: 'Записать файл', tool: 'write_file', path: 'C:\\MAGNUS\\sandbox\\a.txt', mode: 'create', bytes: 5, contentPreview: 'x', truncated: false, allowable: true },
  ...over,
});

function bridgeWith(snapshot: ApprovalSnapshot) {
  let listener: (s: ApprovalSnapshot) => void = () => undefined;
  const bridge = {
    // the answer comes after the first render, as in the real window (it asks main when it opens)
    getSnapshot: vi.fn(async () => ({ ok: true, data: snapshot }) as const),
    decide: vi.fn(async () => ({ ok: true, data: { ok: true } }) as { ok: true; data: any }),
    killAll: vi.fn(async () => ({ ok: true, data: {} }) as { ok: true; data: any }),
    onUpdate: (l: (s: ApprovalSnapshot) => void) => {
      listener = l;
      return () => undefined;
    },
  };
  return { bridge: bridge as unknown as ApprovalBridge, push: (s: ApprovalSnapshot) => listener(s) };
}

/** Watches the page: calls `onChange` in the microtask right after every change of the DOM, before any timer or scheduled effect. */
function watchDom(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  return () => observer.disconnect();
}

describe('the focus is on "Отклонить" in the same commit in which the request appears', () => {
  it('the first request: when the button first exists, it already has the focus', async () => {
    const f = bridgeWith({ views: [view()], now: T0 });
    let focusWhenFirstSeen: Element | null | undefined;
    const stop = watchDom(() => {
      const decline = screen.queryByRole('button', { name: /отклонить/i });
      if (decline && focusWhenFirstSeen === undefined) focusWhenFirstSeen = document.activeElement === decline ? decline : document.activeElement;
    });
    render(<ApprovalApp bridge={f.bridge} />);
    const decline = await screen.findByRole('button', { name: /отклонить/i });
    stop();
    expect(focusWhenFirstSeen).toBe(decline);
  });

  it('the next request replaces the first one: the focus is on "Отклонить" when the new text appears, not left on another button', async () => {
    const f = bridgeWith({ views: [view({ id: 'ap1', hashShort: 'aaaaaaaaaaaa' })], now: T0 });
    render(<ApprovalApp bridge={f.bridge} />);
    const decline = await screen.findByRole('button', { name: /отклонить/i });
    // the owner's focus is elsewhere (a click on another button leaves it there)
    const elsewhere = screen.getByRole('button', { name: /остановить всё/i });
    elsewhere.focus();
    expect(document.activeElement).toBe(elsewhere);
    void decline;
    let declineHadFocusWhenReplaced: boolean | undefined;
    const stop = watchDom(() => {
      if (document.body.textContent?.includes('bbbbbbbbbbbb') && declineHadFocusWhenReplaced === undefined) {
        declineHadFocusWhenReplaced = document.activeElement === screen.getByRole('button', { name: /отклонить/i });
      }
    });
    f.push({ views: [view({ id: 'ap2', hashShort: 'bbbbbbbbbbbb' })], now: T0 + 10 });
    await screen.findByText(/bbbbbbbbbbbb/);
    stop();
    expect(declineHadFocusWhenReplaced).toBe(true);
  });
});
