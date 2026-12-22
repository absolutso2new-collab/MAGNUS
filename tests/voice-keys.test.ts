import { describe, expect, it, vi } from 'vitest';
import { createVoiceKeysService } from '../src/app/main/voice-keys.js';
import type { KeyStore } from '../src/security/key-store.js';

const memStore = (init: Record<string, string> = {}, readOnly = false): KeyStore & { data: Map<string, string> } => {
  const data = new Map(Object.entries(init));
  return {
    data,
    get: (n) => data.get(n),
    set: (n, v) => {
      if (readOnly) throw new Error('read-only');
      data.set(n, v);
    },
    delete: (n) => void data.delete(n),
  };
};

function make(o: { env?: Record<string, string>; ring?: Record<string, string>; failRing?: boolean } = {}) {
  const env = memStore(o.env, true);
  const ring = memStore(o.ring);
  if (o.failRing) ring.set = () => { throw new Error('boom'); };
  const log: Array<{ tool: string; args: unknown; result: string; decision: string }> = [];
  const scrubbed: string[][] = [];
  const changed = vi.fn();
  const svc = createVoiceKeysService({ env, keyring: ring, actionLog: { append: (e) => log.push(e as never) }, scrub: (x) => void scrubbed.push([...x]), onChange: changed });
  return { svc, ring, log, scrubbed, changed };
}
const KEY = 'sk-test-VOICE-0123456789';

describe('keys of the voice services', () => {
  it('nothing is set at first; set / replace / remove show only "set or not" and the source, never the value', () => {
    const m = make();
    expect(m.svc.status()).toEqual({ openai: { set: false, source: 'none' }, elevenlabs: { set: false, source: 'none' }, yandex: { set: false, source: 'none' } });
    m.svc.set('openai', KEY);
    expect(m.svc.status().openai).toEqual({ set: true, source: 'keyring' });
    expect(JSON.stringify(m.svc.status())).not.toContain(KEY);
    expect(m.svc.get('openai')).toBe(KEY);
    m.svc.set('openai', 'sk-another-0123456789');
    expect(m.svc.get('openai')).toBe('sk-another-0123456789');
    m.svc.remove('openai');
    expect(m.svc.status().openai.set).toBe(false);
    expect(m.changed).toHaveBeenCalledTimes(3);
  });
  it('the key goes to the scrub list BEFORE it is written (also the old one on replace)', () => {
    const m = make({ ring: { MAGNUS_VOICE_OPENAI_KEY: 'old-key-0123456789' } });
    m.svc.set('openai', KEY);
    expect(m.scrubbed[0]).toEqual(expect.arrayContaining([KEY, 'old-key-0123456789']));
  });
  it('the journal has the service and the result, no value', () => {
    const m = make();
    m.svc.set('yandex', KEY);
    m.svc.remove('yandex');
    expect(m.log.map((l) => [l.tool, l.result])).toEqual([['setting:voice_key_yandex', 'changed'], ['setting:voice_key_yandex', 'deleted']]);
    expect(JSON.stringify(m.log)).not.toContain(KEY);
  });
  it('bad values are refused with a message that has no part of the value', () => {
    const m = make();
    for (const bad of ['', 'short', 'has space in the key 123', 'line\nbreak-0123456789', 'x'.repeat(2001)]) {
      expect(() => m.svc.set('openai', bad)).toThrow();
      try {
        m.svc.set('openai', bad);
      } catch (e) {
        expect((e as Error).message).not.toContain(bad.trim() || 'zzz');
      }
    }
    expect(m.svc.status().openai.set).toBe(false);
    expect(m.log.every((l) => l.decision === 'denied')).toBe(true);
  });
  it('an unknown service is refused', () => {
    expect(() => make().svc.set('gemini' as never, KEY)).toThrow();
  });
  it('the environment wins and can not be changed from here', () => {
    const m = make({ env: { MAGNUS_VOICE_ELEVENLABS_KEY: 'env-key-0123456789' } });
    expect(m.svc.status().elevenlabs).toEqual({ set: true, source: 'env' });
    expect(() => m.svc.set('elevenlabs', KEY)).toThrow(/переменн/);
    expect(() => m.svc.remove('elevenlabs')).toThrow();
    expect(m.svc.get('elevenlabs')).toBe('env-key-0123456789');
  });
  it('a failing keyring gives a plain message, not the backend text', () => {
    const m = make({ failRing: true });
    expect(() => m.svc.set('openai', KEY)).toThrow(/Связка ключей/);
    expect(m.svc.status().openai.set).toBe(false);
  });
  it('removing something that is not set is refused', () => {
    expect(() => make().svc.remove('openai')).toThrow(/Нечего удалять/);
  });
});
