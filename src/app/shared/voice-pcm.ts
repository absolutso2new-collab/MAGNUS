/** Audio format of one utterance: 16 kHz, mono, 16-bit little-endian PCM (what the local recogniser wants). */
export const SAMPLE_RATE = 16000;
/** 30 seconds: one utterance is cut by the window long before this; main refuses anything bigger. */
export const MAX_UTTERANCE_BYTES = SAMPLE_RATE * 2 * 30;
const MAX_TRANSCRIPT_CHARS = 2000;

/** true for a non-empty Uint8Array of even length, not longer than the limit (a Buffer is a Uint8Array too). */
export function validPcm(value: unknown): value is Uint8Array {
  return value instanceof Uint8Array && value.length > 0 && value.length % 2 === 0 && value.length <= MAX_UTTERANCE_BYTES;
}

/** A WAV file (44-byte header + the samples). */
export function encodeWav(pcm: Uint8Array): Uint8Array {
  const out = new Uint8Array(44 + pcm.length);
  const v = new DataView(out.buffer);
  const tag = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) out[offset + i] = s.charCodeAt(i);
  };
  tag(0, 'RIFF');
  v.setUint32(4, 36 + pcm.length, true);
  tag(8, 'WAVE');
  tag(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, SAMPLE_RATE, true);
  v.setUint32(28, SAMPLE_RATE * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  tag(36, 'data');
  v.setUint32(40, pcm.length, true);
  out.set(pcm, 44);
  return out;
}

const NON_SPEECH = /^(\[[^\]]*\]|\([^)]*\)|\*[^*]*\*)$/;
const PROGRAM_LOG = /^(whisper_|ggml_|system_info|main:|output_)/i;
// control, format (zero-width, BiDi), line and paragraph separators; real line breaks are kept to split the lines first
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

/** The text of the recogniser's answer: lines joined, non-speech marks and program log lines dropped, control characters removed, cut to a limit. */
export function cleanTranscript(stdout: string): string {
  const lines = stdout
    .split(/\r?\n/)
    .map((l) => l.replace(INVISIBLE, '').trim())
    .filter((l) => l !== '' && !NON_SPEECH.test(l) && !PROGRAM_LOG.test(l));
  return lines.join(' ').replace(/\s+/g, ' ').trim().slice(0, MAX_TRANSCRIPT_CHARS);
}
