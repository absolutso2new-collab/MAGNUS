import { createSegmenter, thresholdFor } from '../shared/voice-segmenter.js';

interface TrackLike {
  stop(): void;
}
interface ProcessorLike {
  connect(to: unknown): unknown;
  disconnect(): void;
  onaudioprocess: ((e: { inputBuffer: { getChannelData(channel: number): Float32Array } }) => void) | null | undefined;
}
interface ContextLike {
  sampleRate: number;
  destination: unknown;
  createMediaStreamSource(stream: unknown): { connect(to: unknown): unknown; disconnect(): void };
  createScriptProcessor(bufferSize: number, inputs: number, outputs: number): ProcessorLike;
  close(): Promise<unknown>;
}
export interface MicDeps {
  mediaDevices: { getUserMedia(constraints: { audio: Record<string, unknown> }): Promise<{ getTracks(): TrackLike[] }> };
  createAudioContext(): ContextLike;
}

export interface MicOptions {
  /** Sensitivity 1..5, read at every frame (a change in the settings applies at once). */
  sensitivity: () => number;
  /** The pause (ms) that ends a phrase, read at every frame ("Быстрый ответ" 450, "Надёжный" 700). */
  endSilenceMs?: () => number;
  /** Headphones: the owner may talk over Magnus. */
  headphones: () => boolean;
  /** Sound from Magnus is playing now. */
  isPlaying: () => boolean;
  /** A finished utterance. `probe`: recorded while Magnus speaks (only the word "стоп" is taken from it). */
  onUtterance: (pcm: Uint8Array, probe: boolean) => void;
  /** A recording started or ended ("Слышу"). */
  onHearing?: (hearing: boolean) => void;
  /** Headphones mode: the owner started to speak over Magnus. */
  onBargeIn?: () => void;
}

/** While Magnus speaks (no headphones) only a clearly louder, short utterance counts, and only for the word "стоп". */
const PROBE_FACTOR = 2.5;
const PROBE_MAX_MS = 2000;

/**
 * Takes the microphone and cuts what it hears into utterances (loudness only, in this window; nothing is recognised here and nothing
 * leaves the window except finished utterances, which the caller hands to main). Audio only, never video. Echo cancellation and noise
 * suppression are on, automatic gain is off (it would lift the room noise over the threshold).
 * `stop` releases everything (tracks, nodes, context) and is safe to call twice.
 */
export async function startMicCapture(deps: MicDeps, o: MicOptions): Promise<{ stop(): void }> {
  const stream = await deps.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: false } });
  let ctx: ContextLike;
  try {
    ctx = deps.createAudioContext();
  } catch (e) {
    for (const t of stream.getTracks()) t.stop();
    throw e;
  }
  const source = ctx.createMediaStreamSource(stream);
  const proc = ctx.createScriptProcessor(2048, 1, 1);
  const normal = createSegmenter();
  const probe = createSegmenter({ maxMs: PROBE_MAX_MS, endSilenceMs: 450 });
  let stopped = false;
  let hearing = false;
  let wasPlaying = false;
  const setHearing = (v: boolean) => {
    if (v !== hearing) {
      hearing = v;
      o.onHearing?.(v);
    }
  };
  proc.onaudioprocess = (e) => {
    if (stopped) return;
    const base = thresholdFor(o.sensitivity());
    normal.setThreshold(base);
    probe.setThreshold(base * PROBE_FACTOR);
    if (o.endSilenceMs) normal.setEndSilence(o.endSilenceMs());
    const playing = o.isPlaying();
    if (playing !== wasPlaying) {
      wasPlaying = playing;
      probe.reset();
      if (!o.headphones()) normal.reset(); // with headphones the start of a word that cut Magnus off is kept
      setHearing(false);
    }
    const frame = new Float32Array(e.inputBuffer.getChannelData(0)); // the browser reuses its buffer
    if (playing && !o.headphones()) {
      const utterance = probe.feed(frame, ctx.sampleRate);
      if (utterance) o.onUtterance(utterance, true);
      return;
    }
    const utterance = normal.feed(frame, ctx.sampleRate);
    if (playing && normal.active) o.onBargeIn?.();
    setHearing(normal.active && !playing);
    if (utterance) o.onUtterance(utterance, false);
  };
  source.connect(proc);
  proc.connect(ctx.destination); // the processor only runs while connected; it writes no output, so nothing is played
  return {
    stop() {
      if (stopped) return;
      stopped = true;
      proc.onaudioprocess = undefined;
      try {
        proc.disconnect();
        source.disconnect();
      } catch {
        // already disconnected
      }
      for (const t of stream.getTracks()) t.stop();
      void ctx.close().catch(() => undefined);
      setHearing(false);
    },
  };
}

/** The real browser objects. */
export function browserMicDeps(): MicDeps {
  return {
    mediaDevices: navigator.mediaDevices as unknown as MicDeps['mediaDevices'],
    createAudioContext: () => new AudioContext() as unknown as ContextLike,
  };
}

/** A plain-words reason for a microphone that did not start (no internals). */
export function micErrorText(e: unknown): string {
  const name = typeof e === 'object' && e !== null && 'name' in e ? String((e as { name: unknown }).name) : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'Нет доступа к микрофону. Проверьте в параметрах Windows: Конфиденциальность → Микрофон → разрешить классическим приложениям.';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'Микрофон не найден.';
  return 'Не удалось включить микрофон.';
}
