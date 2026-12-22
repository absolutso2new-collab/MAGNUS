// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LimitsPanel } from '../../src/app/renderer/components/LimitsPanel.js';
import { TOPICS } from '../../src/app/renderer/components/HelpScreen.js';
import { LIMIT_UI } from '../../src/app/shared/limit-texts.js';
import type { LimitsPanel as Panel } from '../../src/app/shared/chat.js';
import { DEFAULT_LIMITS, LIMIT_KEYS } from '../../src/security/limits.js';

afterEach(cleanup);

const INSIDE = /(?<![а-яё])[Шш]аг|step|\bS\b|local.?first|first.?chunk|cloudStep|localStep|totalMs|chunk/i;
const PANEL: Panel = { ceiling: DEFAULT_LIMITS, current: DEFAULT_LIMITS, providers: [] };
const show = (panel: Panel = PANEL, onSave = vi.fn(async () => true)) => {
  render(<LimitsPanel part="limits" panel={panel} error={null} onSave={onSave} />);
  return onSave;
};

describe('"Лимиты запуска" in plain words', () => {
  it('opens with the short block "Как это работает" (3 or 4 lines)', () => {
    show();
    const how = screen.getByTestId('limits-how');
    expect(within(how).getByText('Как это работает')).toBeTruthy();
    const n = within(how).getAllByRole('listitem').length;
    expect(n === 3 || n === 4).toBe(true);
  });
  it('every parameter shows its title, one line of meaning, an example, a tooltip, the recommended and the maximum value', () => {
    show();
    for (const key of LIMIT_KEYS) {
      const row = screen.getByTestId(`limit-${key}`);
      const t = LIMIT_UI[key];
      expect(row.textContent).toContain(t.title);
      expect(row.textContent).toContain(t.what);
      expect(row.textContent).toContain(t.example);
      expect(row.textContent).toMatch(/рекомендуемое: .*максимум: /);
      const input = within(row).getByLabelText(new RegExp(t.title.slice(0, 20))) as HTMLInputElement;
      expect(input.getAttribute('title')).toBe(t.tooltip);
    }
  });
  it('local and cloud models are explained: on this computer, free, private, slower / faster, smarter, text goes to the provider', () => {
    show();
    const local = screen.getByTestId('limits-group-local').textContent!;
    expect(local).toMatch(/на этом компьютере/);
    expect(local).toMatch(/бесплатно и приватно/);
    expect(local).toMatch(/медленнее/);
    const cloud = screen.getByTestId('limits-group-cloud').textContent!;
    expect(cloud).toMatch(/быстрее и умнее/);
    expect(cloud).toMatch(/уходит провайдеру/);
    expect(cloud).toMatch(/тратит лимит/);
  });
  it('no inside terms anywhere in the section', () => {
    const { container } = render(<LimitsPanel part="limits" panel={PANEL} error={null} onSave={async () => true} />);
    expect(container.textContent).not.toMatch(INSIDE);
    for (const el of container.querySelectorAll('[title],[aria-label]')) expect(`${el.getAttribute('title')} ${el.getAttribute('aria-label')}`).not.toMatch(INSIDE);
  });
  it('"Сбросить к рекомендуемому" fills the recommended values and saves nothing; "Вернуть" does it for one field', () => {
    const onSave = show({ ...PANEL, current: { ...DEFAULT_LIMITS, steps: 3, tokens: 5000 } });
    const steps = within(screen.getByTestId('limit-steps')).getByRole('spinbutton') as HTMLInputElement;
    const tokens = within(screen.getByTestId('limit-tokens')).getByRole('spinbutton') as HTMLInputElement;
    expect([steps.value, tokens.value]).toEqual(['3', '5000']);
    fireEvent.click(within(screen.getByTestId('limit-steps')).getByRole('button', { name: /вернуть рекомендуемое: 20/i }));
    expect(steps.value).toBe('20');
    expect(tokens.value).toBe('5000');
    fireEvent.click(screen.getByRole('button', { name: 'Сбросить к рекомендуемому' }));
    expect(tokens.value).toBe(String(DEFAULT_LIMITS.tokens));
    expect(onSave).not.toHaveBeenCalled();
  });
  it('a value above the recommended one gets a warning; the recommended one does not', () => {
    const high: Panel = { ceiling: { ...DEFAULT_LIMITS, steps: 25 }, current: { ...DEFAULT_LIMITS, steps: 25 }, providers: [] };
    show(high);
    expect(screen.getByTestId('limit-warning-steps').textContent).toMatch(/расход/);
    expect(screen.queryByTestId('limit-warning-tokens')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /вернуть рекомендуемое: 20/i }));
    expect(screen.queryByTestId('limit-warning-steps')).toBeNull();
  });
  it('saving sends the same internal keys and units as before (times in milliseconds)', () => {
    const onSave = show();
    const steps = within(screen.getByTestId('limit-steps')).getByRole('spinbutton') as HTMLInputElement;
    fireEvent.change(steps, { target: { value: '5' } });
    const cloud = within(screen.getByTestId('limit-cloudFirstChunkMs')).getByRole('spinbutton') as HTMLInputElement;
    fireEvent.change(cloud, { target: { value: '10' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
    expect(onSave).toHaveBeenCalledWith({ ...DEFAULT_LIMITS, steps: 5, cloudFirstChunkMs: 10_000 });
  });
});

describe('"Вопросы" says the same thing', () => {
  it('has a topic about the launch limits with the same titles, the reset button and the local / cloud explanation', () => {
    const topic = TOPICS.find((t) => t.id === 'limits');
    expect(topic).toBeTruthy();
    const text = topic!.body.join('\n');
    for (const key of LIMIT_KEYS) expect(text, key).toContain(LIMIT_UI[key].title);
    expect(text).toMatch(/Сбросить к рекомендуемому/);
    expect(text).not.toMatch(INSIDE);
    expect(text).toMatch(/на этом компьютере/);
    expect(text).toMatch(/уходит провайдеру/);
  });
});
