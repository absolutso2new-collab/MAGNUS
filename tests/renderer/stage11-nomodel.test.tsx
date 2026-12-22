// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/app/renderer/App.js';
import type { ChatEvent, MagnusBridge } from '../../src/app/shared/chat.js';
import type { DiscoveryInfo } from '../../src/app/shared/discovery.js';

// R2, R3, R7: with no model connected the chat shows the screen "Модель не подключена" and does not fall; the search for local models
// connects nothing; a model is connected only by a press of "Подключить"; keys are typed here and not shown back.

afterEach(cleanup);

const BLOCKED = [
  { id: 'gemini', kind: 'cloud', model: 'm', available: false, blocked: 'нет ключа' },
  { id: 'groq', kind: 'cloud', model: 'm', available: false, blocked: 'нет ключа' },
  { id: 'ollama', kind: 'local', model: '', available: false, blocked: 'не выбрана локальная модель' },
];
const ADVICE = { ramGb: 16, vramGb: undefined, maxBillions: 10, text: 'У этого компьютера 16 ГБ памяти. Подойдут модели размером примерно до 10 млрд параметров. Названия смотрите на сайте (проверьте на сайте).' };
const info = (servers: DiscoveryInfo['servers']): DiscoveryInfo => ({ servers, at: 1, advice: ADVICE });
const ollama = (over: Partial<DiscoveryInfo['servers'][number]> = {}) => ({ id: 'ollama' as const, label: 'Ollama', port: 11434, state: 'running' as const, models: ['tiny:1b', 'mid:7b'], canConnect: true, ...over });
const lmstudio = (over: Partial<DiscoveryInfo['servers'][number]> = {}) => ({ id: 'lmstudio' as const, label: 'LM Studio', port: 1234, state: 'absent' as const, models: [], canConnect: false, ...over });

function fakeBridge(opts: { providers?: unknown[]; discovery?: DiscoveryInfo | 'fail' } = {}) {
  let chatListener: (e: ChatEvent) => void = () => undefined;
  const ok = <T,>(data: T) => ({ ok: true, data }) as const;
  const bridge = {
    apiVersion: 9,
    sendMessage: vi.fn(async () => ok({ runId: 'r1' })),
    stop: vi.fn(),
    loadHistory: vi.fn(async () => ok({ messages: [] })),
    getState: vi.fn(async () => ok({ phase: 'idle', private: false })),
    openExternal: vi.fn(async () => ok({})),
    showApprovals: vi.fn(),
    getPrivateMode: vi.fn(async () => ok({ value: false })),
    setPrivateMode: vi.fn(async () => ok({})),
    getPermissions: vi.fn(async () => ok({ read: { value: true, locked: false }, write: { value: false, locked: false }, cloud: { value: true, locked: false } })),
    setPermission: vi.fn(),
    onPermissions: () => () => undefined,
    getLimits: vi.fn(async () => ok({ ceiling: {}, current: {}, providers: opts.providers ?? BLOCKED })),
    setLimits: vi.fn(),
    onLimits: () => () => undefined,
    getKillState: vi.fn(async () => ok({ stopped: false, hotkey: 'registered' })),
    killSwitch: vi.fn(),
    resumeAfterKill: vi.fn(),
    retryKillHotkey: vi.fn(),
    continueWithoutKillHotkey: vi.fn(),
    onKillState: () => () => undefined,
    onChatEvent: (l: (e: ChatEvent) => void) => {
      chatListener = l;
      return () => undefined;
    },
    onState: () => () => undefined,
    getLocalModel: vi.fn(async () => ok({ current: '', chosen: null, installed: [], reachable: false, tools: 'json' })),
    setLocalModel: vi.fn(async () => ok({ current: 'tiny:1b', chosen: 'tiny:1b', installed: ['tiny:1b'], reachable: true, tools: 'json' })),
    discoverModels: vi.fn(async () => (opts.discovery === 'fail' ? { ok: false, error: 'internal_error' } : ok(opts.discovery ?? info([ollama(), lmstudio()])))),
    startOllama: vi.fn(async () => ok({ ok: true, text: 'Запускаю Ollama.' })),
    checkLocalModel: vi.fn(async () => ok({ verdict: 'good', text: 'Модель ответила в нужном виде.', ms: 900 })),
    setConnection: vi.fn(async () => ok({ rows: [], apply: 'none' })),
  };
  return { bridge: bridge as unknown as MagnusBridge & typeof bridge, chat: (e: ChatEvent) => act(() => chatListener(e)) };
}

async function renderNoModel(opts: Parameters<typeof fakeBridge>[0] = {}) {
  const f = fakeBridge(opts);
  render(<App bridge={f.bridge} />);
  await screen.findByTestId('no-model');
  return f;
}

describe('R2: the screen "Модель не подключена"', () => {
  it('says it in plain words and offers the three ways', async () => {
    await renderNoModel();
    expect(screen.getByText('У вас пока не подключена ни одна модель. Выберите один из вариантов:')).toBeTruthy();
    expect(screen.getByRole('heading', { name: /Подключить локальную модель/ })).toBeTruthy();
    expect(screen.getByRole('heading', { name: /Подключить Groq/ })).toBeTruthy();
    expect(screen.getByRole('heading', { name: /Подключить Gemini/ })).toBeTruthy();
    expect(screen.getByText(/Подключить модель можно в любой момент/)).toBeTruthy();
  });
  it('the chat does not fall: the input is there, and the banner has the button "Подключить модель"', async () => {
    const f = await renderNoModel();
    expect(screen.getByRole('textbox')).toBeTruthy();
    expect(f.bridge.sendMessage).not.toHaveBeenCalled();
    const banner = within(screen.getByTestId('next-step'));
    expect(banner.getByText('Модель не подключена')).toBeTruthy();
    expect(banner.getByRole('button', { name: 'Подключить модель' })).toBeTruthy();
  });
  it('for each cloud service: what is needed, a link to the official page, and that the data goes to the cloud', async () => {
    const f = await renderNoModel();
    const groq = within(screen.getByTestId('no-model-groq_key'));
    expect(groq.getByText(/Нужен ключ доступа Groq/)).toBeTruthy();
    expect(groq.getByText(/отправляются в облако Groq/)).toBeTruthy();
    fireEvent.click(groq.getByRole('button', { name: /страницу получения ключа/ }));
    expect(f.bridge.openExternal).toHaveBeenCalledWith('https://console.groq.com/keys');
    const gem = within(screen.getByTestId('no-model-gemini_key'));
    expect(gem.getByText(/отправляются в облако Google/)).toBeTruthy();
    fireEvent.click(gem.getByRole('button', { name: /страницу получения ключа/ }));
    expect(f.bridge.openExternal).toHaveBeenCalledWith('https://aistudio.google.com/apikey');
    expect(screen.getAllByText(/Локальная модель работает на этом компьютере/).length).toBeGreaterThan(0);
  });
  it('a key is typed in a password field, goes to main once and is not shown back', async () => {
    const f = await renderNoModel();
    const groq = within(screen.getByTestId('no-model-groq_key'));
    fireEvent.click(groq.getByRole('button', { name: /Ввести ключ/ }));
    const field = groq.getByLabelText('Ключ') as HTMLInputElement;
    expect(field.type).toBe('password');
    fireEvent.change(field, { target: { value: 'gsk_TESTKEY_1234567890' } });
    fireEvent.click(groq.getByRole('button', { name: /Сохранить ключ/ }));
    await waitFor(() => expect(f.bridge.setConnection).toHaveBeenCalledWith({ id: 'groq_key', value: 'gsk_TESTKEY_1234567890' }));
    await waitFor(() => expect(groq.getByText(/Ключ сохранён/)).toBeTruthy());
    expect((groq.getByLabelText('Ключ') as HTMLInputElement).value).toBe('');
    expect(document.body.textContent ?? '').not.toContain('gsk_TESTKEY_1234567890');
  });
  it('a bad key is explained and nothing is sent', async () => {
    const f = await renderNoModel();
    const groq = within(screen.getByTestId('no-model-groq_key'));
    fireEvent.click(groq.getByRole('button', { name: /Ввести ключ/ }));
    fireEvent.change(groq.getByLabelText('Ключ'), { target: { value: 'short' } });
    fireEvent.click(groq.getByRole('button', { name: /Сохранить ключ/ }));
    expect(f.bridge.setConnection).not.toHaveBeenCalled();
    expect(groq.getByText(/коротк|менее|слишком/i)).toBeTruthy();
  });
  it('the screen does not appear when a model works', async () => {
    const f = fakeBridge({ providers: [{ id: 'groq', kind: 'cloud', model: 'm', available: true }] });
    render(<App bridge={f.bridge} />);
    await screen.findByTestId('empty-chat');
    expect(screen.queryByTestId('no-model')).toBeNull();
  });
  it('the texts name no model: no families, no invented names', async () => {
    await renderNoModel();
    const text = screen.getByTestId('no-model').textContent ?? '';
    expect(text).not.toMatch(/(?<![oO])llama|qwen|gemma|mistral|phi-?\d|deepseek|mixtral|gpt-?\d|claude/i);
  });
});

describe('R3: the search and the connection', () => {
  it('nothing is connected by the search itself: the found model waits for a press', async () => {
    const f = await renderNoModel();
    const found = await screen.findByText('Нашли локальную модель tiny:1b (Ollama)');
    expect(found).toBeTruthy();
    expect(screen.getByText('Нашли локальную модель mid:7b (Ollama)')).toBeTruthy();
    expect(f.bridge.setLocalModel).not.toHaveBeenCalled();
    expect(f.bridge.checkLocalModel).not.toHaveBeenCalled();
  });
  it('"Подключить" connects exactly that model, then tests it and explains the result', async () => {
    const f = await renderNoModel();
    await screen.findByText('Нашли локальную модель mid:7b (Ollama)');
    const row = screen.getByText('Нашли локальную модель mid:7b (Ollama)').closest('li')!;
    fireEvent.click(within(row).getByRole('button', { name: 'Подключить' }));
    await waitFor(() => expect(f.bridge.setLocalModel).toHaveBeenCalledWith({ model: 'mid:7b' }));
    expect(f.bridge.setLocalModel).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(f.bridge.checkLocalModel).toHaveBeenCalledWith({ model: 'mid:7b' }));
    await waitFor(() => expect(screen.getByTestId('fit-result').textContent).toMatch(/подключена/));
  });
  it('a weak model is connected with an honest explanation about tools', async () => {
    const f = fakeBridge();
    f.bridge.checkLocalModel.mockResolvedValueOnce({ ok: true, data: { verdict: 'weak', text: 'Модель отвечает, но не держит нужный формат. Для работы с инструментами лучше взять модель побольше.', ms: 1 } } as never);
    render(<App bridge={f.bridge} />);
    const row = (await screen.findByText('Нашли локальную модель tiny:1b (Ollama)')).closest('li')!;
    fireEvent.click(within(row).getByRole('button', { name: 'Подключить' }));
    await waitFor(() => expect(screen.getByTestId('fit-result').textContent).toMatch(/инструментами лучше взять модель побольше/));
  });
  it('Ollama installed but not running: said so, and "Запустить" starts it (only on the press)', async () => {
    const f = await renderNoModel({ discovery: info([ollama({ state: 'installed', models: [], canConnect: false }), lmstudio()]) });
    await screen.findByText('Ollama установлен, но не запущен');
    expect(f.bridge.startOllama).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Запустить' }));
    await waitFor(() => expect(f.bridge.startOllama).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('Запускаю Ollama.')).toBeTruthy();
  });
  it('LM Studio is found and shown, but there is no "Подключить" for it in this version, and the reason is told', async () => {
    const f = await renderNoModel({ discovery: info([ollama({ state: 'absent', models: [], canConnect: false }), lmstudio({ state: 'running', models: ['some-model'], note: 'LM Studio найден, но напрямую подключить его в этой версии нельзя: подключается Ollama.' })]) });
    const row = (await screen.findByText('Нашли локальную модель some-model (LM Studio)')).closest('li')!;
    expect(within(row).queryByRole('button', { name: 'Подключить' })).toBeNull();
    expect(within(row).getByText(/подключается Ollama/)).toBeTruthy();
    expect(f.bridge.setLocalModel).not.toHaveBeenCalled();
  });
  it('nothing found: the page of Ollama and "Как это сделать"', async () => {
    const f = await renderNoModel({ discovery: info([ollama({ state: 'absent', models: [], canConnect: false }), lmstudio()]) });
    await screen.findByText(/Локальных моделей на этом компьютере не нашли/);
    fireEvent.click(screen.getAllByRole('button', { name: /Открыть страницу Ollama/ })[0]!);
    expect(f.bridge.openExternal).toHaveBeenCalledWith('https://ollama.com/download');
    expect(screen.queryByTestId('how-to')).toBeNull();
    fireEvent.click(screen.getAllByRole('button', { name: /Как это сделать/ })[0]!);
    expect(screen.getByTestId('how-to').textContent).toMatch(/Запустите Ollama/);
    expect(screen.getByText(/Подойдут модели размером примерно до 10 млрд/)).toBeTruthy();
  });
  it('"Искать снова" asks again (forced)', async () => {
    const f = await renderNoModel();
    await screen.findByText('Нашли локальную модель tiny:1b (Ollama)');
    fireEvent.click(screen.getAllByRole('button', { name: 'Искать снова' })[0]!);
    await waitFor(() => expect(f.bridge.discoverModels).toHaveBeenLastCalledWith({ force: true }));
  });
  it('a search that fails shows a message and the screen stays usable', async () => {
    const f = await renderNoModel({ discovery: 'fail' });
    await waitFor(() => expect(f.bridge.discoverModels).toHaveBeenCalled());
    expect(screen.getByTestId('no-model')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Искать снова' }).length).toBeGreaterThan(0);
  });
});
