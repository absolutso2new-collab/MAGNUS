import { useLayoutEffect, useRef, useState, type RefObject } from 'react';

export const MAX_COMPACT_STAGE = 6;

/**
 * How much of the top bar has to be folded so that everything fits in one row: 0 = all words, higher = fewer words.
 * The bar is measured, not guessed from the window width, so the system scale, the font and the text of the pills
 * (the voice state, the timer) are all taken into account. A step is added while the row is wider than the bar;
 * when the bar gets wider or the words change, it starts again from 0. The browser does not paint between the
 * steps (layout effect). Where there is no layout (a test without a screen) the widths are 0 and nothing folds.
 */
export function useCompactStage(ref: RefObject<HTMLElement | null>): number {
  const [stage, setStage] = useState(0);
  const lastWidth = useRef(0);
  const lastWords = useRef('');

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const words = (el.textContent ?? '').replace(/[0-9]/g, '');
    const width = el.clientWidth;
    if (width !== lastWidth.current || words !== lastWords.current) {
      lastWidth.current = width;
      lastWords.current = words;
      if (stage !== 0) {
        setStage(0);
        return;
      }
    }
    if (el.scrollWidth > el.clientWidth + 1 && stage < MAX_COMPACT_STAGE) setStage(stage + 1);
  });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(() => {
      if (el.clientWidth !== lastWidth.current) setStage(0);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);

  return stage;
}
