import { lastCompactIndex, summaryForModel } from './compact.js';

export const FALLBACK_WINDOW = 20_480;
const CHARS_PER_TOKEN = 3;
const CONTEXT_MESSAGES = 10;
const CONTEXT_CHARS = 16_000;

const CLOUD_WINDOWS: Record<string, number> = {
  gemini: 1_000_000,
  groq: 128_000,
  deepseek: 64_000,
  openrouter: 128_000,
};

export function contextWindowOf(provider: string, localNumCtx: number): number {
  if (provider === 'ollama') return localNumCtx;
  return CLOUD_WINDOWS[provider] ?? localNumCtx;
}

export const estimateTokens = (text: string): number => Math.ceil(text.length / CHARS_PER_TOKEN);

export interface GaugeMessage {
  role: 'user' | 'assistant' | 'system';
  text: string;
  status: string;
}

export interface Gauge {
  window: number;
  used: number;
  percent: number;
  measured: boolean;
  parts: Array<{ id: 'dialog' | 'system' | 'free'; tokens: number }>;
}

/**
 * The size of the context as the owner sees it. `measured` is what the model reported for the last step (the real prompt:
 * system text, tools and dialog); the dialog part is our estimate of the messages that go with a request, the rest of
 * the measured size is the system text and the tools. Without a measurement only the dialog estimate is shown.
 */
export function buildGauge(input: { messages: readonly GaugeMessage[]; measured: { used: number; window: number } | null }): Gauge {
  const cut = lastCompactIndex(input.messages);
  const summary = cut >= 0 ? { role: 'user' as const, text: summaryForModel(input.messages[cut]!.text), status: 'ok' } : undefined;
  const after = cut >= 0 ? input.messages.slice(cut + 1) : input.messages;
  let sent: GaugeMessage[] = [...(summary ? [summary] : []), ...after.filter((m) => m.role !== 'system' && m.status === 'ok').slice(-CONTEXT_MESSAGES)];
  let chars = sent.reduce((n, m) => n + m.text.length, 0);
  while (sent.length > 0 && chars > CONTEXT_CHARS) {
    chars -= sent[0]!.text.length;
    sent = sent.slice(1);
  }
  while (sent[0]?.role === 'assistant') {
    chars -= sent[0].text.length;
    sent = sent.slice(1);
  }
  const estimate = estimateTokens('x'.repeat(Math.max(0, chars)));
  const window = input.measured?.window ?? FALLBACK_WINDOW;
  const used = input.measured ? input.measured.used : estimate;
  const dialog = Math.min(estimate, used);
  const system = Math.max(0, used - dialog);
  const free = Math.max(0, window - used);
  return {
    window,
    used,
    percent: Math.min(100, Math.round((used / window) * 100)),
    measured: input.measured !== null,
    parts: [
      { id: 'dialog', tokens: dialog },
      { id: 'system', tokens: system },
      { id: 'free', tokens: free },
    ],
  };
}
