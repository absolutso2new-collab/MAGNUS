import { describe, expect, it, vi } from 'vitest';
import { installVoicePermissions } from '../src/app/main/voice-permission.js';

// hardenSession refuses every permission. The microphone is the one narrow exception: only the chat window of the app,
// only audio, only while the owner has the microphone on and nothing is stopped. Everything else stays refused.

const MAIN = { id: 'main' };
const ORIGIN = 'magnus://app';

function setup(opts: { listening?: boolean; stopped?: boolean } = {}) {
  let request!: (wc: unknown, perm: string, cb: (ok: boolean) => void, details: Record<string, unknown>) => void;
  let check!: (wc: unknown, perm: string, origin: string, details: Record<string, unknown>) => boolean;
  const session = {
    setPermissionRequestHandler: vi.fn((h: typeof request) => void (request = h)),
    setPermissionCheckHandler: vi.fn((h: typeof check) => void (check = h)),
  };
  installVoicePermissions(session as never, { origin: ORIGIN, mainContents: () => MAIN, isListening: () => opts.listening ?? true, isStopped: () => opts.stopped ?? false });
  const ask = (wc: unknown, perm: string, details: Record<string, unknown>) => {
    const cb = vi.fn();
    request(wc, perm, cb, details);
    return cb.mock.calls[0]![0] as boolean;
  };
  return { ask, check: (...a: Parameters<typeof check>) => check(...a) };
}

const audio = { mediaTypes: ['audio'], requestingUrl: 'magnus://app/index.html' };

describe('voice permissions', () => {
  it('allows audio capture for the chat window while the microphone is on', () => {
    const { ask, check } = setup();
    expect(ask(MAIN, 'media', audio)).toBe(true);
    expect(check(MAIN, 'media', ORIGIN, { mediaType: 'audio' })).toBe(true);
  });

  it('refuses video, and audio together with video', () => {
    const { ask, check } = setup();
    expect(ask(MAIN, 'media', { ...audio, mediaTypes: ['video'] })).toBe(false);
    expect(ask(MAIN, 'media', { ...audio, mediaTypes: ['audio', 'video'] })).toBe(false);
    expect(ask(MAIN, 'media', { ...audio, mediaTypes: [] })).toBe(false);
    expect(ask(MAIN, 'media', { requestingUrl: audio.requestingUrl })).toBe(false);
    expect(check(MAIN, 'media', ORIGIN, { mediaType: 'video' })).toBe(false);
    expect(check(MAIN, 'media', ORIGIN, { mediaType: 'unknown' })).toBe(false);
  });

  it('refuses every other permission', () => {
    const { ask, check } = setup();
    for (const p of ['geolocation', 'notifications', 'clipboard-read', 'display-capture', 'midi', 'openExternal', 'fullscreen', 'mediaKeySystem', 'pointerLock']) {
      expect(ask(MAIN, p, audio), p).toBe(false);
      expect(check(MAIN, p, ORIGIN, { mediaType: 'audio' }), p).toBe(false);
    }
  });

  it('refuses another window, a foreign page and a sub frame', () => {
    const { ask, check } = setup();
    expect(ask({ id: 'approval' }, 'media', audio)).toBe(false);
    expect(ask(MAIN, 'media', { ...audio, requestingUrl: 'https://evil.example/' })).toBe(false);
    expect(ask(MAIN, 'media', { ...audio, requestingUrl: 'magnus://app.evil/' })).toBe(false);
    expect(ask(MAIN, 'media', { ...audio, requestingUrl: undefined })).toBe(false);
    expect(check({ id: 'approval' }, 'media', ORIGIN, { mediaType: 'audio' })).toBe(false);
    expect(check(MAIN, 'media', 'https://evil.example', { mediaType: 'audio' })).toBe(false);
    expect(check(null, 'media', ORIGIN, { mediaType: 'audio' })).toBe(false);
  });

  it('refuses while the microphone is off', () => {
    const { ask, check } = setup({ listening: false });
    expect(ask(MAIN, 'media', audio)).toBe(false);
    expect(check(MAIN, 'media', ORIGIN, { mediaType: 'audio' })).toBe(false);
  });

  it('refuses while everything is stopped (kill switch)', () => {
    const { ask, check } = setup({ stopped: true });
    expect(ask(MAIN, 'media', audio)).toBe(false);
    expect(check(MAIN, 'media', ORIGIN, { mediaType: 'audio' })).toBe(false);
  });

  it('a throwing check is a refusal, not a pass', () => {
    const session = { setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn() };
    installVoicePermissions(session as never, { origin: ORIGIN, mainContents: () => { throw new Error('x'); }, isListening: () => true, isStopped: () => false });
    const cb = vi.fn();
    (session.setPermissionRequestHandler.mock.calls[0]![0] as any)(MAIN, 'media', cb, audio);
    expect(cb).toHaveBeenCalledWith(false);
    expect((session.setPermissionCheckHandler.mock.calls[0]![0] as any)(MAIN, 'media', ORIGIN, { mediaType: 'audio' })).toBe(false);
  });
});
