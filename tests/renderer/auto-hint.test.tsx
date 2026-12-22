// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AutoHint } from '../../src/app/renderer/components/AutoHint.js';
import { looksLikeComputerAction } from '../../src/app/shared/promise-text.js';

afterEach(cleanup);

describe('looksLikeComputerAction', () => {
  it('recognises requests to act on the computer', () => {
    for (const t of ['напиши любимой в аурограм окно открыто чекай напиши я тебя люблю', 'Открой телеграм', 'запусти парсер на рабочем столе', 'отправь маме сообщение', 'включи музыку', 'закрой хром', 'скачай файл', 'найди в интернете рецепт']) expect(looksLikeComputerAction(t), t).toBe(true);
  });
  it('leaves plain questions alone', () => {
    for (const t of ['привет', 'что такое кварк?', 'объясни разницу между TCP и UDP', 'сколько будет 2+2', 'тут кто']) expect(looksLikeComputerAction(t), t).toBe(false);
  });
});

describe('AutoHint', () => {
  it('explains that the switch is off and offers to turn it on and repeat', () => {
    const onEnable = vi.fn();
    render(<AutoHint busy={false} onEnable={onEnable} />);
    expect(screen.getByTestId('auto-hint').textContent).toContain('«Авто»');
    fireEvent.click(screen.getByRole('button', { name: /Включить «Авто» и повторить/ }));
    expect(onEnable).toHaveBeenCalledTimes(1);
  });

  it('the button waits while the switch is being turned on', () => {
    render(<AutoHint busy onEnable={() => undefined} />);
    expect((screen.getByRole('button', { name: /Включить «Авто» и повторить/ }) as HTMLButtonElement).disabled).toBe(true);
  });
});

import { MessageCard } from '../../src/app/renderer/components/MessageCard.js';

const answer = (text: string, tools?: { tool: string; status: 'ok' | 'error' | 'not_run' }[]) => ({ role: 'assistant' as const, text, private: true, status: 'ok' as const, id: 7, ...(tools ? { tools } : {}) });

describe('a refusal while "Авто" is on', () => {
  it('is marked as a miss of the model, with a retry button', () => {
    const retry = vi.fn();
    render(<MessageCard message={answer('Я не могу писать сообщения от твоего имени — у меня нет доступа к аккаунтам.')} last autoOn onRetry={retry} />);
    expect(screen.getByTestId('auto-refusal')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /полным набором инструментов/ }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('is left alone when "Авто" is off, when a tool ran, or when the text is no refusal', () => {
    render(<MessageCard message={answer('Я не могу писать сообщения от твоего имени.')} last />);
    expect(screen.queryByTestId('auto-refusal')).toBeNull();
    cleanup();
    render(<MessageCard message={answer('Я не могу найти окно.', [{ tool: 'open_app', status: 'ok' }])} last autoOn />);
    expect(screen.queryByTestId('auto-refusal')).toBeNull();
    cleanup();
    render(<MessageCard message={answer('Париж.')} last autoOn />);
    expect(screen.queryByTestId('auto-refusal')).toBeNull();
  });
});
