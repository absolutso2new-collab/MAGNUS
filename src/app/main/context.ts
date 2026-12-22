import type { ContextMessage } from '../shared/agent-protocol.js';
import { isCompactMarker, summaryForModel } from '../shared/compact.js';
import type { ChatMessage } from '../shared/chat.js';

export interface ContextOptions {
  /** The new request is private (it goes to the local model only). */
  private: boolean;
  /** How many past messages to keep (default 10). */
  limit?: number;
  /** Budget for the past messages in characters. */
  maxChars?: number;
}

/**
 * The messages sent to the model for a new request.
 *
 * Privacy rule: a request that may reach a cloud model never contains a private message or the answer
 * to it. This is decided here, in the main process, and the private text is never even passed to the
 * agent process. If a cloud request later falls back to Ollama it keeps this filtered context: it is
 * built once, so private text cannot leak into a cloud call by a change of route.
 * A private request goes to Ollama only, so it may see everything.
 *
 * After a compression (/compact or the automatic one) the chat still shows every message, but the model gets the last summary
 * first and only the messages that came after it.
 */
export function buildContext(history: readonly ChatMessage[], current: string, opts: ContextOptions): ContextMessage[] {
  const limit = opts.limit ?? 10;
  const maxChars = opts.maxChars ?? 16_000;
  const allowed = (m: ChatMessage): boolean => m.status === 'ok' && (opts.private || !m.private);

  // the last compression row that this request may see; what lies before it is not sent
  let markerAt = -1;
  for (let i = history.length - 1; i >= 0; i--) {
    const m = history[i]!;
    if (isCompactMarker(m) && allowed(m)) {
      markerAt = i;
      break;
    }
  }
  const summary: ContextMessage | undefined = markerAt >= 0 ? { role: 'user', content: summaryForModel(history[markerAt]!.text) } : undefined;
  const rest = markerAt >= 0 ? history.slice(markerAt + 1) : history;

  // notices of the app (role "system") are for the user only: they are never sent to a model
  const eligible = rest.filter((m): m is ChatMessage & { role: 'user' | 'assistant' } => m.role !== 'system' && allowed(m));
  let past: ContextMessage[] = eligible.slice(-limit).map((m) => ({ role: m.role, content: m.text }));

  let budget = maxChars - current.length - (summary?.content.length ?? 0);
  let used = past.reduce((n, m) => n + m.content.length, 0);
  while (past.length > 0 && used > budget) {
    used -= past[0]!.content.length;
    past = past.slice(1);
  }
  while (past[0]?.role === 'assistant') past = past.slice(1); // a conversation starts with the user

  return [...(summary ? [summary] : []), ...past, { role: 'user', content: current }];
}
