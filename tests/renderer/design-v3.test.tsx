// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HelpScreen, TOPICS, topicMatches } from '../../src/app/renderer/components/HelpScreen.js';
import { Welcome } from '../../src/app/renderer/components/Welcome.js';
import { nextStepFor } from '../../src/app/renderer/next-step.js';
import { SETTINGS_INDEX, searchSettings } from '../../src/app/renderer/settings-index.js';
import { WELCOME_STEPS, markWelcomeSeen, welcomeSeen } from '../../src/app/renderer/welcome.js';
import type { ProviderRow } from '../../src/app/shared/chat.js';

afterEach(cleanup);
beforeEach(() => localStorage.clear());

describe('the welcome: four steps (the last one is about the access level, R4)', () => {
  it('has exactly four steps and each says something', () => {
    expect(WELCOME_STEPS.length).toBe(4);
    for (const s of WELCOME_STEPS) expect(s.lines.join(' ').length).toBeGreaterThan(40);
  });
  it('mentions stop-all and where to open the greeting again', () => {
    const all = WELCOME_STEPS.map((s) => s.lines.join(' ')).join(' ');
    expect(all).toMatch(/Остановить всё/);
    expect(all).toMatch(/Вопросах/);
  });
  it('walks Дальше, Назад and ends with Начать; Пропустить closes at any step', () => {
    const close = vi.fn();
    render(<Welcome open onClose={close} />);
    expect(screen.getByTestId('welcome-step').textContent).toBe('Шаг 1 из 4');
    fireEvent.click(screen.getByRole('button', { name: 'Дальше' }));
    expect(screen.getByTestId('welcome-step').textContent).toBe('Шаг 2 из 4');
    fireEvent.click(screen.getByRole('button', { name: 'Назад' }));
    expect(screen.getByTestId('welcome-step').textContent).toBe('Шаг 1 из 4');
    fireEvent.click(screen.getByRole('button', { name: 'Дальше' }));
    fireEvent.click(screen.getByRole('button', { name: 'Дальше' }));
    fireEvent.click(screen.getByRole('button', { name: 'Дальше' }));
    fireEvent.click(screen.getByRole('button', { name: 'Начать' }));
    expect(close).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Пропустить' }));
    expect(close).toHaveBeenCalledTimes(2);
  });
  it('closes on Esc', () => {
    const close = vi.fn();
    render(<Welcome open onClose={close} />);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(close).toHaveBeenCalled();
  });
  it('is remembered after it was seen', () => {
    expect(welcomeSeen()).toBe(false);
    markWelcomeSeen();
    expect(welcomeSeen()).toBe(true);
  });
  it('can be opened again from "Вопросы"', () => {
    const on = vi.fn();
    render(<HelpScreen onShowWelcome={on} />);
    fireEvent.click(screen.getByRole('button', { name: 'Показать приветствие снова' }));
    expect(on).toHaveBeenCalled();
  });
});

describe('search in the settings', () => {
  it('finds a setting by a plain word', () => {
    expect(searchSettings('микрофон').some((e) => e.tab === 'voice')).toBe(true);
    expect(searchSettings('шрифт')[0]?.tab).toBe('look');
    expect(searchSettings('шаги')[0]?.tab).toBe('limits');
    expect(searchSettings('ключ').length).toBeGreaterThan(0);
  });
  it('ё and е are the same, case does not matter, every word must match', () => {
    expect(searchSettings('ПРИВАТНО').length).toBeGreaterThan(0);
    expect(searchSettings('микрофон шум').length).toBeGreaterThan(0);
    expect(searchSettings('микрофон кошка')).toEqual([]);
  });
  it('an empty query finds nothing and every group has an entry', () => {
    expect(searchSettings('   ')).toEqual([]);
    for (const tab of ['voice', 'security', 'models', 'look', 'limits']) expect(SETTINGS_INDEX.some((e) => e.tab === tab)).toBe(true);
  });
});

describe('search in the help', () => {
  it('matches the title and the body, ignoring case', () => {
    const t = TOPICS[0]!;
    expect(topicMatches(t, '')).toBe(true);
    expect(topicMatches(t, t.title.toUpperCase())).toBe(true);
    expect(topicMatches(t, 'zzzнетакогослова')).toBe(false);
  });
  it('finds the topic about the launch limits and shows an empty state with a reset when nothing matches', () => {
    render(<HelpScreen />);
    const input = screen.getByLabelText('Найти ответ');
    fireEvent.change(input, { target: { value: 'лимиты запуска' } });
    expect(document.querySelectorAll('.help__item').length).toBeGreaterThan(0);
    fireEvent.change(input, { target: { value: 'ъъъъ' } });
    expect(screen.getByTestId('ds-empty')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Сбросить поиск' }));
    expect(document.querySelectorAll('.help__item').length).toBe(TOPICS.length);
  });
});

describe('"Что дальше?" when there is no model', () => {
  const row = (over: Partial<ProviderRow>): ProviderRow => ({ id: 'groq', kind: 'cloud', model: 'm', available: true, ...over });
  it('says nothing while the list is not loaded or empty', () => {
    expect(nextStepFor(null)).toBeNull();
    expect(nextStepFor([])).toBeNull();
  });
  it('says nothing when one provider works', () => {
    expect(nextStepFor([row({ available: false, blocked: 'нет ключа' }), row({ id: 'ollama', kind: 'local' })])).toBeNull();
  });
  it('points to the keys when none works, with a button label that starts with a verb', () => {
    const s = nextStepFor([row({ available: false, blocked: 'нет ключа' }), row({ id: 'ollama', kind: 'local', available: false })]);
    expect(s?.target).toBe('models');
    expect(s?.action).toBe('Добавить ключ');
    expect(s?.text).toMatch(/Groq/);
  });
});
