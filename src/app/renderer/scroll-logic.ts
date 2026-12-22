export interface ScrollBox {
  scrollHeight: number;
  scrollTop: number;
  clientHeight: number;
}

/** True when the view is at the bottom or within `threshold` px of it (a short thread is always "at the bottom"). */
export function isNearBottom(box: ScrollBox, threshold: number): boolean {
  return box.scrollHeight - box.scrollTop - box.clientHeight <= threshold;
}

/** The height of the input for its content: from `minLines` to `maxLines` lines, never more (then it scrolls inside). */
export function clampComposerHeight(m: { scrollHeight: number; lineHeight: number; maxLines: number; minLines: number }): number {
  const min = m.lineHeight * m.minLines;
  const max = m.lineHeight * m.maxLines;
  return Math.min(max, Math.max(min, m.scrollHeight));
}
