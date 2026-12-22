// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/app/renderer/App.js';
import type { MagnusBridge } from '../../src/app/shared/chat.js';

// P9: the cards of DeepSeek and OpenRouter in "Модели и ключи": where the data goes, the consent, the check, the model, the counter.

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const KEY = 'sk-live-FAKEKEY-1234567890abcdef';

function fakeBridge(over: { consent?: Record<string, boolean>; usage?: unknown; models?: unknown; probe?: unknown; tool?: unknown; setModel?: unknown } = {}) {
  let consent = { deepseek: false, openrouter: false, ...(over.consent ?? {}) } as Record<string, boolean>;
  let models = (over.models ?? { chosen: {}, lists: {}, known: { deepseek: ['deepseek-flash', 'deepseek-v4-pro'] } }) as { chosen: Record<string, string>; lists: Record<string, string[]>; known: Record<string, string[]> };
  let usage = (over.usage ?? { day: '2026-10-28', today: [], limits: {} }) as { day: string; today: Array<Record<string, unknown>>; limits: Record<string, number> };
  const bridge = {
    apiVersion: 11,
    sendMessage: vi.fn(),
    stop: vi.fn(),
    loadHistory: vi.fn(async () => ({ ok: true, data: { messages: [] } })),
    newDialog: vi.fn(),
    getState: vi.fn(async () => ({ ok: true, data: { phase: 'idle', private: false } })),
    openExternal: vi.fn(),
    showApprovals: vi.fn(),
    getPrivateMode: vi.fn(async () => ({ ok: true, data: { value: false } })),
    setPrivateMode: vi.fn(),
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
    getMemory: vi.fn(async () => ({ ok: true, data: { entries: [], count: 0, maxEntries: 100, maxText: 500, chars: 0 } })),
    getConsent: vi.fn(async () => ({ ok: true, data: { ...consent } })),
    setConsent: vi.fn(async (i: { provider: string; value: boolean }) => {
      consent = { ...consent, [i.provider]: i.value };
      return { ok: true, data: { ...consent } };
    }),
    getModels: vi.fn(async () => ({ ok: true, data: models })),
    setModel: vi.fn(async (i: { provider: string; model: string | null }) => {
      if (over.setModel) return over.setModel;
      models = { ...models, chosen: i.model === null ? {} : { ...models.chosen, [i.provider]: i.model } };
      return { ok: true, data: models };
    }),
    getUsage: vi.fn(async () => ({ ok: true, data: usage })),
    setUsageLimit: vi.fn(async (i: { provider: string; tokens: number | null }) => {
      const limits = { ...usage.limits };
      if (i.tokens === null) delete limits[i.provider];
      else limits[i.provider] = i.tokens;
      usage = { ...usage, limits };
      return { ok: true, data: usage };
    }),
    probeConnection: vi.fn(async () => over.probe ?? { ok: true, data: { target: 'deepseek', verdict: 'ok', ms: 900, reason: 'Ответ получен', viaProxy: false, models: ['deepseek-flash', 'deepseek-v4-pro', 'x-new'] } }),
    probeTool: vi.fn(async () => over.tool ?? { ok: true, data: { target: 'deepseek', verdict: 'ok', ms: 400, reason: 'Модель вызвала инструмент list_dir с корректными аргументами' } }),
  };
  // a good probe brings its list to the next getModels
  const baseProbe = bridge.probeConnection;
  bridge.probeConnection = vi.fn(async (...a: unknown[]) => {
    const r = (await (baseProbe as unknown as (...x: unknown[]) => Promise<{ ok: boolean; data?: { target: string; models?: string[] } }>)(...a)) as { ok: boolean; data?: { target: string; models?: string[] } };
    if (r.ok && r.data?.models) models = { ...models, lists: { ...models.lists, [r.data.target]: r.data.models } };
    return r;
  }) as never;
  return bridge as unknown as MagnusBridge & typeof bridge;
}

async function openModels(over?: Parameters<typeof fakeBridge>[0]) {
  const bridge = fakeBridge(over);
  render(<App bridge={bridge} />);
  await screen.findByRole('button', { name: /^■ Остановить всё$/ });
  fireEvent.click(within(screen.getByRole('navigation', { name: 'Разделы' })).getByRole('button', { name: /^Модели и ключи/ }));
  await screen.findByTestId('provider-deepseek');
  await waitFor(() => expect(bridge.getConsent).toHaveBeenCalled());
  return bridge;
}
const card = (id: string) => within(screen.getByTestId(`provider-${id}`));
const agree = (id: string) => card(id).getByRole('switch', { name: id === 'deepseek' ? 'Согласие: DeepSeek' : 'Согласие: OpenRouter' }) as HTMLButtonElement;

describe('where the data goes', () => {
  it('each card says it in words, from the policies that were read, with the date and a note that it is not legal advice', async () => {
    await openModels();
    const ds = screen.getByTestId('provider-deepseek-data').textContent ?? '';
    expect(ds).toMatch(/в Китае/);
    expect(ds).toMatch(/обучения/);
    expect(ds).toMatch(/10\.02\.2026/);
    expect(ds).toMatch(/Приватные запросы сюда не уходят/);
    const or = screen.getByTestId('provider-openrouter-data').textContent ?? '';
    expect(or).toMatch(/вне ЕЭЗ/);
    expect(or).toMatch(/пересылает/);
    expect(or).toMatch(/data_collection: deny/);
    expect(or).toMatch(/31\.08\.2026/);
    expect(screen.getByTestId('provider-deepseek').textContent).toMatch(/2026-10-28/);
    expect(screen.getByTestId('provider-deepseek').textContent).toMatch(/не юридическая консультация/);
  });

  it('is static: no links, no pictures, no outside addresses in the cards', async () => {
    await openModels();
    for (const id of ['deepseek', 'openrouter']) {
      const el = screen.getByTestId(`provider-${id}`);
      expect(el.querySelector('a, img, [href], [src]')).toBeNull();
      expect(el.innerHTML).not.toMatch(/https?:/);
      expect(el.textContent).not.toContain(KEY);
    }
  });
});

describe('the consent', () => {
  it('is off at first: nothing to check, choose or limit, and the card says why', async () => {
    await openModels();
    for (const id of ['deepseek', 'openrouter']) {
      expect(agree(id).getAttribute('aria-checked')).toBe('false');
      expect(screen.getByTestId(`provider-${id}-off`).textContent).toMatch(/не используется/);
      expect(card(id).queryByRole('button', { name: /^Проверить/ })).toBeNull();
      expect(card(id).queryByRole('combobox')).toBeNull();
    }
  });

  it('says when a withdrawal takes effect: after the request that is running now (a running request ends with the old settings)', async () => {
    await openModels();
    for (const id of ['deepseek', 'openrouter']) {
      const note = screen.getByTestId(`provider-${id}-consentnote`).textContent ?? '';
      expect(note).toMatch(/Отзыв согласия подействует после текущего запроса/);
      expect(note).toMatch(/уже идёт, он закончится с прежними настройками/);
      expect(note).toMatch(/Новые запросы/);
    }
  });

  it('is given for one provider only, through main, and opens its controls', async () => {
    const b = await openModels();
    fireEvent.click(agree('deepseek'));
    await waitFor(() => expect(b.setConsent).toHaveBeenCalledWith({ provider: 'deepseek', value: true }));
    expect(await card('deepseek').findByRole('button', { name: 'Проверить DeepSeek' })).toBeTruthy();
    expect(agree('openrouter').getAttribute('aria-checked')).toBe('false');
    expect(card('openrouter').queryByRole('button', { name: /^Проверить/ })).toBeNull();
  });

  it('is taken back with one click, and the controls go away again', async () => {
    const b = await openModels({ consent: { deepseek: true } });
    await card('deepseek').findByRole('button', { name: 'Проверить DeepSeek' });
    fireEvent.click(agree('deepseek'));
    await waitFor(() => expect(b.setConsent).toHaveBeenCalledWith({ provider: 'deepseek', value: false }));
    await waitFor(() => expect(card('deepseek').queryByRole('button', { name: 'Проверить DeepSeek' })).toBeNull());
  });

  it('a refusal of main is shown in words', async () => {
    const b = await openModels();
    b.setConsent.mockResolvedValueOnce({ ok: false, error: 'Неизвестный провайдер' } as never);
    fireEvent.click(agree('deepseek'));
    expect((await screen.findAllByRole('alert'))[0]!.textContent).toMatch(/Неизвестный провайдер/);
  });
});

describe('the check, the models and the tool test', () => {
  it('"Проверить" is sent only on the click, and shows the verdict, the time and the reason; the list of models then fills the choice', async () => {
    const b = await openModels({ consent: { deepseek: true } });
    expect(b.probeConnection).not.toHaveBeenCalled(); // opening the screen sends nothing
    fireEvent.click(await card('deepseek').findByRole('button', { name: 'Проверить DeepSeek' }));
    await waitFor(() => expect(b.probeConnection).toHaveBeenCalledWith({ target: 'deepseek' }));
    expect((await screen.findByTestId('provider-deepseek-probe')).textContent).toMatch(/● работает · 0,9 с · Ответ получен/);
    await waitFor(() => expect(within(card('deepseek').getByRole('combobox')).getAllByRole('option').map((o) => o.textContent)).toContain('x-new'));
  });

  it('a failed check says why and keeps the rest as it was', async () => {
    await openModels({ consent: { deepseek: true }, probe: { ok: true, data: { target: 'deepseek', verdict: 'fail', ms: 300, reason: 'Ключ не принят (401)', viaProxy: false } } });
    fireEvent.click(await card('deepseek').findByRole('button', { name: 'Проверить DeepSeek' }));
    expect((await screen.findByTestId('provider-deepseek-probe')).textContent).toMatch(/○ не работает · 0,3 с · Ключ не принят \(401\)/);
  });

  it('a refusal of main (no key, no consent) is shown in words', async () => {
    await openModels({ consent: { deepseek: true }, probe: { ok: false, error: 'Сначала задайте ключ DeepSeek' } });
    fireEvent.click(await card('deepseek').findByRole('button', { name: 'Проверить DeepSeek' }));
    expect((await screen.findAllByRole('alert'))[0]!.textContent).toMatch(/Сначала задайте ключ DeepSeek/);
  });

  it('the model is chosen from the list and set through main; the refusal of main is shown; "Снять" removes the choice', async () => {
    const b = await openModels({ consent: { deepseek: true } });
    const select = (await card('deepseek').findByRole('combobox')) as HTMLSelectElement;
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['— выберите —', 'deepseek-flash', 'deepseek-v4-pro']);
    const choose = card('deepseek').getByRole('button', { name: 'Выбрать' }) as HTMLButtonElement;
    expect(choose.disabled).toBe(false);
    fireEvent.click(choose);
    expect(card('deepseek').getByRole('alert').textContent).toMatch(/Выберите модель из списка/);
    expect(b.setModel).not.toHaveBeenCalled();
    fireEvent.change(select, { target: { value: 'deepseek-v4-pro' } });
    fireEvent.click(choose);
    await waitFor(() => expect(b.setModel).toHaveBeenCalledWith({ provider: 'deepseek', model: 'deepseek-v4-pro' }));
    expect(await card('deepseek').findByText('Модель: deepseek-v4-pro')).toBeTruthy();
    fireEvent.click(card('deepseek').getByRole('button', { name: 'Снять' }));
    await waitFor(() => expect(b.setModel).toHaveBeenLastCalledWith({ provider: 'deepseek', model: null }));
    await card('deepseek').findByText('Модель: не выбрана');
  });

  it('a refusal to choose a model (not in the list) is shown in words', async () => {
    await openModels({ consent: { deepseek: true }, setModel: { ok: false, error: 'Сначала нажмите «Проверить»: модель выбирается из списка, который отдаёт провайдер' } });
    const select = (await card('deepseek').findByRole('combobox')) as HTMLSelectElement;
    fireEvent.change(select, { target: { value: 'deepseek-flash' } });
    fireEvent.click(card('deepseek').getByRole('button', { name: 'Выбрать' }));
    expect((await screen.findAllByRole('alert'))[0]!.textContent).toMatch(/Сначала нажмите «Проверить»/);
  });

  it('OpenRouter has no default model: it says so, and the tool test waits until a model is chosen', async () => {
    await openModels({ consent: { openrouter: true } });
    expect((await card('openrouter').findByText(/нет модели по умолчанию/)).textContent).toMatch(/провайдер не используется/);
    expect((card('openrouter').getByRole('button', { name: 'Тест вызова инструмента' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('the tool test is one request on the click and shows what the model did', async () => {
    const b = await openModels({ consent: { deepseek: true } });
    expect(b.probeTool).not.toHaveBeenCalled();
    fireEvent.click(await card('deepseek').findByRole('button', { name: 'Тест вызова инструмента' }));
    await waitFor(() => expect(b.probeTool).toHaveBeenCalledWith({ target: 'deepseek' }));
    expect((await screen.findByTestId('provider-deepseek-tool')).textContent).toMatch(/● инструменты работают · Модель вызвала инструмент list_dir/);
  });

  it('a tool test that fails says so', async () => {
    await openModels({ consent: { deepseek: true }, tool: { ok: true, data: { target: 'deepseek', verdict: 'fail', reason: 'Модель не вызвала инструмент list_dir: инструменты с ней могут не работать' } } });
    fireEvent.click(await card('deepseek').findByRole('button', { name: 'Тест вызова инструмента' }));
    expect((await screen.findByTestId('provider-deepseek-tool')).textContent).toMatch(/○ инструменты не работают/);
  });
});

describe('the counter and the daily cap', () => {
  const usage = { day: '2026-10-28', today: [{ provider: 'deepseek', calls: 12, errors: 2, tokens: 123456 }], limits: { deepseek: 200000 } };

  it('shows the calls, the errors and the tokens of today and the cap, as numbers', async () => {
    await openModels({ consent: { deepseek: true }, usage });
    await waitFor(() => expect(screen.getByTestId('provider-deepseek-usage').textContent).toMatch(/вызовов 12, ошибок 2, токенов 123 456\. Дневной лимит: 200 000 токенов/));
  });

  it('says that the cap is soft: checked when a request starts, a running request may pass it, the owner changes it freely', async () => {
    await openModels({ consent: { deepseek: true } });
    const text = (await card('deepseek').findByTestId('provider-deepseek-softlimit')).textContent ?? '';
    expect(text).toMatch(/Мягкий лимит/);
    expect(text).toMatch(/при старте запроса/);
    expect(text).toMatch(/уже идущий запрос может его превысить/);
    expect(text).toMatch(/меняете вы сами/);
  });

  it('with nothing counted yet it shows zeros and "нет"', async () => {
    await openModels({ consent: { deepseek: true } });
    await waitFor(() => expect(screen.getByTestId('provider-deepseek-usage').textContent).toMatch(/вызовов 0, ошибок 0, токенов 0\. Дневной лимит: нет/));
  });

  it('a cap is set from the floor up and goes through main; below the floor the button is off; "Убрать лимит" removes it', async () => {
    const b = await openModels({ consent: { deepseek: true } });
    const input = (await card('deepseek').findByRole('textbox', { name: 'Дневной лимит токенов: DeepSeek' })) as HTMLInputElement;
    const set = card('deepseek').getByRole('button', { name: 'Задать лимит' }) as HTMLButtonElement;
    fireEvent.change(input, { target: { value: '500' } });
    fireEvent.blur(input);
    expect(card('deepseek').getByRole('alert').textContent).toMatch(/число от/);
    fireEvent.click(set);
    expect(b.setUsageLimit).not.toHaveBeenCalled();
    fireEvent.focus(input);
    expect(card('deepseek').queryByRole('alert')).toBeNull();
    fireEvent.change(input, { target: { value: '5a0b000' } }); // only digits are kept: 50000
    expect(input.value).toBe('50000');
    fireEvent.click(set);
    await waitFor(() => expect(b.setUsageLimit).toHaveBeenCalledWith({ provider: 'deepseek', tokens: 50000 }));
    await waitFor(() => expect(screen.getByTestId('provider-deepseek-usage').textContent).toMatch(/Дневной лимит: 50 000 токенов/));
    fireEvent.click(card('deepseek').getByRole('button', { name: 'Убрать лимит' }));
    await waitFor(() => expect(b.setUsageLimit).toHaveBeenLastCalledWith({ provider: 'deepseek', tokens: null }));
  });
});

describe('the rest of the screen', () => {
  it('Anthropic and OpenAI stay grey; DeepSeek and OpenRouter are no longer among them', async () => {
    await openModels();
    const later = screen.getByTestId('models-later');
    expect(within(later).getByText('Anthropic')).toBeTruthy();
    expect(within(later).getByText('OpenAI')).toBeTruthy();
    expect(within(later).queryByText('DeepSeek')).toBeNull();
    expect(within(later).queryByText('OpenRouter')).toBeNull();
  });
});
