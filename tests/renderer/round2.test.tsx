// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/app/renderer/App.js';
import { START_STEPS, TOPICS } from '../../src/app/renderer/components/HelpScreen.js';
import type { AppState, KillState, MagnusBridge } from '../../src/app/shared/chat.js';

// UI v2, round 2: modes under the input, the permission switches, the questions screen, the empty chat, the rights card.

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const perm = (value: boolean, locked = false, reason = '') => ({ value, locked, ...(locked ? { reason } : {}) });

function fakeBridge(init: { perms?: Record<string, unknown>; kill?: KillState } = {}) {
  let permsListener: (p: unknown) => void = () => undefined;
  const bridge = {
    apiVersion: 10,
    sendMessage: vi.fn(async () => ({ ok: true, data: { runId: 'r1' } })),
    stop: vi.fn(),
    loadHistory: vi.fn(async () => ({ ok: true, data: { messages: [] } })),
    getState: vi.fn(async () => ({ ok: true, data: { phase: 'idle', private: false } })),
    openExternal: vi.fn(),
    showApprovals: vi.fn(),
    getPrivateMode: vi.fn(async () => ({ ok: true, data: { value: false } })),
    setPrivateMode: vi.fn(async () => ({ ok: true, data: {} })),
    getPermissions: vi.fn(async () => ({ ok: true, data: init.perms ?? { read: perm(true), write: perm(false), cloud: perm(true) } })),
    setPermission: vi.fn(async () => ({ ok: true, data: {} })),
    onPermissions: (l: (p: unknown) => void) => {
      permsListener = l;
      return () => undefined;
    },
    getLimits: vi.fn(async () => ({ ok: true, data: { ceiling: {}, current: {}, providers: [] } })),
    setLimits: vi.fn(),
    onLimits: () => () => undefined,
    getKillState: vi.fn(async () => ({ ok: true, data: init.kill ?? { stopped: false, hotkey: 'registered' } })),
    killSwitch: vi.fn(async () => ({ ok: true, data: {} })),
    resumeAfterKill: vi.fn(),
    retryKillHotkey: vi.fn(),
    continueWithoutKillHotkey: vi.fn(),
    onKillState: () => () => undefined,
    getAccess: vi.fn(async () => ({ ok: true, data: { level: 1, folders: [], pending: null, until: null, now: Date.now(), maxFolders: 20 } })),
    showAccess: vi.fn(async () => ({ ok: true, data: {} })),
    stopAccess: vi.fn(),
    onAccess: () => () => undefined,
    listLogs: vi.fn(async () => ({ ok: true, data: { files: [] } })),
    getConnections: vi.fn(async () => ({ ok: true, data: { apply: 'none', rows: [] } })),
    onConnections: () => () => undefined,
    getConsent: vi.fn(async () => ({ ok: true, data: { deepseek: false, openrouter: false } })),
    getModels: vi.fn(async () => ({ ok: true, data: { chosen: {}, lists: {}, known: { deepseek: ['deepseek-flash', 'deepseek-v4-pro'] } } })),
    getUsage: vi.fn(async () => ({ ok: true, data: { day: '2026-10-28', today: [], limits: {} } })),
    getMemory: vi.fn(async () => ({ ok: true, data: { entries: [], count: 0, maxEntries: 100, maxText: 500, chars: 0 } })),
    onChatEvent: () => () => undefined,
    onState: (_l: (s: AppState) => void) => () => undefined,
  };
  return { bridge: bridge as unknown as MagnusBridge & typeof bridge, pushPerms: (p: unknown) => act(() => permsListener(p)) };
}

async function renderShell(init?: Parameters<typeof fakeBridge>[0]) {
  const f = fakeBridge(init);
  render(<App bridge={f.bridge} />);
  await screen.findByRole('button', { name: /остановить всё/i });
  await waitFor(() => expect(f.bridge.getPermissions).toHaveBeenCalled());
  await waitFor(() => expect((screen.getByRole('button', { name: /^Режим:/ }) as HTMLButtonElement).disabled).toBe(false));
  return f;
}
const nav = () => within(screen.getByRole('navigation', { name: 'Разделы' }));
const modeButton = () => screen.getByRole('button', { name: /^Режим:/ }) as HTMLButtonElement;

describe('the modes under the input', () => {
  it('there are four: three work, one is grey and says "позже" with the reason in the hint', async () => {
    await renderShell();
    fireEvent.click(modeButton());
    const list = screen.getByRole('listbox', { name: 'Режим запроса' });
    const options = within(list).getAllByRole('option');
    expect(options.map((o) => o.querySelector('.mode__name')?.textContent)).toEqual(['Обычный', 'Приватно', 'Максимум (несколько моделей)', 'Автомат']);
    const [auto, priv, max, auton] = options as [HTMLElement, HTMLElement, HTMLElement, HTMLElement];
    expect(auto.getAttribute('aria-disabled')).toBeNull();
    expect(priv.getAttribute('aria-disabled')).toBeNull();
    expect(max.getAttribute('aria-disabled')).toBe('true');
    expect(auton.getAttribute('aria-disabled')).toBeNull();
    expect(max.textContent).toContain('позже');
    expect(max.textContent).toContain('расходует в 2–3 раза больше токенов');
    expect(auton.textContent).not.toContain('позже');
    expect(auton.textContent).toContain('без вопросов');
  });

  it('a grey mode cannot be picked: no bridge call, the mode and the list stay as they were', async () => {
    const f = await renderShell();
    fireEvent.click(modeButton());
    for (const name of [/^Максимум/]) {
      fireEvent.click(screen.getByRole('option', { name }));
      fireEvent.keyDown(screen.getByRole('option', { name }), { key: 'Enter' });
    }
    expect(f.bridge.setPrivateMode).not.toHaveBeenCalled();
    expect(f.bridge.setPermission).not.toHaveBeenCalled();
    expect(modeButton().getAttribute('aria-label')).toBe('Режим: Обычный');
    expect(screen.queryByRole('listbox')).not.toBeNull(); // still open: nothing was chosen
    // the grey one is not reachable by the keyboard either
    expect(screen.getByRole('option', { name: /^Максимум/ }).getAttribute('tabindex')).toBeNull();
  });

  it('"Приватно" and "Авто" work and change the one stored setting; Escape closes the list', async () => {
    const f = await renderShell();
    fireEvent.click(modeButton());
    fireEvent.click(screen.getByRole('option', { name: /^Приватно/ }));
    await waitFor(() => expect(f.bridge.setPrivateMode).toHaveBeenCalledWith(true));
    await waitFor(() => expect(modeButton().getAttribute('aria-label')).toBe('Режим: Приватно'));
    expect(screen.queryByRole('listbox')).toBeNull();
    fireEvent.click(modeButton());
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    fireEvent.click(modeButton());
    fireEvent.click(screen.getByRole('option', { name: /^Обычный/ }));
    await waitFor(() => expect(f.bridge.setPrivateMode).toHaveBeenLastCalledWith(false));
  });

  it('the mode is shown in the status panel (card "Права"), from the same state', async () => {
    await renderShell();
    fireEvent.click(screen.getByTestId('panel-toggle')); // the panel is closed until the owner opens it
    expect(screen.getByTestId('status-row-mode').textContent).toMatch(/Облако разрешено/);
    fireEvent.click(modeButton());
    fireEvent.click(screen.getByRole('option', { name: /^Приватно/ }));
    await waitFor(() => expect(screen.getByTestId('status-row-mode').textContent).toMatch(/Приватно/));
  });
});

describe('the permission switches under the input', () => {
  it('"Запись" does not switch on while it is locked (the stopped app): no call to main', async () => {
    const f = await renderShell({ perms: { read: perm(true), write: perm(false, true, 'Приложение остановлено'), cloud: perm(true) } });
    const w = screen.getByRole('switch', { name: 'Запись' }) as HTMLButtonElement;
    expect(w.disabled).toBe(true);
    fireEvent.click(w);
    expect(f.bridge.setPermission).not.toHaveBeenCalled();
    expect(w.getAttribute('title')).toBe('Приложение остановлено');
  });

  it('"Облако" locked by the environment is disabled and says why next to the switches', async () => {
    const f = await renderShell({ perms: { read: perm(true), write: perm(false), cloud: perm(false, true, 'Запрещено переменной окружения MAGNUS_CLOUD') } });
    const c = screen.getByRole('switch', { name: 'Облако' }) as HTMLButtonElement;
    expect(c.disabled).toBe(true);
    fireEvent.click(c);
    expect(f.bridge.setPermission).not.toHaveBeenCalled();
    expect(within(document.querySelector('.composer__bar') as HTMLElement).getByText(/MAGNUS_CLOUD/)).toBeTruthy();
  });

  it('every switch has a one-phrase hint, and a free one calls main with the new value', async () => {
    const f = await renderShell();
    for (const name of ['Чтение', 'Запись', 'Облако']) {
      const title = screen.getByRole('switch', { name }).getAttribute('title') ?? '';
      expect(title.length, name).toBeGreaterThan(10);
      expect(title, name).not.toMatch(/\n/);
    }
    fireEvent.click(screen.getByRole('switch', { name: 'Запись' }));
    await waitFor(() => expect(f.bridge.setPermission).toHaveBeenCalledWith({ key: 'write', value: true }));
  });
});

describe('hints on the controls', () => {
  it('every button of the window bar and of the chat bar says what it does (title or visible text of its own)', async () => {
    await renderShell();
    const controls = [...document.querySelectorAll('.topbar button, .composer button, .quick button, .sidebar button')] as HTMLElement[];
    expect(controls.length).toBeGreaterThan(8);
    for (const b of controls) expect((b.getAttribute('title') ?? '').length + (b.getAttribute('aria-label') ?? '').length + (b.textContent ?? '').trim().length, b.outerHTML.slice(0, 80)).toBeGreaterThan(2);
  });
});

describe('the empty chat', () => {
  it('shows four examples; a click only puts the text into the input, nothing is sent', async () => {
    const f = await renderShell();
    const cards = within(screen.getByTestId('empty-chat')).getAllByRole('button');
    expect(cards).toHaveLength(4);
    fireEvent.click(cards[0]!);
    expect((screen.getByRole('textbox', { name: 'Сообщение' }) as HTMLTextAreaElement).value).toBe('Покажи, какие файлы есть в sandbox.');
    expect(f.bridge.sendMessage).not.toHaveBeenCalled();
    fireEvent.click(cards[2]!);
    expect((screen.getByRole('textbox', { name: 'Сообщение' }) as HTMLTextAreaElement).value).toMatch(/заметки\.txt/);
    expect(f.bridge.sendMessage).not.toHaveBeenCalled();
  });
  it('the examples say what they need (reading, writing and approval)', async () => {
    await renderShell();
    const t = screen.getByTestId('empty-chat').textContent ?? '';
    expect(t).toMatch(/Чтение/);
    expect(t).toMatch(/Запись/);
    expect(t).toMatch(/одобрение/);
  });
});

describe('the card "Права" of the status panel', () => {
  it('is the last card and shows the three rights and the mode from the real state', async () => {
    await renderShell({ perms: { read: perm(true), write: perm(false), cloud: perm(false) } });
    fireEvent.click(screen.getByTestId('panel-toggle'));
    const panel = screen.getByTestId('status-panel');
    const cards = panel.querySelectorAll('.status__card');
    expect(cards[cards.length - 1]).toBe(screen.getByTestId('status-rights'));
    expect(screen.getByTestId('status-right-read').textContent).toMatch(/включено/);
    expect(screen.getByTestId('status-right-write').textContent).toMatch(/выключено/);
    expect(screen.getByTestId('status-right-cloud').textContent).toMatch(/выключено/);
    expect(within(screen.getByTestId('status-rights')).getByTestId('status-row-mode').textContent).toMatch(/Облако выключено/);
  });
  it('a locked right says so and follows what main reports', async () => {
    const f = await renderShell();
    fireEvent.click(screen.getByTestId('panel-toggle'));
    f.pushPerms({ read: perm(true), write: perm(true), cloud: perm(false, true, 'нельзя') });
    await waitFor(() => expect(screen.getByTestId('status-right-cloud').textContent).toMatch(/заблокировано/));
    expect(screen.getByTestId('status-right-write').textContent).toMatch(/включено/);
  });
});

describe('"Вопросы"', () => {
  const open = async () => {
    await renderShell();
    fireEvent.click(nav().getByRole('button', { name: /^Вопросы/ }));
  };

  it('opens from the menu; the start block has 3–4 steps', async () => {
    await open();
    expect(screen.getByRole('heading', { name: 'Вопросы' })).toBeTruthy();
    expect(nav().getByRole('button', { name: /^Вопросы/ }).getAttribute('aria-current')).toBe('page');
    const start = screen.getByRole('heading', { name: 'Как начать за минуту' }).closest('section') as HTMLElement;
    const steps = within(start).getAllByRole('listitem');
    expect(steps.length).toBeGreaterThanOrEqual(3);
    expect(steps.length).toBeLessThanOrEqual(4);
    expect(steps).toHaveLength(START_STEPS.length);
  });

  it('has every required topic as a button of the accordion, closed at first', async () => {
    await open();
    for (const title of [
      'Что умеет Magnus сейчас',
      'Чтение, Запись, Облако',
      'Память и «Новый диалог»',
      'Режим «Приватно»',
      'Уровни доступа 1, 2, 3',
      '«Остановить всё» и горячая клавиша',
      'Окно одобрения и почему «Разрешить» включается не сразу',
      'Где хранятся ключи',
      'Куда уходят данные при облачной модели',
      'Что Magnus никогда не сможет',
      'Почему Магнус спрашивает разрешение на клик',
      'Как работает самообучение',
      'Как подключить провайдера',
      'Лимиты запуска: что это и как их менять',
      'Что делать, если «Остановлено»',
      'Что значит «только Приватно» на файлах',
      'Где логи',
      'Частые ошибки',
      'Чем отличаются «режим» и «модели»',
      'Шаги агента в чате',
      'Входы в аккаунты в браузере Магнуса',
    ]) {
      const b = screen.getByRole('button', { name: title });
      expect(b.getAttribute('aria-expanded'), title).toBe('false');
    }
    expect(TOPICS).toHaveLength(36);
  });

  it('a topic opens and closes; its text is shown only when open', async () => {
    await open();
    const b = screen.getByRole('button', { name: 'Где хранятся ключи' });
    const panel = document.getElementById(b.getAttribute('aria-controls')!) as HTMLElement;
    expect(panel.hidden).toBe(true);
    fireEvent.click(b);
    expect(b.getAttribute('aria-expanded')).toBe('true');
    expect(panel.hidden).toBe(false);
    expect(panel.textContent).toMatch(/связке ключей Windows/);
    fireEvent.click(b);
    expect(panel.hidden).toBe(true);
  });

  it('is static and local: no links, no images, no external addresses, nothing called on the bridge', async () => {
    await open();
    const root = document.querySelector('.help') as HTMLElement;
    for (const b of root.querySelectorAll('.help__btn')) fireEvent.click(b);
    expect(root.querySelector('a, img, iframe, video, audio, [href], [src]')).toBeNull();
    expect(root.textContent).not.toMatch(/https?:\/\/|www\./i);
    expect(root.innerHTML).not.toMatch(/https?:|url\(/);
  });

  it('the facts match the code: the hotkey, the 1.5 s of the button, the 5 minutes, the three tools, the "пока нет" of the future', async () => {
    await open();
    const all = TOPICS.map((t) => t.body.join(' ')).join(' ') + START_STEPS.join(' ');
    expect(all).toMatch(/Ctrl\+Alt\+Shift\+K/);
    expect(all).toMatch(/1,5 секунды/);
    expect(all).toMatch(/5 минут/);
    expect(all).toMatch(/list_dir/);
    expect(all).toMatch(/read_file/);
    expect(all).toMatch(/write_file/);
    expect(all).toMatch(/Пока нет/);
    expect(all).toMatch(/только после вашего согласия/);
    expect(all).toMatch(/в Китае/);
    expect(all).not.toMatch(/DeepSeek и OpenRouter пока нет/);
    expect(all).toMatch(/MAGNUS_CLOUD/);
  });
});
