import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildSystemPrompt, NO_COMPUTER_CONTROL_ANSWER } from '../src/mastra/system-prompt.js';
import { LEVEL_ONE } from '../src/security/access-policy.js';

describe('the window creates its audio context at 24 kHz (the rate of the cloud voices)', () => {
  it('is in the player', () => {
    expect(readFileSync('src/app/renderer/voice-player.ts', 'utf8')).toContain('new AudioContext({ sampleRate: 24000 })');
  });
});

describe('«Что умеет Магнус», строка расхода, Groq по умолчанию', () => {
  it('the system prompt names the real web tools and sends everything else to the stage "Управление компьютером" with one plain sentence', () => {
    const p = buildSystemPrompt({ models: [], permissions: { readFiles: true, writeFiles: true }, access: LEVEL_ONE, sandboxDir: 'S', docsDir: 'D', nowMs: 0, browser: true });
    expect(p).toContain(NO_COMPUTER_CONTROL_ANSWER);
    expect(p).toContain('browser_search');
    expect(p).not.toMatch(/no web/);
    expect(NO_COMPUTER_CONTROL_ANSWER).toMatch(/Управление компьютером/);
    expect(NO_COMPUTER_CONTROL_ANSWER).not.toMatch(/нет инструмента браузера/);
    expect(NO_COMPUTER_CONTROL_ANSWER.split('.').filter((x: string) => x.trim() !== '')).toHaveLength(1); // one sentence
  });
  it('the usage line is in plain words with an explanation', () => {
    const app = readFileSync('src/app/renderer/App.tsx', 'utf8');
    expect(app).toContain('Шагов агента: ${u.steps}');
    expect(app).toContain('Токенов: ${num(u.tokens)}');
    expect(app).not.toMatch(/`Шаги \$\{/);
    expect(app).toMatch(/data-testid="usage" title="Шаг агента/);
  });
});
