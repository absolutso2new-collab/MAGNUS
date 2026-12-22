// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccessApp } from '../../src/app/renderer/access/AccessApp.js';
import { ApprovalApp } from '../../src/app/renderer/approval/ApprovalApp.js';
import type { AccessBridge, AccessState } from '../../src/app/shared/access.js';
import type { ApprovalBridge, ApprovalSnapshot, ApprovalView } from '../../src/app/shared/approval.js';

// Audit F2: the windows show the picture of the code on a canvas (no text), keep the button off until five digits are typed, and send the code.

const T0 = 1_000_000;
const bitmap = { w: 31, h: 11, bits: ('1' + '0'.repeat(30)).repeat(11) };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ clearRect: vi.fn(), fillRect: vi.fn(), fillStyle: '' } as never);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const view = (over: Partial<ApprovalView> = {}): ApprovalView => ({
  id: 'ap1',
  runId: 'run-77',
  tool: 'shell_run',
  hashShort: 'abcdef012345',
  createdAt: T0,
  expiresAt: T0 + 300_000,
  armedAt: T0 + 1500,
  private: false,
  preview: { title: 'Команда', tool: 'shell_run', rawArgs: 'dir', allowable: true },
  ...over,
});

async function approval(v: ApprovalView, decideResult: unknown = { ok: true, data: { ok: true } }) {
  const snapshot: ApprovalSnapshot = { views: [v], now: T0 + 2000 };
  const bridge = {
    getSnapshot: vi.fn(async () => ({ ok: true, data: snapshot }) as const),
    decide: vi.fn(async (_i: { id: string; decision: 'allow' | 'decline'; code?: string }) => decideResult as never),
    killAll: vi.fn(async () => ({ ok: true, data: {} }) as never),
    onUpdate: () => () => undefined,
  };
  render(<ApprovalApp bridge={bridge as unknown as ApprovalBridge} />);
  await screen.findByRole('button', { name: /отклонить/i });
  return bridge;
}
const allow = () => screen.getByRole('button', { name: /разрешить/i }) as HTMLButtonElement;

describe('F2: the approval window', () => {
  it('shows a canvas and a field, no digits as text', async () => {
    await approval(view({ challenge: bitmap }));
    expect(screen.getByTestId('challenge').querySelector('canvas')).toBeTruthy();
    expect(document.body.textContent ?? '').not.toContain('42719');
  });
  it('Allow stays off until five digits are typed, then sends them with the decision', async () => {
    const bridge = await approval(view({ challenge: bitmap }));
    await waitFor(() => expect(screen.getByText(/осталось/i)).toBeTruthy());
    await act(async () => {
      await new Promise((r) => setTimeout(r, 320));
    });
    expect(allow().disabled).toBe(true);
    const input = screen.getByRole('textbox') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '4271' } });
    expect(allow().disabled).toBe(true);
    fireEvent.change(input, { target: { value: '42719' } });
    await waitFor(() => expect(allow().disabled).toBe(false));
    fireEvent.click(allow(), { detail: 1 });
    await waitFor(() => expect(bridge.decide).toHaveBeenCalledWith({ id: 'ap1', decision: 'allow', code: '42719' }));
  });
  it('only digits are accepted in the field', async () => {
    await approval(view({ challenge: bitmap }));
    const input = screen.getByRole('textbox') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'ab12 34x56789' } });
    expect(input.value).toBe('12345');
  });
  it('a wrong code is explained and the field is cleared', async () => {
    await approval(view({ challenge: bitmap }), { ok: true, data: { ok: false, reason: 'bad_code' } });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 320));
    });
    const input = screen.getByRole('textbox') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '00000' } });
    await waitFor(() => expect(allow().disabled).toBe(false));
    fireEvent.click(allow(), { detail: 1 });
    await waitFor(() => expect(screen.getByText(/код неверный/i)).toBeTruthy());
    expect(input.value).toBe('');
  });
  it('a keyboard activation of the button is still refused, with or without the code', async () => {
    const bridge = await approval(view({ challenge: bitmap }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 320));
    });
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '42719' } });
    await waitFor(() => expect(allow().disabled).toBe(false));
    fireEvent.click(allow(), { detail: 0 });
    expect(bridge.decide).not.toHaveBeenCalled();
  });
  it('without a code in the request nothing new appears', async () => {
    const bridge = await approval(view());
    await act(async () => {
      await new Promise((r) => setTimeout(r, 320));
    });
    expect(screen.queryByTestId('challenge')).toBeNull();
    await waitFor(() => expect(allow().disabled).toBe(false));
    fireEvent.click(allow(), { detail: 1 });
    await waitFor(() => expect(bridge.decide).toHaveBeenCalledWith({ id: 'ap1', decision: 'allow' }));
  });
});

const accessState = (over: Partial<AccessState> = {}): AccessState => ({
  level: 1,
  folders: [],
  pending: { level: 3, armedAt: T0 + 1500, expiresAt: T0 + 60_000 },
  until: null,
  now: T0 + 2000,
  maxFolders: 20,
  durationMinutes: 60,
  unlimited: false,
  systemWrite: false,
  ...over,
});

describe('F2: the access window', () => {
  it('asks for the picture, shows it and sends the code with the confirmation', async () => {
    const ok = <T,>(data: T) => ({ ok: true, data }) as const;
    const bridge = {
      getState: vi.fn(async () => ok(accessState())),
      pickFolder: vi.fn(),
      removeFolder: vi.fn(),
      requestEnable: vi.fn(),
      confirmEnable: vi.fn(async (_i: { level: 2 | 3; code?: string }) => ok({ ok: true }) as never),
      getChallenge: vi.fn(async () => ok(bitmap)),
      cancelEnable: vi.fn(),
      disable: vi.fn(),
      listMarked: vi.fn(async () => ok([] as string[])),
      clearMark: vi.fn(),
      onUpdate: () => () => undefined,
    };
    render(<AccessApp bridge={bridge as unknown as AccessBridge} />);
    await screen.findByTestId('challenge');
    expect(document.body.textContent ?? '').not.toContain('42719');
    await act(async () => {
      await new Promise((r) => setTimeout(r, 320));
    });
    const enable = screen.getByRole('button', { name: /включить на свой риск/i }) as HTMLButtonElement;
    expect(enable.disabled).toBe(true);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '42719' } });
    await waitFor(() => expect(enable.disabled).toBe(false));
    fireEvent.click(enable, { detail: 1 });
    await waitFor(() => expect(bridge.confirmEnable).toHaveBeenCalledWith({ level: 3, code: '42719' }));
  });
});
