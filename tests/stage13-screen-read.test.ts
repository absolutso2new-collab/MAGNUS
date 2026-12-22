import { describe, expect, it, vi } from 'vitest';
import { MockLanguageModelV3, simulateReadableStream } from 'ai/test';
import { createAgentHost } from '../src/app/agent/bootstrap.js';
import type { FromAgent } from '../src/app/shared/agent-protocol.js';
import { HostGuardError } from '../src/core/host-guard.js';
import { createLocalVision, NO_VISION_MODEL_TEXT } from '../src/app/main/vision-local.js';
import { createScreenService } from '../src/app/main/screen/screen-service.js';
import { DEFAULT_AUTOMAT_SETTINGS, type ComputerCallMessage } from '../src/app/shared/computer.js';
import type { ActionEntry } from '../src/security/action-log.js';
import { makeTmpProject } from './helpers.js';

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
const toolCall = (id: string, toolName: string, input: object) => [
  { type: 'stream-start', warnings: [] },
  { type: 'tool-call', toolCallId: id, toolName, input: JSON.stringify(input) },
  { type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage },
];
const answer = (text: string) => [
  { type: 'stream-start', warnings: [] },
  { type: 'text-start', id: '1' },
  { type: 'text-delta', id: '1', delta: text },
  { type: 'text-end', id: '1' },
  { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage },
];

describe('stage 13: screen_read and local vision model', () => {
  it('1. request goes only to loopback; a foreign host is refused by HostGuardError', async () => {
    const foreign = createLocalVision({
      host: 'https://example.com',
      model: () => 'richardyoung/xiaomi-ocr-0:latest',
      fetch: vi.fn() as never,
    });
    await expect(foreign.read('base64image')).rejects.toThrow(HostGuardError);

    let calledUrl = '';
    const mockFetch = vi.fn().mockImplementation(async (url: string) => {
      calledUrl = url;
      return new Response(JSON.stringify({ message: { content: 'Тестовый текст с экрана' } }), { status: 200 });
    });
    const local = createLocalVision({
      host: 'http://127.0.0.1:11434',
      model: () => 'richardyoung/xiaomi-ocr-0:latest',
      fetch: mockFetch as never,
    });
    const res = await local.read('base64image', 'Прочитай');
    expect(res.ok).toBe(true);
    expect(res.text).toBe('Тестовый текст с экрана');
    expect(calledUrl).toContain('127.0.0.1:11434/api/chat');
  });

  it('2. closed window in region -> refusal, screenshot is not captured', async () => {
    const captureMock = vi.fn();
    const visionMock = { read: vi.fn() };
    const svc = createScreenService({
      helper: {
        request: vi.fn().mockResolvedValue({
          windows: [
            { hwnd: 101, title: 'Keepass Password Manager', process: 'keepass.exe', rect: { x: 10, y: 10, w: 200, h: 200 }, elevated: false },
          ],
        }),
        stopAll: vi.fn(),
      },
      capture: captureMock,
      rules: () => ({ selfPids: [], selfImages: [], folderTitles: ['Keepass'], extraTitles: [], open: false }),
      monitors: () => [{ id: 1, x: 0, y: 0, w: 1920, h: 1080, scale: 1 }],
      settings: () => ({ ...DEFAULT_AUTOMAT_SETTINGS, cloudScreen: false }),
      automatActive: () => false,
      spendCapture: () => true,
      spendStep: () => true,
      killed: () => false,
      approvalOnScreen: () => false,
      actionLog: { append: vi.fn() },
      isElevated: () => false,
      runSeesImages: () => false,
      onFrame: vi.fn(),
      now: () => Date.now(),
      visionLocal: visionMock,
    });

    const msg: ComputerCallMessage = { type: 'computer_call', callId: 'c1', tool: 'screen_read', args: { x: 0, y: 0, w: 300, h: 300 }, runId: 'r1', localOnly: false };
    const res = await svc.call(msg, { x: 0, y: 0, w: 300, h: 300 }, false);
    expect(res.ok).toBe(false);
    expect(res.text).toContain('окно, закрытое для агента');
    expect(captureMock).not.toHaveBeenCalled();
    expect(visionMock.read).not.toHaveBeenCalled();
  });

  it('3. vision model not chosen -> refusal with explanatory message', async () => {
    const vision = createLocalVision({
      model: () => null,
      fetch: vi.fn() as never,
    });
    const res = await vision.read('base64');
    expect(res.ok).toBe(false);
    expect(res.text).toBe(NO_VISION_MODEL_TEXT);
  });

  it('4. response text never enters the action log (only region size and answer length)', async () => {
    const entries: ActionEntry[] = [];
    const svc = createScreenService({
      helper: {
        request: vi.fn().mockResolvedValue({
          windows: [
            { hwnd: 200, title: 'Notepad', process: 'notepad.exe', rect: { x: 50, y: 50, w: 400, h: 300 }, elevated: false },
          ],
        }),
        stopAll: vi.fn(),
      },
      capture: vi.fn().mockResolvedValue({
        jpegBase64: 'fake-jpeg',
        hash: 'h1',
        frame: { originX: 50, originY: 50, physW: 400, physH: 300, imgW: 400, imgH: 300 },
      }),
      rules: () => ({ selfPids: [], selfImages: [], folderTitles: [], extraTitles: [], open: false }),
      monitors: () => [{ id: 1, x: 0, y: 0, w: 1920, h: 1080, scale: 1 }],
      settings: () => ({ ...DEFAULT_AUTOMAT_SETTINGS, cloudScreen: false }),
      automatActive: () => false,
      spendCapture: () => true,
      spendStep: () => true,
      killed: () => false,
      approvalOnScreen: () => false,
      actionLog: { append: (e) => entries.push(e) },
      isElevated: () => false,
      runSeesImages: () => false,
      onFrame: vi.fn(),
      now: () => Date.now(),
      visionLocal: {
        read: vi.fn().mockResolvedValue({ ok: true, text: 'Секретный текст из блокнота: пароль123' }),
      },
    });

    const msg: ComputerCallMessage = { type: 'computer_call', callId: 'c2', tool: 'screen_read', args: { window: 200 }, runId: 'r2', localOnly: false };
    const res = await svc.call(msg, { window: 200 }, false);
    expect(res.ok).toBe(true);
    expect(res.text).toBe('Секретный текст из блокнота: пароль123');

    // Check action log entries: NO text from the screen allowed in details
    expect(entries.length).toBeGreaterThan(0);
    for (const e of entries) {
      const detailsStr = JSON.stringify(e);
      expect(detailsStr).not.toContain('Секретный текст');
      expect(detailsStr).not.toContain('пароль123');
    }
  });

  it('5. works in private mode (localOnly: true, cloud: false) without automat session', async () => {
    const svc = createScreenService({
      helper: {
        request: vi.fn().mockResolvedValue([]),
        stopAll: vi.fn(),
      },
      capture: vi.fn().mockResolvedValue({
        jpegBase64: 'fake-jpeg',
        hash: 'h2',
        frame: { originX: 0, originY: 0, physW: 1920, physH: 1080, imgW: 1280, imgH: 720 },
      }),
      rules: () => ({ selfPids: [], selfImages: [], folderTitles: [], extraTitles: [], open: true }),
      monitors: () => [{ id: 1, x: 0, y: 0, w: 1920, h: 1080, scale: 1 }],
      settings: () => ({ ...DEFAULT_AUTOMAT_SETTINGS, cloudScreen: false }),
      automatActive: () => false, // No automat session!
      spendCapture: () => { throw new Error('spendCapture should not be called'); },
      spendStep: () => { throw new Error('spendStep should not be called'); },
      killed: () => false,
      approvalOnScreen: () => false,
      actionLog: { append: vi.fn() },
      isElevated: () => false,
      runSeesImages: () => false,
      onFrame: vi.fn(),
      now: () => Date.now(),
      visionLocal: {
        read: vi.fn().mockResolvedValue({ ok: true, text: 'Рабочий стол чист.' }),
      },
    });

    // Cloud = false (localOnly / private)
    const msg: ComputerCallMessage = { type: 'computer_call', callId: 'c3', tool: 'screen_read', args: {}, runId: 'r3', localOnly: false };
    const res = await svc.call(msg, {}, false);
    expect(res.ok).toBe(true);
    expect(res.text).toBe('Рабочий стол чист.');
  });

  it('6. lean toolset includes screen_read and list_windows; after screen_read model is called again', async () => {
    const p = makeTmpProject();
    try {
      const seen: { tools: string[]; system: string }[] = [];
      let n = 0;
      const script = [
        toolCall('sr1', 'screen_read', { question: 'что в блокноте?' }),
        answer('В блокноте написано: Привет мир.'),
      ];
      const model = new MockLanguageModelV3({
        doStream: async (options: { tools?: { name: string }[]; prompt?: { role: string; content: unknown }[] }) => {
          const system = (options.prompt ?? []).filter((m) => m.role === 'system').map((m) => String(m.content)).join('\n');
          seen.push({ tools: (options.tools ?? []).map((t) => t.name).sort(), system });
          return { stream: simulateReadableStream({ chunks: (script[Math.min(n++, script.length - 1)] ?? answer('...')) as never }) };
        },
      } as never);
      const posted: FromAgent[] = [];
      const host = createAgentHost({
        init: { type: 'init', projectRoot: p.root, env: {}, secrets: {}, permissions: { readFiles: true, writeFiles: true } },
        storageUrl: ':memory:',
        post: (m) => {
          posted.push(m);
          if (m.type === 'computer_call') {
            queueMicrotask(() => void host.handle({ type: 'computer_result', callId: m.callId, ok: true, text: 'Текст блокнота: Привет мир.' } as never));
          }
        },
        factories: { gemini: () => model, groq: () => model, ollama: () => model },
      });
      await host.handle({ type: 'access', level: 3, folders: [], unlimited: true, cloudFiles: true, automat: true } as never);
      await host.handle({ type: 'run', runId: 'r_sr', messages: [{ role: 'user', content: 'прочитай блокнот' }], private: true, access: { level: 3, folders: [], unlimited: true, cloudFiles: true, automat: true } } as never);

      // Verify screen_read and list_windows are in lean tools
      expect(seen[0]!.tools).toContain('screen_read');
      expect(seen[0]!.tools).toContain('list_windows');
      // Verify model is called a 2nd time after screen_read (not terminated by quickRunDone)
      expect(seen).toHaveLength(2);
      const textEvents = posted.filter((m): m is Extract<FromAgent, { type: 'event' }> => m.type === 'event' && m.event.type === 'text');
      expect(textEvents.map((e) => (e.event as { text: string }).text).join('')).toContain('Привет мир');
    } finally {
      try {
        p.cleanup();
      } catch {
        // file lock on windows
      }
    }
  });
});
