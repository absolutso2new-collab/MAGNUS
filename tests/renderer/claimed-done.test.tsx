// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MessageCard } from '../../src/app/renderer/components/MessageCard.js';

afterEach(cleanup);

const answer = (text: string, tools?: { tool: string; status: 'ok' | 'error' | 'not_run' }[]) => ({ role: 'assistant' as const, text, private: true, status: 'ok' as const, id: 8, ...(tools ? { tools } : {}) });

describe('an answer that says it is done while no tool ran', () => {
  it('is marked as most likely false when "Авто" is on, with a retry button', () => {
    const retry = vi.fn();
    render(<MessageCard message={answer('Сделано. В Telegram отправлено сообщение «Я тебя люблю».')} last autoOn onRetry={retry} />);
    expect(screen.getByTestId('claimed-done')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /полным набором инструментов/ }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('is left alone when a tool ran, when "Авто" is off, or when the words are plain talk', () => {
    render(<MessageCard message={answer('Сделано. В Telegram отправлено сообщение.', [{ tool: 'telegram_send', status: 'ok' }])} last autoOn />);
    expect(screen.queryByTestId('claimed-done')).toBeNull();
    cleanup();
    render(<MessageCard message={answer('Сделано. В Telegram отправлено сообщение.')} last />);
    expect(screen.queryByTestId('claimed-done')).toBeNull();
    cleanup();
    render(<MessageCard message={answer('Готово, вот ответ: 4.')} last autoOn />);
    expect(screen.queryByTestId('claimed-done')).toBeNull();
  });
});
