// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hardwareLine, SetupWizard } from '../../src/app/renderer/components/SetupWizard.js';
import type { MagnusBridge } from '../../src/app/shared/chat.js';
import type { SetupPlan } from '../../src/app/shared/setup.js';

beforeEach(() => {
  try {
    localStorage.clear();
  } catch {
    // jsdom without storage
  }
});
afterEach(cleanup);

const plan = (over: Partial<SetupPlan> = {}): SetupPlan => ({
  hardware: { gpu: 'NVIDIA GeForce GTX 1060 3GB', vramGb: 3, ramGb: 16 },
  ollama: 'absent',
  installed: [],
  chat: { has: false, model: undefined, recommended: { model: 'qwen3:1.7b', sizeGb: 1.4, text: 'Видеопамяти 3 ГБ: подойдёт самая лёгкая модель.' } },
  vision: { has: false, model: undefined, offered: { model: 'richardyoung/xiaomi-ocr-0:latest', sizeGb: 1.04, label: 'Xiaomi-OCR-0' } },
  describe: { has: false, model: undefined, recommended: { model: 'moondream:latest', sizeGb: 1.7, text: 'Маленькая модель.' } },
  job: null,
  wingetOk: true,
  ...over,
});

function bridgeWith(p: SetupPlan | (() => SetupPlan)) {
  const get = typeof p === 'function' ? p : () => p;
  const runSetup = vi.fn(async () => ({ ok: true as const, data: { ok: true, text: 'ок' } }));
  const startOllama = vi.fn(async () => ({ ok: true as const, data: { ok: true, text: 'Запускаю Ollama.' } }));
  const bridge = { getSetup: vi.fn(async () => ({ ok: true as const, data: get() })), runSetup, startOllama } as unknown as MagnusBridge;
  return { bridge, runSetup, startOllama };
}

describe('hardwareLine', () => {
  it('names the card and the memory, or says the card is unknown', () => {
    expect(hardwareLine({ gpu: 'NVIDIA GeForce GTX 1060 3GB', vramGb: 3, ramGb: 16 })).toBe('Ваш компьютер: NVIDIA GeForce GTX 1060 3GB (3 ГБ видеопамяти), памяти 16 ГБ.');
    expect(hardwareLine({ gpu: undefined, vramGb: undefined, ramGb: 8 })).toBe('Видеокарта не определена, памяти 8 ГБ.');
  });
});

describe('the first-run wizard', () => {
  it('on a bare computer it offers Ollama, the model for this card and the picture model, each with Install and Later', async () => {
    const { bridge, runSetup } = bridgeWith(plan());
    render(<SetupWizard bridge={bridge} />);
    expect(await screen.findByText('Ollama не найдена')).toBeTruthy();
    expect(screen.getByText('У вас нет локальной основной модели')).toBeTruthy();
    expect(screen.getByTestId('setup-chat').textContent).toContain('qwen3:1.7b');
    expect(screen.getByText(/Нужна модель зрения Xiaomi-OCR-0/)).toBeTruthy();
    expect(screen.getByText(/GeForce GTX 1060 3GB/)).toBeTruthy();
    fireEvent.click(within(screen.getByTestId('setup-ollama')).getByRole('button', { name: 'Установить' }));
    await waitFor(() => expect(runSetup).toHaveBeenCalledWith({ action: 'install_ollama' }));
    expect(screen.getAllByRole('button', { name: 'Позже' })).toHaveLength(3);
    expect(screen.getByTestId('setup-describe')).toBeTruthy();
  });

  it('the model buttons wait for Ollama and then start the right download', async () => {
    const off = bridgeWith(plan());
    render(<SetupWizard bridge={off.bridge} />);
    await screen.findByText('Ollama не найдена');
    for (const b of screen.getAllByRole('button', { name: 'Скачать и подключить' })) expect((b as HTMLButtonElement).disabled).toBe(true);
    cleanup();

    const on = bridgeWith(plan({ ollama: 'running' }));
    render(<SetupWizard bridge={on.bridge} />);
    await screen.findByText('Ollama работает');
    fireEvent.click(within(screen.getByTestId('setup-chat')).getByRole('button', { name: 'Скачать и подключить' }));
    await waitFor(() => expect(on.runSetup).toHaveBeenCalledWith({ action: 'pull_chat' }));
    fireEvent.click(within(screen.getByTestId('setup-vision')).getByRole('button', { name: 'Скачать и подключить' }));
    await waitFor(() => expect(on.runSetup).toHaveBeenCalledWith({ action: 'pull_vision' }));
  });

  it('offers the optional model that describes photos, and starts its download', async () => {
    const { bridge, runSetup } = bridgeWith(plan({ ollama: 'running' }));
    render(<SetupWizard bridge={bridge} />);
    const row = await screen.findByTestId('setup-describe');
    expect(row.textContent).toContain('moondream:latest');
    expect(row.textContent).toMatch(/только читает текст/);
    fireEvent.click(within(row).getByRole('button', { name: 'Скачать и подключить' }));
    await waitFor(() => expect(runSetup).toHaveBeenCalledWith({ action: 'pull_describe' }));
  });

  it('"Позже" hides the offer and leaves one line to continue', async () => {
    const { bridge } = bridgeWith(plan());
    render(<SetupWizard bridge={bridge} />);
    fireEvent.click((await screen.findAllByRole('button', { name: 'Позже' }))[0]!);
    expect(await screen.findByTestId('setup-later')).toBeTruthy();
    expect(screen.queryByTestId('setup-wizard')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Продолжить установку' }));
    expect(await screen.findByTestId('setup-wizard')).toBeTruthy();
  });

  it('shows the progress of a running download with a cancel button', async () => {
    const running = plan({ ollama: 'running', job: { kind: 'chat', model: 'qwen3:1.7b', percent: 42, text: 'Скачиваю: 600 из 1400 МБ', state: 'running' } });
    const { bridge, runSetup } = bridgeWith(running);
    render(<SetupWizard bridge={bridge} />);
    const bar = (await screen.findByLabelText('Ход установки')) as HTMLProgressElement;
    expect(bar.value).toBe(42);
    expect(screen.getByText(/Скачиваю: 600 из 1400 МБ/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Отмена' }));
    await waitFor(() => expect(runSetup).toHaveBeenCalledWith({ action: 'cancel' }));
  });

  it('shows the reason of a failed install', async () => {
    const { bridge } = bridgeWith(plan({ ollama: 'running', job: { kind: 'chat', model: 'qwen3:1.7b', percent: 3, text: 'pull model manifest: file does not exist', state: 'error' } }));
    render(<SetupWizard bridge={bridge} />);
    expect((await screen.findByText(/file does not exist/)).textContent).toContain('file does not exist');
  });

  it('a computer that has everything shows nothing', async () => {
    const full = plan({ ollama: 'running', installed: ['qwen3:4b'], chat: { has: true, model: 'qwen3:4b', recommended: plan().chat.recommended }, vision: { has: true, model: 'richardyoung/xiaomi-ocr-0:latest', offered: plan().vision.offered } });
    const { bridge } = bridgeWith(full);
    const { container } = render(<SetupWizard bridge={bridge} />);
    await waitFor(() => expect((bridge.getSetup as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(0));
    expect(container.textContent).toBe('');
  });

  it('Ollama that is installed but off gets a Start button', async () => {
    const { bridge, startOllama } = bridgeWith(plan({ ollama: 'installed' }));
    render(<SetupWizard bridge={bridge} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Запустить' }));
    await waitFor(() => expect(startOllama).toHaveBeenCalledTimes(1));
  });
});

import { within } from '@testing-library/react';
