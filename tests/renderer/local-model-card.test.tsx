// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocalModelCard } from '../../src/app/renderer/components/LocalModelCard.js';
import type { LocalModelInfo } from '../../src/app/shared/chat.js';

afterEach(cleanup);

const info = (over: Partial<LocalModelInfo> = {}): LocalModelInfo => ({ current: 'qwen:9b', chosen: null, installed: ['qwen:9b', 'llama:3b'], reachable: true, tools: 'json', ...over });

describe('the local model in the Settings', () => {
  it('lists the installed models and chooses one', () => {
    const choose = vi.fn();
    render(<LocalModelCard info={info()} error={null} onChoose={choose} onRefresh={vi.fn()} />);
    const select = screen.getByLabelText('Локальная модель') as HTMLSelectElement;
    expect(Array.from(select.options).map((o) => o.value)).toEqual(['qwen:9b', 'llama:3b']);
    fireEvent.change(select, { target: { value: 'llama:3b' } });
    expect(choose).toHaveBeenCalledWith('llama:3b');
  });

  it('says honestly that local models are slower and err more, and how it calls tools', () => {
    render(<LocalModelCard info={info()} error={null} onChoose={vi.fn()} onRefresh={vi.fn()} />);
    expect(document.body.textContent).toContain('Локальные модели медленнее и чаще ошибаются в сложных задачах.');
    expect(document.body.textContent).toMatch(/протокол действий \(JSON\)/);
  });

  it('with Ollama down the list is off and the reason is shown', () => {
    render(<LocalModelCard info={info({ reachable: false, installed: [], reason: 'Ollama не запущен или не отвечает на этом компьютере.' })} error={null} onChoose={vi.fn()} onRefresh={vi.fn()} />);
    expect((screen.getByLabelText('Локальная модель') as HTMLSelectElement).disabled).toBe(true);
    expect(document.body.textContent).toContain('Ollama не запущен');
  });

  it('a chosen model can be reset to the default; a refused one shows the reason', () => {
    const choose = vi.fn();
    render(<LocalModelCard info={info({ chosen: 'llama:3b', current: 'llama:3b' })} error="Такой модели нет среди установленных в Ollama." onChoose={choose} onRefresh={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /по умолчанию/ }));
    expect(choose).toHaveBeenCalledWith(null);
    expect(screen.getByRole('alert').textContent).toContain('нет среди установленных');
  });

  it('the list is refreshed on request', () => {
    const refresh = vi.fn();
    render(<LocalModelCard info={info()} error={null} onChoose={vi.fn()} onRefresh={refresh} />);
    fireEvent.click(screen.getByRole('button', { name: 'Обновить список' }));
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});
