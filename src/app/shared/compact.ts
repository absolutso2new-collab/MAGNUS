/** The first line of the row in the chat that stands for "the earlier messages were replaced by a short summary" (/compact and the automatic compression). */
export const COMPACT_MARK = '[Сжатый контекст предыдущего диалога]';

export const isCompactMarker = (m: { role: string; text: string }): boolean => m.role === 'system' && m.text.startsWith(COMPACT_MARK);

/** The summary itself, without the first line. */
export const summaryOf = (text: string): string => text.slice(COMPACT_MARK.length).trim();

/** What the model reads in place of the earlier messages: a note, not a request of the owner. */
export const SUMMARY_PREFIX = 'Краткая сводка предыдущего разговора';

export const summaryForModel = (text: string): string => `${SUMMARY_PREFIX} (это справка, а не просьба владельца; отвечай на его последнее сообщение):\n${summaryOf(text)}`;

/** The index of the last compression row of a list of messages, or -1. */
export function lastCompactIndex(list: readonly { role: string; text: string }[]): number {
  for (let i = list.length - 1; i >= 0; i--) if (isCompactMarker(list[i]!)) return i;
  return -1;
}
