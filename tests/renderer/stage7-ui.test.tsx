// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/app/renderer/App.js';
import type { MagnusBridge } from '../../src/app/shared/chat.js';
import type { BrowserPanel } from '../../src/app/shared/browser.js';
import type { MemoryPanel, MemoryProposal } from '../../src/app/shared/memory.js';

afterEach(() => {
  cleanup();
});

const browserPanel = (over: Partial<BrowserPanel> = {}): BrowserPanel => ({ active: false, host: null, url: null, title: null, shot: 0, steps: [], blockedNow: '', allowInPrivate: false, pagesUsed: 0, pagesLimit: 5, ...over });
const proposal = (over: Partial<MemoryProposal> = {}): MemoryProposal => ({ id: 7, created: 1_000, title: 'Про Vitest', text: 'Vitest запускает тесты параллельно.', source: 'https://vitest.dev/guide', host: 'vitest.dev', ...over });
const memPanel = (proposals: MemoryProposal[], autoApprove = false): MemoryPanel => ({ entries: [], count: 0, maxEntries: 100, maxText: 500, chars: 0, proposals, autoApprove });

function fakeBridge(opts: { browser?: BrowserPanel; proposals?: MemoryProposal[] } = {}) {
  let browser = opts.browser ?? browserPanel();
  let mem = memPanel(opts.proposals ?? []);
  const bridge = {
    apiVersion: 17,
    sendMessage: vi.fn(),
    stop: vi.fn(),
    loadHistory: vi.fn(async () => ({ ok: true, data: { messages: [] } })),
    newDialog: vi.fn(),
    getState: vi.fn(async () => ({ ok: true, data: { phase: 'idle', private: false } })),
    openExternal: vi.fn(),
    showApprovals: vi.fn(),
    getPrivateMode: vi.fn(async () => ({ ok: true, data: { value: false } })),
    setPrivateMode: vi.fn(async () => ({ ok: true, data: {} })),
    getPermissions: vi.fn(async () => ({ ok: true, data: { read: { value: true, locked: false }, write: { value: false, locked: false }, cloud: { value: true, locked: false } } })),
    setPermission: vi.fn(),
    onPermissions: () => () => undefined,
    getLimits: vi.fn(async () => ({ ok: true, data: { ceiling: {}, current: {}, providers: [] } })),
    setLimits: vi.fn(),
    onLimits: () => () => undefined,
    getKillState: vi.fn(async () => ({ ok: true, data: { stopped: false, hotkey: 'registered' } })),
    killSwitch: vi.fn(),
    resumeAfterKill: vi.fn(),
    retryKillHotkey: vi.fn(),
    continueWithoutKillHotkey: vi.fn(),
    onKillState: () => () => undefined,
    getAccess: vi.fn(async () => ({ ok: true, data: { level: 1, folders: [], pending: null, until: null, now: Date.now(), maxFolders: 20 } })),
    showAccess: vi.fn(),
    stopAccess: vi.fn(),
    onAccess: () => () => undefined,
    listLogs: vi.fn(async () => ({ ok: true, data: { files: [] } })),
    getConnections: vi.fn(async () => ({ ok: true, data: { apply: 'none', rows: [] } })),
    onConnections: () => () => undefined,
    onChatEvent: () => () => undefined,
    onState: () => () => undefined,
    getMemory: vi.fn(async () => ({ ok: true, data: mem })),
    decideProposal: vi.fn(async (input: { id: number; action: 'approve' | 'reject' }) => {
      mem = memPanel(mem.proposals!.filter((p) => p.id !== input.id), mem.autoApprove);
      return { ok: true, data: mem };
    }),
    setAutoApprove: vi.fn(async (input: { value: boolean }) => {
      mem = memPanel(mem.proposals!, input.value);
      return { ok: true, data: mem };
    }),
    getBrowser: vi.fn(async () => ({ ok: true, data: browser })),
    stopBrowser: vi.fn(async () => {
      browser = browserPanel({ ...browser, active: false, host: null, url: null, title: null });
      return { ok: true, data: browser };
    }),
    setBrowserSettings: vi.fn(async (input: { allowInPrivate: boolean }) => {
      browser = { ...browser, allowInPrivate: input.allowInPrivate };
      return { ok: true, data: browser };
    }),
    getBrowserShot: vi.fn(async () => ({ ok: true, data: { shot: browser.shot, png: null } })),
    onBrowser: () => () => undefined,
  };
  return bridge as unknown as MagnusBridge & typeof bridge;
}

async function open(bridge: MagnusBridge, name: RegExp) {
  render(<App bridge={bridge} />);
  await screen.findByRole('button', { name: /^■ Остановить всё$/ });
  fireEvent.click(within(screen.getByRole('navigation', { name: 'Разделы' })).getByRole('button', { name }));
}

describe('the "Браузер" tab', () => {
  it('opens from the menu, says how the browser works and that it is idle', async () => {
    const b = fakeBridge();
    await open(b, /^Браузер/);
    const root = await screen.findByTestId('browser-screen');
    await screen.findByTestId('browser-idle');
    expect(root.textContent).toMatch(/каждый раз/);
    expect(root.textContent).toMatch(/публичные сайты/);
    expect(b.getBrowser).toHaveBeenCalled();
    expect((screen.getByRole('button', { name: /Остановить браузер/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows the page, the reason of a block, and the history with who decided (newest first); never a page content', async () => {
    const b = fakeBridge({
      browser: browserPanel({
        active: true,
        host: 'example.org',
        url: 'https://example.org/a',
        title: 'Пример',
        pagesUsed: 2,
        blockedNow: 'Включён режим «Приватно».',
        steps: [
          { at: 1_000, tool: 'browser_open', host: 'example.org', decision: 'auto' },
          { at: 2_000, tool: 'browser_click', host: 'example.org', decision: 'denied', note: 'вы отказали' },
        ],
      }),
    });
    await open(b, /^Браузер/);
    await screen.findByTestId('browser-page');
    expect(screen.getByTestId('browser-page').textContent).toContain('Пример');
    expect(screen.getByTestId('browser-blocked').textContent).toMatch(/Приватно/);
    expect(screen.getByTestId('browser-pages').textContent).toMatch(/2 из 5/);
    const steps = screen.getAllByTestId('browser-step');
    expect(steps).toHaveLength(2);
    expect(steps[0]!.textContent).toMatch(/Нажимает/);
    expect(steps[0]!.textContent).toMatch(/отказано/);
    expect(steps[1]!.textContent).toMatch(/чтение/);
  });

  it('the stop button asks main to stop and shows what main returns', async () => {
    const b = fakeBridge({ browser: browserPanel({ active: true, host: 'example.org', url: 'https://example.org/', title: 'Пример' }) });
    await open(b, /^Браузер/);
    const stop = await screen.findByRole('button', { name: /Остановить браузер/ });
    fireEvent.click(stop);
    await waitFor(() => expect(b.stopBrowser).toHaveBeenCalledTimes(1));
    await screen.findByTestId('browser-idle');
  });

  it('the private-mode switch is off by default, warns when on, and goes through main', async () => {
    const b = fakeBridge();
    await open(b, /^Браузер/);
    const sw = await screen.findByTestId('browser-private-switch');
    expect(sw.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(sw);
    await waitFor(() => expect(b.setBrowserSettings).toHaveBeenCalledWith({ allowInPrivate: true }));
    await waitFor(() => expect(screen.getByTestId('browser-private-switch').getAttribute('aria-checked')).toBe('true'));
    expect(screen.getByTestId('browser-private').textContent).toMatch(/Включено: в режиме «Приватно» браузер доступен/);
  });

  it('no picture yet: says so and loads none', async () => {
    const b = fakeBridge();
    await open(b, /^Браузер/);
    await screen.findByTestId('browser-screen');
    expect(screen.queryByTestId('browser-shot')).toBeNull();
    expect(b.getBrowserShot).not.toHaveBeenCalled();
  });

  it('has no links, images or outside addresses', async () => {
    const b = fakeBridge({ browser: browserPanel({ active: true, host: 'example.org', url: 'https://example.org/', title: 'Пример' }) });
    await open(b, /^Браузер/);
    const root = await screen.findByTestId('browser-screen');
    expect(root.querySelector('a, img, iframe, [href], [src]')).toBeNull();
  });
});

describe('"Предложенные" in the memory', () => {
  it('shows the suggested note with its source, marked as unchecked, and the auto-approve switch off', async () => {
    const b = fakeBridge({ proposals: [proposal()] });
    await open(b, /^Память/);
    const card = await screen.findByTestId('proposal-7');
    expect(card.textContent).toMatch(/Про Vitest/);
    expect(card.textContent).toMatch(/не проверено/);
    expect(card.textContent).toMatch(/vitest\.dev/);
    expect(screen.getByTestId('memory-auto-approve').getAttribute('aria-checked')).toBe('false');
  });

  it('nothing is stored by looking: no decision is sent until a button is pressed', async () => {
    const b = fakeBridge({ proposals: [proposal()] });
    await open(b, /^Память/);
    await screen.findByTestId('proposal-7');
    expect(b.decideProposal).not.toHaveBeenCalled();
    expect(b.setAutoApprove).not.toHaveBeenCalled();
  });

  it('"Запомнить" approves with the (maybe edited) text; the cloud switch is off by default', async () => {
    const b = fakeBridge({ proposals: [proposal()] });
    await open(b, /^Память/);
    const card = await screen.findByTestId('proposal-7');
    fireEvent.click(within(card).getByRole('button', { name: 'Изменить текст' }));
    fireEvent.change(within(card).getByRole('textbox', { name: 'Текст заметки' }), { target: { value: 'Правка владельца' } });
    fireEvent.click(within(card).getByRole('button', { name: 'Запомнить' }));
    await waitFor(() => expect(b.decideProposal).toHaveBeenCalledWith({ id: 7, action: 'approve', text: 'Правка владельца', cloudOk: false }));
    await waitFor(() => expect(screen.queryByTestId('proposal-7')).toBeNull());
    expect(screen.getByTestId('memory-proposals-empty')).toBeTruthy();
  });

  it('"Отклонить" rejects', async () => {
    const b = fakeBridge({ proposals: [proposal()] });
    await open(b, /^Память/);
    const card = await screen.findByTestId('proposal-7');
    fireEvent.click(within(card).getByRole('button', { name: 'Отклонить' }));
    await waitFor(() => expect(b.decideProposal).toHaveBeenCalledWith({ id: 7, action: 'reject' }));
  });

  it('an empty text cannot be approved', async () => {
    const b = fakeBridge({ proposals: [proposal()] });
    await open(b, /^Память/);
    const card = await screen.findByTestId('proposal-7');
    fireEvent.click(within(card).getByRole('button', { name: 'Изменить текст' }));
    fireEvent.change(within(card).getByRole('textbox', { name: 'Текст заметки' }), { target: { value: '   ' } });
    fireEvent.click(within(card).getByRole('button', { name: 'Запомнить' }));
    expect(b.decideProposal).not.toHaveBeenCalled();
    expect(within(card).getByRole('alert').textContent).toMatch(/Впишите текст/);
  });

  it('a hostile text is shown as characters, never as markup', async () => {
    const b = fakeBridge({ proposals: [proposal({ text: '<img src=x onerror="window.pwned=1"><script>window.pwned=1</script>' })] });
    await open(b, /^Память/);
    const card = await screen.findByTestId('proposal-7');
    expect(card.querySelector('img, script, [onerror]')).toBeNull();
    expect(card.textContent).toContain('<img src=x');
  });

  it('the auto-approve switch warns when on and goes through main', async () => {
    const b = fakeBridge({ proposals: [] });
    await open(b, /^Память/);
    const sw = await screen.findByTestId('memory-auto-approve');
    fireEvent.click(sw);
    await waitFor(() => expect(b.setAutoApprove).toHaveBeenCalledWith({ value: true }));
    await waitFor(() => expect(screen.getByTestId('memory-proposals').textContent).toMatch(/без вашего одобрения/));
  });
});
