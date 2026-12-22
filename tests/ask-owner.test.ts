import { describe, expect, it } from 'vitest';
import { createQuickActions, type QuickDeps } from '../src/app/main/computer/quick-actions.js';
import { ALL_COMPUTER_TOOLS, computerArgsSchemas, QUICK_TOOLS, type ComputerCallMessage } from '../src/app/shared/computer.js';
import { buildLeanPrompt, buildSystemPrompt } from '../src/mastra/system-prompt.js';

const MSG: ComputerCallMessage = { type: 'computer_call', callId: 'c1', runId: 'r1', tool: 'ask_owner' as never, args: {}, localOnly: true };

const quick = () =>
  createQuickActions({
    apps: () => [],
    rediscover: async () => undefined,
    spawn: () => 1,
    openExternal: async () => undefined,
    openPath: async () => '',
    pathAllowed: () => true,
    windows: async () => [],
    foreground: async () => undefined,
    input: async () => ({ ok: true, text: '' }),
    sleep: async () => undefined,
    now: () => 0,
    download: async () => ({ ok: true, text: '' }),
    winget: async () => ({ code: 0, output: '' }),
  } satisfies QuickDeps);

describe('ask_owner: up to five questions instead of a refusal', () => {
  it('is a quick tool with a checked schema: one to five short questions', () => {
    expect(QUICK_TOOLS).toContain('ask_owner');
    expect(ALL_COMPUTER_TOOLS).toContain('ask_owner');
    const s = computerArgsSchemas['ask_owner'] as { safeParse: (v: unknown) => { success: boolean } };
    expect(s.safeParse({ questions: ['Как записан контакт в Aurogram?'] }).success).toBe(true);
    expect(s.safeParse({ questions: ['один вопрос', 'два вопроса', 'три вопроса', 'четыре вопроса', 'пять вопросов'] }).success).toBe(true);
    expect(s.safeParse({ questions: ['один вопрос', 'два вопроса', 'три вопроса', 'четыре вопроса', 'пять вопросов', 'шесть вопросов'] }).success).toBe(false);
    expect(s.safeParse({ questions: [] }).success).toBe(false);
    expect(s.safeParse({ questions: ['ок'] }).success).toBe(false);
    expect(s.safeParse({ questions: ['x'.repeat(300)] }).success).toBe(false);
    expect(s.safeParse({}).success).toBe(false);
  });

  it('turns the questions into a numbered answer for the owner, and says how to make an answer stay', async () => {
    const r = await quick().call('ask_owner' as never, { questions: ['Как записан контакт «любимая» в Aurogram?', 'Какой текст отправить?'] }, MSG);
    expect(r.ok).toBe(true);
    expect(r.text).toContain('1. Как записан контакт «любимая» в Aurogram?');
    expect(r.text).toContain('2. Какой текст отправить?');
    expect(r.text).toMatch(/запомни:/);
  });

  it('both prompts tell the model to understand the task first, to ask at most five questions and never to say it has no access', () => {
    const lean = buildLeanPrompt({ models: [], memory: [] });
    expect(lean).toContain('ask_owner');
    expect(lean).toMatch(/at most 5|up to 5|five/i);
    const full = buildSystemPrompt({
      models: [],
      permissions: { readFiles: true, writeFiles: true },
      browser: false,
      limits: { pages: 5, pageChars: 1000 },
      access: { level: 3, folders: [], localOnly: true, automat: true } as never,
      computer: true,
      sandboxDir: 'C:\s',
      docsDir: 'C:\d',
      nowMs: 0,
      memory: [],
      mcp: { tools: [], notes: [] },
    } as never);
    expect(full).toContain('ask_owner');
    expect(full).toMatch(/never say that you have no access|never say you have no access/i);
  });
});
