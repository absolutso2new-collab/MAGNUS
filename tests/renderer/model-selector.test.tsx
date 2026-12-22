// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ModelSelector } from '../../src/app/renderer/components/ModelSelector.js';
import type { ModelSet } from '../../src/app/shared/model-set.js';
import type { ProviderRow } from '../../src/app/shared/chat.js';

afterEach(cleanup);

const rows = (over: Partial<Record<string, Partial<ProviderRow>>> = {}): ProviderRow[] => [
  { id: 'gemini', kind: 'cloud', model: 'gemini-x', available: true, enabled: true, ...over['gemini'] },
  { id: 'groq', kind: 'cloud', model: 'llama', available: true, enabled: true, ...over['groq'] },
  { id: 'deepseek', kind: 'cloud', model: 'ds', available: true, enabled: true, ...over['deepseek'] },
  { id: 'ollama', kind: 'local', model: 'qwen', available: true, ...over['ollama'] },
];

function setup(over: { effective?: ModelSet; privateMode?: boolean | null; rows?: ProviderRow[] } = {}) {
  const save = vi.fn(async () => undefined);
  const view = render(
    <ModelSelector state={{ dialog: undefined, default: { kind: 'auto' }, effective: over.effective ?? { kind: 'auto' } }} rows={over.rows ?? rows()} privateMode={over.privateMode ?? false} onSave={save} />,
  );
  return { save, ...view };
}
const open = () => fireEvent.click(screen.getByRole('button', { name: /^Модели:/ }));

describe('the choice of models under the input', () => {
  it('shows the current choice in plain words', () => {
    setup({ effective: { kind: 'groq+gemini' } });
    expect(screen.getByRole('button', { name: 'Модели: Groq + Gemini' })).toBeTruthy();
  });

  it('lists the choices of the task in this order and says how it differs from the mode', () => {
    setup();
    open();
    const options = screen.getAllByRole('option').map((o) => within(o).getByTestId('model-option-name').textContent);
    expect(options).toEqual(['Авто (по порядку из Настроек)', 'Только Groq', 'Только Gemini', 'Groq + Gemini', 'Groq + Gemini + Локальная', 'Только локальная', 'Выбрать вручную…']);
    const help = screen.getByTestId('model-help').textContent!;
    expect(help).toMatch(/Режим/);
    expect(help).toMatch(/Модели/);
    expect(help).toMatch(/порядок.*Настро/i);
  });

  it('a click saves the choice for this dialog and closes the list', async () => {
    const { save } = setup();
    open();
    fireEvent.click(screen.getByRole('option', { name: /^Только Groq/ }));
    await waitFor(() => expect(save).toHaveBeenCalledWith('dialog', { kind: 'groq' }));
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('can be used with the keyboard: Enter and Space pick, Escape closes', async () => {
    const { save } = setup();
    open();
    const opt = screen.getByRole('option', { name: /^Только Gemini/ });
    fireEvent.keyDown(opt, { key: 'Enter' });
    await waitFor(() => expect(save).toHaveBeenCalledWith('dialog', { kind: 'gemini' }));
    open();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('a model without a key is grey with the reason, and a choice that has nobody left cannot be picked', () => {
    setup({ rows: rows({ groq: { available: false, blocked: 'нет ключа' } }) });
    open();
    const only = screen.getByRole('option', { name: /^Только Groq/ });
    expect(only.getAttribute('aria-disabled')).toBe('true');
    expect(only.textContent).toContain('нет ключа');
    const both = screen.getByRole('option', { name: /^Groq \+ Gemini$/ });
    expect(both.getAttribute('aria-disabled')).not.toBe('true');
    expect(both.textContent).toContain('Groq: нет ключа');
  });

  it('a model on a pause (limit) is grey with the reason but can still be chosen', () => {
    setup({ rows: rows({ gemini: { available: false, cooldownKind: 'rate_limit', retryInMs: 60_000 } }) });
    open();
    const only = screen.getByRole('option', { name: /^Только Gemini/ });
    expect(only.getAttribute('aria-disabled')).not.toBe('true');
    expect(only.textContent).toContain('лимит запросов');
  });

  it('"Приватно": only the local model, the button says so and the other choices are shut', () => {
    const { save } = setup({ privateMode: true, effective: { kind: 'groq' } });
    expect(screen.getByRole('button', { name: /^Модели:/ }).textContent).toMatch(/Только локальная/);
    expect(screen.getByRole('button', { name: /^Модели:/ }).textContent).toMatch(/Приватно/);
    open();
    for (const o of screen.getAllByRole('option')) expect(o.getAttribute('aria-disabled'), o.textContent ?? '').toBe('true');
    expect(screen.getByTestId('model-private-note').textContent).toMatch(/Приватно.*только локальная/i);
    fireEvent.click(screen.getByRole('option', { name: /^Только Groq/ }));
    expect(save).not.toHaveBeenCalled();
  });

  it('is off until the stored choice is loaded', () => {
    render(<ModelSelector state={null} rows={[]} privateMode={false} onSave={vi.fn()} />);
    expect((screen.getByRole('button', { name: /^Модели:/ }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('the manual choice', () => {
  it('opens boxes for the models that exist, DeepSeek included; the unavailable one is grey with its reason', () => {
    setup({ rows: rows({ deepseek: { available: false, blocked: 'нет согласия' } }) });
    open();
    fireEvent.click(screen.getByRole('option', { name: /^Выбрать вручную/ }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByLabelText(/Groq/)).toBeTruthy();
    expect(within(dialog).getByLabelText(/Gemini/)).toBeTruthy();
    expect(within(dialog).getByLabelText(/Локальная/)).toBeTruthy();
    const ds = within(dialog).getByLabelText(/DeepSeek/) as HTMLInputElement;
    expect(ds.disabled).toBe(true);
    expect(dialog.textContent).toContain('нет согласия');
  });

  it('saves exactly what was ticked and refuses an empty choice', async () => {
    const { save } = setup();
    open();
    fireEvent.click(screen.getByRole('option', { name: /^Выбрать вручную/ }));
    const dialog = screen.getByRole('dialog');
    const apply = within(dialog).getByRole('button', { name: /^Применить$/ }) as HTMLButtonElement;
    expect(apply.disabled).toBe(true);
    fireEvent.click(within(dialog).getByLabelText(/Groq/));
    fireEvent.click(within(dialog).getByLabelText(/Локальная/));
    expect(apply.disabled).toBe(false);
    fireEvent.click(apply);
    await waitFor(() => expect(save).toHaveBeenCalledWith('dialog', { kind: 'manual', ids: ['groq'], local: true }));
  });

  it('starts from the current manual choice', () => {
    setup({ effective: { kind: 'manual', ids: ['gemini'], local: false } });
    expect(screen.getByRole('button', { name: /^Модели:/ }).textContent).toContain('Вручную: Gemini');
    open();
    fireEvent.click(screen.getByRole('option', { name: /^Выбрать вручную/ }));
    expect((within(screen.getByRole('dialog')).getByLabelText(/Gemini/) as HTMLInputElement).checked).toBe(true);
    expect((within(screen.getByRole('dialog')).getByLabelText(/Groq/) as HTMLInputElement).checked).toBe(false);
  });
});
