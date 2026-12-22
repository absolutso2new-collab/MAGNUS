// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApprovalApp } from '../../src/app/renderer/approval/ApprovalApp.js';
import type { ApprovalBridge, ApprovalSnapshot, ApprovalView } from '../../src/app/shared/approval.js';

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
  preview: {
    title: 'Записать файл',
    tool: 'write_file',
    path: 'C:\\MAGNUS\\sandbox\\notes\\a.txt',
    mode: 'create',
    bytes: 1234,
    contentPreview: 'первые строки файла',
    truncated: false,
    allowable: true,
  },
  ...over,
});
const snap = (views: ApprovalView[], now = T0): ApprovalSnapshot => ({ views, now });

function fakeBridge(initial: ApprovalSnapshot) {
  let listener: (s: ApprovalSnapshot) => void = () => undefined;
  const bridge = {
    getSnapshot: vi.fn(async () => ({ ok: true, data: initial }) as const),
    decide: vi.fn(async (_input: { id: string; decision: 'allow' | 'decline' }) => ({ ok: true, data: { ok: true } }) as { ok: true; data: any }),
    killAll: vi.fn(async () => ({ ok: true, data: {} }) as { ok: true; data: any }),
    onUpdate: (l: (s: ApprovalSnapshot) => void) => {
      listener = l;
      return () => undefined;
    },
  };
  return { bridge: bridge as unknown as ApprovalBridge & typeof bridge, push: (s: ApprovalSnapshot) => act(() => listener(s)) };
}

async function renderIt(initial: ApprovalSnapshot) {
  const f = fakeBridge(initial);
  render(<ApprovalApp bridge={f.bridge} />);
  await screen.findByRole('button', { name: /отклонить/i });
  return f;
}
const allow = () => screen.getByRole('button', { name: /разрешить/i }) as HTMLButtonElement;
const decline = () => screen.getByRole('button', { name: /отклонить/i }) as HTMLButtonElement;

/** Moves the page clock forward and lets the component's refresh tick (250 ms) run. */
async function advance(ms: number) {
  vi.setSystemTime(Date.now() + ms);
  await act(async () => {
    await new Promise((r) => setTimeout(r, 320));
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] }); // only the clock: waitFor and the component's own interval keep running on real timers
  vi.setSystemTime(T0);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('what the window shows', () => {
  it('says plainly that it is the app asking, not a model message', async () => {
    await renderIt(snap([view()]));
    expect(screen.getByText(/запрос на одобрение/i)).toBeTruthy();
    expect(screen.getByText(/спрашивает приложение, а не модель/i)).toBeTruthy();
  });

  it('shows the action, the full path, a new file, the size, the content, the request id and the task', async () => {
    await renderIt(snap([view()]));
    expect(screen.getByText('Записать файл')).toBeTruthy();
    expect(screen.getByText('C:\\MAGNUS\\sandbox\\notes\\a.txt')).toBeTruthy();
    expect(screen.getByText(/новый файл/i)).toBeTruthy();
    expect(screen.getByText(/1234 байт/)).toBeTruthy();
    expect(screen.getByText('первые строки файла')).toBeTruthy();
    expect(screen.getByText(/ap1/)).toBeTruthy();
    expect(screen.getByText(/run-77/)).toBeTruthy();
    expect(screen.getByText(/abcdef012345/)).toBeTruthy();
  });

  it('an overwrite says so and names the backup', async () => {
    await renderIt(snap([view({ preview: { ...view().preview, mode: 'overwrite', backupNote: 'Старый файл сначала копируется в C:\\MAGNUS\\logs\\backups' } })]));
    expect(screen.getByText(/перезапись/i)).toBeTruthy();
    expect(screen.getByText(/logs\\backups/)).toBeTruthy();
  });

  it('marks a long content as shortened', async () => {
    await renderIt(snap([view({ preview: { ...view().preview, truncated: true } })]));
    expect(screen.getByText(/обрезано/i)).toBeTruthy();
  });

  it('marks a private task', async () => {
    await renderIt(snap([view({ private: true })]));
    expect(screen.getByText(/приватная задача/i)).toBeTruthy();
  });

  it('content is shown as text only: markup in it is not interpreted', async () => {
    await renderIt(snap([view({ preview: { ...view().preview, contentPreview: '<script>window.pwned=1</script><img src=x onerror="window.pwned=1">' } })]));
    expect(document.querySelector('script')).toBeNull();
    expect(document.querySelector('img')).toBeNull();
    expect(screen.getByText(/<script>window\.pwned=1<\/script>/)).toBeTruthy();
  });

  it('with nothing waiting it says so and has no buttons', async () => {
    const f = fakeBridge(snap([]));
    render(<ApprovalApp bridge={f.bridge} />);
    expect(await screen.findByText(/нет запросов/i)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /разрешить/i })).toBeNull();
  });

  it('shows how many more are waiting, oldest first', async () => {
    await renderIt(snap([view({ id: 'first' }), view({ id: 'second', createdAt: T0 + 5 })]));
    expect(screen.getByText(/first/)).toBeTruthy();
    expect(screen.getByText(/ещё 1 в очереди/i)).toBeTruthy();
  });

  it('a request that cannot be allowed shows the problem, and Allow stays off', async () => {
    await renderIt(snap([view({ preview: { title: 'Записать файл', tool: 'write_file', allowable: false, pathError: 'Путь отклонён защитой (traversal): запись невозможна.' } })]));
    expect(screen.getByText(/путь отклонён защитой/i)).toBeTruthy();
    await advance(10_000);
    expect(allow().disabled).toBe(true);
    expect(decline().disabled).toBe(false);
  });
});

describe('the buttons: protection against an accidental click', () => {
  it('Decline has the focus when the window opens', async () => {
    await renderIt(snap([view()]));
    expect(document.activeElement).toBe(decline());
  });

  it('Allow is off for the first 1.5 seconds and then turns on', async () => {
    await renderIt(snap([view()]));
    expect(allow().disabled).toBe(true);
    await advance(1499);
    expect(allow().disabled).toBe(true);
    await advance(1);
    await waitFor(() => expect(allow().disabled).toBe(false));
  });

  it('a click on Allow too early does nothing', async () => {
    const f = await renderIt(snap([view()]));
    fireEvent.click(allow(), { detail: 1 });
    expect(f.bridge.decide).not.toHaveBeenCalled();
  });

  it('the arming time follows the main process clock, not the page clock', async () => {
    // the page thinks it is a day later, but the main process says "now" is T0
    vi.setSystemTime(T0 + 86_400_000);
    await renderIt(snap([view()], T0));
    await advance(0); // lets the refresh timer run once: the page clock is a day ahead, the main clock still says T0
    expect(allow().disabled).toBe(true);
    await advance(1500);
    await waitFor(() => expect(allow().disabled).toBe(false));
  });

  it('a mouse click on Allow decides "allow" for exactly this request', async () => {
    const f = await renderIt(snap([view()]));
    await advance(1600);
    await waitFor(() => expect(allow().disabled).toBe(false));
    fireEvent.click(allow(), { detail: 1 });
    expect(f.bridge.decide).toHaveBeenCalledWith({ id: 'ap1', decision: 'allow' });
  });

  it('Enter never approves: not as a key anywhere, and not as a keyboard activation of Allow', async () => {
    const f = await renderIt(snap([view()]));
    await advance(2000);
    await waitFor(() => expect(allow().disabled).toBe(false));
    fireEvent.keyDown(document.body, { key: 'Enter' });
    fireEvent.keyDown(window, { key: 'Enter' });
    fireEvent.keyDown(allow(), { key: 'Enter' });
    fireEvent.keyDown(allow(), { key: ' ' });
    fireEvent.click(allow(), { detail: 0 }); // what the browser sends when a focused button is activated from the keyboard
    expect(f.bridge.decide).not.toHaveBeenCalledWith(expect.objectContaining({ decision: 'allow' }));
  });

  it('the Enter key itself is cancelled everywhere (so it cannot activate Allow), except on the Decline button', async () => {
    await renderIt(snap([view()]));
    await advance(2000);
    await waitFor(() => expect(allow().disabled).toBe(false));
    expect(fireEvent.keyDown(allow(), { key: 'Enter' })).toBe(false); // false = preventDefault was called
    expect(fireEvent.keyDown(document.body, { key: 'Enter' })).toBe(false);
    expect(fireEvent.keyDown(decline(), { key: 'Enter' })).toBe(true); // the safe button keeps its normal behaviour
  });

  it('a click on Decline declines, also right away', async () => {
    const f = await renderIt(snap([view()]));
    fireEvent.click(decline(), { detail: 1 });
    expect(f.bridge.decide).toHaveBeenCalledWith({ id: 'ap1', decision: 'decline' });
  });

  it('Enter on the focused Decline declines (the safe default)', async () => {
    const f = await renderIt(snap([view()]));
    fireEvent.click(decline(), { detail: 0 }); // keyboard activation of the focused Decline
    expect(f.bridge.decide).toHaveBeenCalledWith({ id: 'ap1', decision: 'decline' });
  });

  it('a new request restarts the arming time of Allow', async () => {
    const f = await renderIt(snap([view()]));
    await advance(3000);
    await waitFor(() => expect(allow().disabled).toBe(false));
    const now = T0 + 3000;
    f.push(snap([view({ id: 'next', createdAt: now, armedAt: now + 1500, expiresAt: now + 300_000 })], now));
    await waitFor(() => expect(allow().disabled).toBe(true));
    await advance(1500);
    await waitFor(() => expect(allow().disabled).toBe(false));
  });
});

describe('the countdown', () => {
  const text = () => screen.getByTestId('countdown').textContent;

  it('starts at 5:00 and counts down by the main process clock', async () => {
    await renderIt(snap([view()]));
    expect(text()).toContain('05:00');
    await advance(1000);
    await waitFor(() => expect(text()).toContain('04:59'));
    await advance(60_000);
    await waitFor(() => expect(text()).toContain('03:59'));
  });

  it('at zero it says the time is up (main declines the request by itself)', async () => {
    await renderIt(snap([view()]));
    await advance(300_000);
    await waitFor(() => expect(text()).toMatch(/время вышло/i));
  });
});

describe('answers of the main process', () => {
  it('"too early" is explained and the buttons stay', async () => {
    const f = await renderIt(snap([view()]));
    f.bridge.decide.mockResolvedValueOnce({ ok: true, data: { ok: false, reason: 'too_early' } });
    await advance(1600);
    await waitFor(() => expect(allow().disabled).toBe(false));
    fireEvent.click(allow(), { detail: 1 });
    expect(await screen.findByText(/слишком рано/i)).toBeTruthy();
  });

  it('"closed" says the request is already closed and asks for a fresh state', async () => {
    const f = await renderIt(snap([view()]));
    f.bridge.decide.mockResolvedValueOnce({ ok: true, data: { ok: false, reason: 'closed' } });
    fireEvent.click(decline(), { detail: 1 });
    expect(await screen.findByText(/уже закрыт/i)).toBeTruthy();
    await waitFor(() => expect(f.bridge.getSnapshot.mock.calls.length).toBeGreaterThan(1));
  });

  it('a failed call shows a plain error', async () => {
    const f = await renderIt(snap([view()]));
    f.bridge.decide.mockResolvedValueOnce({ ok: false, error: 'internal_error' } as never);
    fireEvent.click(decline(), { detail: 1 });
    expect(await screen.findByText(/внутренняя ошибка/i)).toBeTruthy();
  });

  it('buttons cannot be pressed twice while the answer is on its way', async () => {
    const f = await renderIt(snap([view()]));
    let release: (v: any) => void = () => undefined;
    f.bridge.decide.mockImplementationOnce(() => new Promise((r) => (release = r)) as never);
    fireEvent.click(decline(), { detail: 1 });
    fireEvent.click(decline(), { detail: 1 });
    expect(f.bridge.decide).toHaveBeenCalledTimes(1);
    await act(async () => release({ ok: true, data: { ok: true } }));
  });

  it('when the request disappears (answered elsewhere, timeout) the window shows the next state', async () => {
    const f = await renderIt(snap([view()]));
    f.push(snap([]));
    expect(await screen.findByText(/нет запросов/i)).toBeTruthy();
    expect(within(document.body).queryByRole('button', { name: /разрешить/i })).toBeNull();
  });
});

describe('the emergency stop in the approval window', () => {
  const stopAll = () => screen.getByRole('button', { name: /остановить всё/i }) as HTMLButtonElement;

  it('is there while a request is shown, and one click kills (no extra question in an emergency)', async () => {
    const f = await renderIt(snap([view()]));
    fireEvent.click(stopAll(), { detail: 1 });
    await waitFor(() => expect(f.bridge.killAll).toHaveBeenCalledTimes(1));
    expect(f.bridge.decide).not.toHaveBeenCalled();
  });

  it('does not take the focus from "Отклонить" and is not the Enter target', async () => {
    const f = await renderIt(snap([view()]));
    expect(document.activeElement).toBe(decline());
    fireEvent.keyDown(stopAll(), { key: 'Enter' });
    expect(f.bridge.killAll).not.toHaveBeenCalled();
  });

  it('a failure of the stop is shown in the window', async () => {
    const f = await renderIt(snap([view()]));
    f.bridge.killAll.mockResolvedValueOnce({ ok: false, error: 'internal_error' } as never);
    fireEvent.click(stopAll(), { detail: 1 });
    expect(await screen.findByText(/внутренняя ошибка/i)).toBeTruthy();
  });
});
