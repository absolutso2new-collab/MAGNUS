import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config/providers.js';
import { createAccessService } from '../src/app/main/access-service.js';
import { createAutostartService } from '../src/app/main/autostart-service.js';
import { createLocalModelService } from '../src/app/main/local-model-service.js';
import { createAutomatService } from '../src/app/main/computer/automat-service.js';
import { isComputerRequest } from '../src/app/main/computer/preview.js';
import { ALL_COMPUTER_TOOLS, AUTOMAT_CONSENT_TEXT, DEFAULT_AUTOMAT_SETTINGS } from '../src/app/shared/computer.js';
import { DEFAULT_VOICE_SETTINGS } from '../src/app/shared/voice.js';
import { LEVEL3_CONSENT_TEXT } from '../src/app/shared/access.js';
import { WELCOME_STEPS } from '../src/app/renderer/welcome.js';
import { scanText } from '../scripts/scan-package/rules.mjs';
import { makeTmpProject } from './helpers.js';

// R1, R4, R7: a fresh install has no keys, no proxy, no model, the low level, no "Автомат", no voice, no autostart;
// and every function is still in the build and is turned on through its consent window.

const read = (f: string) => readFileSync(f, 'utf8');

describe('R1: nothing of the owner in the configuration of the build', () => {
  const FILES = ['package.json', 'electron-builder.json', 'electron-builder.machine.json', 'src/config/providers.ts', 'src/config/provider-presets.ts', 'src/config/root.ts', 'src/config/env-flags.ts', 'src/app/main/child-env.ts', 'src/core/proxy.ts', 'src/core/proxy-fetch.ts', 'src/app/main/connections-service.ts', 'src/app/main/secrets.ts'];

  it('no address with a login and a password and no key in these files', () => {
    for (const f of FILES) expect(scanText(f, read(f), { terms: [], strict: true }), f).toEqual([]);
  });
  it('no address of a proxy: no IPv4 address except the loopback one, no value for MAGNUS_GEMINI_PROXY', () => {
    for (const f of FILES) {
      const text = read(f);
      const ips = [...text.matchAll(/(?<![\d.])(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?![\d.])/g)].map((m) => m[0]).filter((ip) => !/^(127\.|0\.0\.0\.0$)/.test(ip));
      expect(ips, f).toEqual([]);
      expect(text, f).not.toMatch(/MAGNUS_GEMINI_PROXY\s*[:=]\s*['"][^'"]+['"]/);
    }
  });
  it('the author and the copyright of the build are neutral', () => {
    expect(JSON.parse(read('package.json')).author).toBe('M.A.G.N.U.S');
    expect(JSON.parse(read('electron-builder.json')).copyright).toBe('M.A.G.N.U.S');
  });
  it('the build takes only the built code and the assets, never data, logs or databases', () => {
    const files: string[] = JSON.parse(read('electron-builder.json')).files;
    expect(files.filter((f) => !f.startsWith('!'))).toEqual(['out/**/*', 'assets/**/*', 'package.json']);
    for (const bad of ['**/.env', '**/*.db', '**/*.key', '**/*.pem', '**/.git/**', '**/docs/**', '**/tests/**']) expect(files, bad).toContain(`!${bad}`);
  });
  it('the installer registers no autostart, no service and no scheduled task: no custom installer script', () => {
    const b = JSON.parse(read('electron-builder.json'));
    expect(b.nsis.script).toBeUndefined();
    expect(b.nsis.include).toBeUndefined();
    expect(b.nsis.oneClick).toBe(true);
    expect(b.nsis.perMachine).toBe(false);
    expect(b.nsis.allowElevation).toBe(false);
    expect(b.win.requestedExecutionLevel).toBe('asInvoker');
    expect(b.publish).toBeNull();
  });
});

describe('R1: a fresh profile has no keys and no model', () => {
  it('with no keys and no model chosen, nothing is connected: no cloud provider, no local one', () => {
    const cfg = loadConfig({ OLLAMA_MODEL: '' }, 'C:\\proj');
    expect(cfg.providers).toEqual([]);
    expect(cfg.skipped.map((s) => `${s.id}:${s.reason}`)).toEqual(expect.arrayContaining(['gemini:no GEMINI_API_KEY', 'groq:no GROQ_API_KEY', 'ollama:no OLLAMA_MODEL']));
    expect(cfg.secrets).toEqual([]);
  });
  it('the local model service gives the agent an EMPTY model until the owner chooses one', async () => {
    const store = new Map<string, string>();
    const svc = createLocalModelService({ settings: { getRaw: async (k) => store.get(k), setRaw: async (k, v) => void store.set(k, v) }, actionLog: { append: vi.fn() }, host: 'http://127.0.0.1:11434', defaultModel: '', isStopped: () => false });
    await svc.load();
    expect(svc.env()).toEqual({ OLLAMA_MODEL: '' });
    expect((await svc.state()).current).toBe('');
  });
  it('main gives the local service no default model of its own', () => {
    const src = read('src/app/main/index.ts');
    expect(src).toContain("defaultModel: pickConfigEnv(process.env)['OLLAMA_MODEL'] ?? '',");
  });
  it('an empty model with a key for Groq: Groq answers, the local model stays out', () => {
    const cfg = loadConfig({ OLLAMA_MODEL: '', GROQ_API_KEY: 'gsk_' + 'TESTTESTTESTTESTTESTTEST' }, 'C:\\proj');
    expect(cfg.providers.map((p) => p.id)).toEqual(['groq']);
  });
});

describe('R4: safe defaults', () => {
  it('the access level is 1, and no agent program is thought to be running', async () => {
    const p = makeTmpProject();
    const stored = new Map<string, string>();
    const svc = createAccessService({
      store: { getRaw: async (k) => stored.get(k), setRaw: async (k, v) => void stored.set(k, v) },
      actionLog: { append: () => undefined },
      zones: () => ({ sandbox: p.sandbox, protectedPaths: [join(p.root, 'data')], systemDirs: [join(p.root, 'fakewin')] }),
      profileDir: join(p.root, 'profile', 'user'),
      isStopped: () => false,
      now: () => 1_000_000,
      onChange: () => undefined,
      log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });
    await svc.load();
    expect(svc.state().level).toBe(1);
    expect(svc.agentMayRun()).toBe(false);
    p.cleanup();
  });
  it('"Автомат" is off: no session, and the dangerous categories ask', () => {
    expect(DEFAULT_AUTOMAT_SETTINGS.noAsk).toEqual([]);
    const a = createAutomatService({ store: { getRaw: async () => undefined, setRaw: async () => undefined }, actionLog: { append: vi.fn() }, askOwner: async () => 'decline', now: () => 0, hasLevel3: () => false, onEnd: vi.fn(), onChange: vi.fn(), isStopped: () => false } as never);
    expect(a.active()).toBe(false);
  });
  it('the voice does not speak by default', () => {
    expect(DEFAULT_VOICE_SETTINGS.speakAnswers).toBe(false);
  });
  it('the microphone listens only on the tab "Чат"', () => {
    expect(read('src/app/renderer/App.tsx')).toContain("useVoice(bridge, chat.state, undefined, screen === 'chat')");
  });
  it('no start with Windows by default', () => {
    const app = { getLoginItemSettings: () => ({ openAtLogin: false }), setLoginItemSettings: vi.fn() };
    const svc = createAutostartService({ app, packaged: true, actionLog: { append: vi.fn() }, isStopped: () => false, exePath: 'C:\\m\\Magnus.exe' });
    expect(svc.state()).toEqual({ available: true, enabled: false });
    expect(app.setLoginItemSettings).not.toHaveBeenCalled();
  });
  it('the greeting is shown once and tells how to turn level 3 and "Автомат" on and how to stop', () => {
    const last = WELCOME_STEPS.at(-1)!.lines.join(' ');
    expect(last).toContain('Сейчас включён низкий уровень доступа: Магнус работает только в безопасной папке и спрашивает разрешение на действия.');
    expect(last).toContain('Хотите, чтобы он сам делал задачи на вашем компьютере (терминал, файлы, программы, управление мышью и клавиатурой)?');
    expect(last).toContain('Настройках → Безопасность');
    expect(last).toContain('вкладке «Автомат»');
    expect(last).toContain('Магнус получает доступ ко всему компьютеру и действует от вашего имени');
    expect(last).toContain('Ctrl+Alt+Shift+K');
  });
  it('the consent texts list the risks', () => {
    for (const t of [LEVEL3_CONSENT_TEXT, AUTOMAT_CONSENT_TEXT]) {
      expect(t).toMatch(/облачным моделям/);
      expect(t).toMatch(/ошибаться/);
    }
    expect(AUTOMAT_CONSENT_TEXT).toMatch(/мышь и клавиатура/);
  });
});

describe('R7: every function is in the build and goes through a window of consent', () => {
  it('the tools of level 3, the screen, the input and the administrator are all there', () => {
    for (const t of ['shell_run', 'claude_code_run', 'launch_app', 'admin_run', 'admin_restart', 'mouse_click', 'type_text', 'hotkey', 'screen_capture', 'ui_invoke']) expect(ALL_COMPUTER_TOOLS, t).toContain(t);
  });
  it('"Автомат" and the restart as administrator ask the owner in the approval window', () => {
    expect(isComputerRequest('automat_enable')).toBe(true);
    expect(isComputerRequest('automat_restart')).toBe(true);
    expect(read('src/app/main/computer/automat-service.ts')).toContain("deps.askOwner({ tool: 'automat_enable'");
  });
  it('level 3 is turned on in two steps in its own window (request, then the click), and nowhere else', () => {
    const svc = read('src/app/main/access-service.ts');
    expect(svc).toContain('async requestEnable(');
    expect(svc).toContain('async confirmEnable(');
    expect(read('src/app/main/access-ipc.ts')).toContain('CH.accessConfirm');
  });
  it('the input helper of the screen is in the build', () => {
    expect(read('src/app/main/screen/helper-script.ts')).toContain('SendInput');
  });
});
