import { describe, expect, it } from 'vitest';
import { LEVEL3_CONSENT_TEXT } from '../src/app/shared/access.js';
import { AUTOMAT_CONSENT_TEXT } from '../src/app/shared/computer.js';

// R4 and audit F2: the consent texts name the risks, including what the protections do not stop.

describe('the consent of level 3', () => {
  it('names the whole computer, deleting, the cloud, mistakes and text that pushes the model', () => {
    expect(LEVEL3_CONSENT_TEXT).toMatch(/всем дискам/);
    expect(LEVEL3_CONSENT_TEXT).toMatch(/удалить/);
    expect(LEVEL3_CONSENT_TEXT).toMatch(/облачным моделям/);
    expect(LEVEL3_CONSENT_TEXT).toMatch(/ошибаться/);
    expect(LEVEL3_CONSENT_TEXT).toMatch(/чужой текст/);
  });
});

describe('the consent of "Автомат"', () => {
  it('names the tools, the cloud, the mistakes, the stop, and says honestly what the borders are not', () => {
    expect(AUTOMAT_CONSENT_TEXT).toMatch(/мышь и клавиатура/);
    expect(AUTOMAT_CONSENT_TEXT).toMatch(/ко всему компьютеру/);
    expect(AUTOMAT_CONSENT_TEXT).toMatch(/облачным моделям/);
    expect(AUTOMAT_CONSENT_TEXT).toMatch(/ошибаться/);
    expect(AUTOMAT_CONSENT_TEXT).toMatch(/Остановить всё/);
    expect(AUTOMAT_CONSENT_TEXT).toMatch(/Ctrl\+Alt\+Shift\+K/);
    expect(AUTOMAT_CONSENT_TEXT).toMatch(/не изолируют программы/);
    expect(AUTOMAT_CONSENT_TEXT).toMatch(/память/);
  });
});
