import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildCsp } from '../src/app/main/csp.js';

// Voice stays inside the limits of the project: no network, no loosened CSP, no unverifiable "known" hashes, the launch guard untouched.

const NETWORK = /https?:\/\/|\bfetch\s*\(|XMLHttpRequest|WebSocket|net\.request|net\.fetch|node:https?|node:net|node:dgram|undici/;

describe('voice security audit', () => {
  it('CSP strictly preserves connect-src none without loosening', () => {
    const csp = buildCsp({ dev: false });
    expect(csp).toContain("connect-src 'none'");
    expect(csp).not.toContain('connect-src *');
    expect(csp).not.toContain("'unsafe-eval'");
    expect(csp).not.toContain("'wasm-unsafe-eval'");
    expect(csp).not.toContain("'unsafe-inline'");
  });

  const strip = (f: string) => readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

  it('the window and the shared voice code contain no network call or address (audio and text go out only through main)', () => {
    for (const f of [
      'src/app/shared/voice.ts',
      'src/app/shared/voice-pcm.ts',
      'src/app/shared/voice-segmenter.ts',
      'src/app/shared/voice-text.ts',
      'src/app/renderer/mic-capture.ts',
      'src/app/renderer/useVoice.ts',
      'src/app/renderer/voice-player.ts',
      'src/app/renderer/components/VoiceCard.tsx',
      'src/app/renderer/components/VoiceConsent.tsx',
      'src/app/renderer/components/VoiceIndicator.tsx',
    ]) expect(strip(f), f).not.toMatch(NETWORK);
  });

  it('in main the network is in exactly two voice files, each through the host guard with its one host', () => {
    for (const f of ['src/app/main/voice-service.ts', 'src/app/main/voice-guard.ts', 'src/app/main/voice-adapter.ts', 'src/app/main/voice-permission.ts']) expect(strip(f), f).not.toMatch(NETWORK);
    const stt = strip('src/app/main/voice-stt.ts');
    const tts = strip('src/app/main/voice-tts.ts');
    expect(stt).toContain("allowedHosts: ['api.groq.com']");
    expect(tts).toContain("allowedHosts: ['generativelanguage.googleapis.com']");
    for (const code of [stt, tts]) {
      expect(code).toContain('createHostGuardFetch');
      expect(code).not.toMatch(/XMLHttpRequest|WebSocket|net\.request|net\.fetch|node:https?|node:net|node:dgram|undici/);
      expect(code).not.toMatch(/(?<![\w.])fetch\s*\(/); // only the guarded one is called
      expect(code).not.toMatch(/writeFile|createWriteStream|appendFile/); // the audio and the text are not put on disk
      expect(code).not.toMatch(/actionLog|console\./); // nothing is logged here
    }
  });

  it('the Gemini routes file holds no fetch of its own: requests go only through the guarded fetch it is given, and nothing of the request or key is put in an error', () => {
    const code = strip('src/app/main/voice-gemini.ts');
    expect(code).not.toMatch(/(?<![\w.])fetch\s*\(/);
    expect(code).not.toMatch(/XMLHttpRequest|WebSocket|net\.request|net\.fetch|node:https?|undici|writeFile|actionLog|console\./);
    expect(code).toMatch(/split\(key\)/); // the key is cut out of the API message
    expect(code).not.toMatch(/\?key=/);
  });

  it('the keys are read at the moment of use and are never put in a URL', () => {
    expect(strip('src/app/main/voice-stt.ts')).not.toMatch(/\?key=|\$\{key\}`?\s*[,)]\s*{?\s*method/);
    expect(strip('src/app/main/voice-tts.ts')).not.toMatch(/\?key=/);
    expect(strip('src/app/main/index.ts')).toMatch(/const voiceKey = \(name: string\)/);
  });

  it('speech by the Windows voice uses only a local voice (filtered by localService)', () => {
    const src = readFileSync('src/app/renderer/voice-player.ts', 'utf8');
    expect(src).toMatch(/v\.localService/);
    expect(src).not.toMatch(/find\(\(v\) => v\.lang\.startsWith\('ru'\)\)/);
  });

  it('the microphone permission is the only exception and is installed after hardenSession', () => {
    const idx = readFileSync('src/app/main/index.ts', 'utf8');
    expect(idx.indexOf('installVoicePermissions(')).toBeGreaterThan(idx.indexOf('hardenSession(session.defaultSession)'));
    const nav = readFileSync('src/app/main/navigation.ts', 'utf8');
    expect(nav).toContain('callback(false)'); // the base rule is still "refuse everything"
  });

  it('the setup script downloads nothing and holds no hash of its own that nobody could check', () => {
    const ps = readFileSync('scripts/setup-voice.ps1', 'utf8');
    expect(ps).not.toMatch(/Invoke-WebRequest|Invoke-RestMethod|Start-BitsTransfer|DownloadFile|WebClient|curl|wget|https?:\/\//i);
    expect(ps).not.toMatch(/[0-9a-fA-F]{64}/);
    expect(ps).toMatch(/Get-FileHash/);
    expect(ps).toMatch(/-Algorithm SHA256/);
  });

  it('launch-guard is untouched and allows no extra switches', () => {
    const guardCode = readFileSync('src/app/main/launch-guard.ts', 'utf8');
    expect(guardCode).toContain('const ALLOWED_SWITCHES = new Set<string>();');
  });

  it('the voice command goes through the ordinary chat (approvals and kill switch apply), not around it', () => {
    const idx = readFileSync('src/app/main/index.ts', 'utf8');
    expect(idx).toMatch(/await chat\.send\(\{ text: cmd\.text, private: cmd\.private/);
  });
});

describe('voice services with their own key: the new surface', () => {
  const stripAll = (f: string) => readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

  it('the request builder holds no fetch, no log, no file write and no address of its own beyond the fixed host of the preset', () => {
    const code = stripAll('src/app/main/voice-cloud.ts');
    expect(code).not.toMatch(/(?<![\w.])fetch\s*\(/);
    expect(code).not.toMatch(/XMLHttpRequest|WebSocket|net\.request|net\.fetch|node:https?|undici|writeFile|createWriteStream|appendFile|actionLog|console\./);
    expect(code).not.toMatch(/\?key=|api_key=|apikey=/i);
    expect(code.match(/https?:\/\/(?!\$\{host\})/g)).toBeNull(); // every address is built on the host of the preset
  });

  it('every service has its own guard with its one host, and the hosts are exactly the list of the presets', async () => {
    const tts = stripAll('src/app/main/voice-tts.ts');
    const { VOICE_HOSTS } = await import('../src/app/shared/voice-providers.js');
    for (const host of VOICE_HOSTS) expect(tts, host).toContain(`allowedHosts: ['${host}']`);
    expect(tts.match(/allowedHosts:/g)).toHaveLength(VOICE_HOSTS.length);
  });

  it('the keys of these services are NOT among the secrets that travel to the agent process', async () => {
    const { SECRET_NAMES } = await import('../src/app/main/child-env.js');
    const { TTS_PROVIDERS } = await import('../src/app/shared/voice-providers.js');
    for (const id of ['openai', 'elevenlabs', 'yandex'] as const) expect(SECRET_NAMES).not.toContain(TTS_PROVIDERS[id].keyName);
  });

  it('the window code of the key fields: no network, no storage of the value, no inline style, no address', () => {
    for (const f of ['src/app/renderer/components/VoiceProviderBlock.tsx', 'src/app/renderer/components/SwitchRow.tsx', 'src/app/shared/voice-providers.ts']) {
      const code = stripAll(f);
      expect(code, f).not.toMatch(NETWORK);
      expect(code, f).not.toMatch(/localStorage|sessionStorage|indexedDB|document\.cookie/);
      expect(code, f).not.toMatch(/\bstyle=/);
    }
  });

  it('the journal is written without keys or text: the key service and the voice service log names and counts only', () => {
    const keys = stripAll('src/app/main/voice-keys.ts');
    expect(keys).toMatch(/args: \{\}/);
    expect(keys).not.toMatch(/console\./);
    const service = stripAll('src/app/main/voice-service.ts');
    expect(service).toMatch(/k === 'style' \|\| k === 'yandexFolder'/);
  });

  it('the CSP and the launch guard are as before', () => {
    expect(buildCsp({ dev: false })).toContain("connect-src 'none'");
    expect(readFileSync('src/app/main/launch-guard.ts', 'utf8')).toContain('const ALLOWED_SWITCHES = new Set<string>();');
  });

  it('the window never gets a key value: the preload only has set / remove / status calls', () => {
    const preload = stripAll('src/app/preload/index.ts');
    expect(preload).toMatch(/getVoiceKeys/);
    expect(preload).toMatch(/setVoiceKey/);
    expect(preload).toMatch(/removeVoiceKey/);
    const ipc = stripAll('src/app/main/ipc.ts');
    expect(ipc).toMatch(/k\.status\(\)/);
    expect(ipc).not.toMatch(/k\.get\(/);
  });
});
