import { describe, expect, it } from 'vitest';
import { cleanTranscript, encodeWav, MAX_UTTERANCE_BYTES, validPcm } from '../src/app/shared/voice-pcm.js';

describe('encodeWav', () => {
  it('writes a 16 kHz mono 16-bit PCM header and the samples after it', () => {
    const pcm = Uint8Array.from([1, 0, 2, 0, 3, 0]);
    const wav = encodeWav(pcm);
    const v = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
    expect(String.fromCharCode(...wav.slice(0, 4))).toBe('RIFF');
    expect(String.fromCharCode(...wav.slice(8, 12))).toBe('WAVE');
    expect(v.getUint32(4, true)).toBe(36 + pcm.length);
    expect(v.getUint16(20, true)).toBe(1); // PCM
    expect(v.getUint16(22, true)).toBe(1); // mono
    expect(v.getUint32(24, true)).toBe(16000);
    expect(v.getUint32(28, true)).toBe(32000);
    expect(v.getUint16(34, true)).toBe(16);
    expect(String.fromCharCode(...wav.slice(36, 40))).toBe('data');
    expect(v.getUint32(40, true)).toBe(pcm.length);
    expect([...wav.slice(44)]).toEqual([...pcm]);
  });
});

describe('validPcm', () => {
  it('accepts a non-empty even-length byte array up to the limit', () => {
    expect(validPcm(new Uint8Array(2))).toBe(true);
    expect(validPcm(new Uint8Array(MAX_UTTERANCE_BYTES))).toBe(true);
  });
  it('refuses empty, odd, too long and non-byte values', () => {
    expect(validPcm(new Uint8Array(0))).toBe(false);
    expect(validPcm(new Uint8Array(3))).toBe(false);
    expect(validPcm(new Uint8Array(MAX_UTTERANCE_BYTES + 2))).toBe(false);
    for (const v of ['x', 5, null, undefined, [1, 2], {}, new Int16Array(2)]) expect(validPcm(v)).toBe(false);
  });
});

describe('cleanTranscript', () => {
  it('joins the lines and trims', () => {
    expect(cleanTranscript('  Привет, Магнус \n открой папку \n')).toBe('Привет, Магнус открой папку');
  });
  it('drops non-speech marks of the recogniser', () => {
    expect(cleanTranscript('[BLANK_AUDIO]')).toBe('');
    expect(cleanTranscript('[Музыка]\n(аплодисменты)\n*кашель*\nпривет, Магнус')).toBe('привет, Магнус');
  });
  it('drops the log lines of the program (they go to stderr, but a stray one must not become a command)', () => {
    expect(cleanTranscript('whisper_init_from_file: loading model\nпривет')).toBe('привет');
  });
  it('cuts a transcript that is too long and removes control characters', () => {
    expect(cleanTranscript('a'.repeat(5000)).length).toBeLessThanOrEqual(2000);
    expect(cleanTranscript('при\u0000вет‮')).toBe('привет');
  });
});
