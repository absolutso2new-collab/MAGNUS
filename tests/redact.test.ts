import { describe, expect, it } from 'vitest';
import { redact } from '../src/core/redact.js';

describe('redact', () => {
  it('removes known secret values anywhere in a string', () => {
    const out = redact('GET https://api.telegram.org/botSECRET123456/getMe failed', ['SECRET123456']);
    expect(out).not.toContain('SECRET123456');
  });

  it('removes key-looking patterns even when the value is unknown', () => {
    for (const s of ['AIzaSyA1234567890abcdefghijklmnopqrstuv', 'gsk_abcdefghijklmnopqrstuvwxyz0123', 'bot123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw']) {
      expect(redact(`error ${s} end`, [])).not.toContain(s);
    }
  });

  it('ignores empty or very short secrets (would mangle text)', () => {
    expect(redact('hello world', ['', 'a'])).toBe('hello world');
  });
});
