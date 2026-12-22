import { describe, expect, it } from 'vitest';
import { classifyError } from '../src/core/error-classifier.js';
import { isUiOnlyRequest, POWER_TOOLS } from '../src/mastra/quick-stop.js';
import { createComputerTools } from '../src/mastra/computer-tools.js';
import { z } from 'zod';
import { ALL_COMPUTER_TOOLS, computerArgsSchemas } from '../src/app/shared/computer.js';

describe('isUiOnlyRequest: a request about the screen and the browser needs no terminal and no admin tools', () => {
  it('opening, clicking and watching are interface requests', () => {
    for (const t of ['открой в ютубе вертечи канал и включи любое его видео', 'кликни на любое', 'открой аурограм разверни', 'нажми на кнопку настройки', 'прокрути страницу вниз']) expect(isUiOnlyRequest(t), t).toBe(true);
  });
  it('anything that sounds like a command, a script, a program or the system keeps every tool', () => {
    for (const t of ['открой терминал и запусти npm install', 'установи python и открой его', 'выполни команду в powershell', 'удали папку и открой диск', 'дай админ права и открой реестр', 'привет', 'что на экране']) expect(isUiOnlyRequest(t), t).toBe(false);
  });
  it('the power tools are the terminal, admin, delegation and routines', () => {
    for (const t of ['shell_run', 'admin_run', 'claude_code_run', 'model_delegate', 'kill_process']) expect(POWER_TOOLS.has(t), t).toBe(true);
    for (const t of ['mouse_click', 'click_text', 'screen_read', 'open_app', 'open_url', 'key_press', 'type_text', 'focus_window']) expect(POWER_TOOLS.has(t), t).toBe(false);
  });
});

describe('the descriptions of the computer tools are short', () => {
  it('none is longer than 300 characters, and the whole set is smaller than before', () => {
    const tools = createComputerTools({ bridge: { call: async () => ({ ok: true, text: '' }) } as never }) as unknown as Record<string, { description?: string }>;
    const lengths = ALL_COMPUTER_TOOLS.map((n) => (tools[n]?.description ?? '').length);
    expect(Math.max(...lengths)).toBeLessThanOrEqual(300);
    expect(lengths.reduce((a, b) => a + b, 0)).toBeLessThan(5600);
  });

  it('an interface request leaves out the power tools: the part of the text that goes to the model shrinks by a quarter or more', () => {
    const tools = createComputerTools({ bridge: { call: async () => ({ ok: true, text: '' }) } as never }) as unknown as Record<string, { description?: string; inputSchema?: unknown }>;
    const size = (names: readonly string[]) => names.reduce((n, name) => n + (tools[name]?.description ?? '').length + JSON.stringify((computerArgsSchemas[name as keyof typeof computerArgsSchemas] as unknown as { toJSONSchema?: () => unknown }).toJSONSchema?.() ?? z.toJSONSchema(computerArgsSchemas[name as keyof typeof computerArgsSchemas] as never)).length, 0);
    const all = [...ALL_COMPUTER_TOOLS] as string[];
    const kept = all.filter((n) => !POWER_TOOLS.has(n));
    expect(size(kept) / size(all)).toBeLessThan(0.75);
  });
});

describe('a request that is too large for the limit of a provider', () => {
  it('Groq answers 413 "Request too large ... tokens per minute": a rate limit, the next model may answer', () => {
    const d = classifyError({ status: 413, message: 'Request too large for model openai/gpt-oss-120b service tier on_demand on tokens per minute (TPM): Limit 8000, Requested 8840' });
    expect(d.kind).toBe('rate_limit');
    expect(d.action).toBe('next_model');
    expect(d.cooldownMs).toBeGreaterThan(0);
  });
  it('the same words without a status are recognised too, other errors keep their kind', () => {
    expect(classifyError({ message: 'Request too large for model x on tokens per minute (TPM)' }).kind).toBe('rate_limit');
    expect(classifyError({ status: 500, message: 'oops' }).kind).toBe('server_error');
    expect(classifyError({ message: 'something else' }).kind).toBe('unknown');
  });
});
