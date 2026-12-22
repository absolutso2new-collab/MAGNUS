import { useEffect, useState } from 'react';
import type { MagnusBridge } from '../shared/chat.js';

/**
 * The number of notes in the memory, for the card of the menu: asked from main on start and again when the owner moves to another
 * screen (a note may have been added or deleted in the meantime). null = no data (not loaded yet, or main could not say).
 */
export function useNoteCount(bridge: MagnusBridge, screen: string): number | null {
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    let alive = true;
    Promise.resolve()
      .then(() => bridge.getMemory())
      .then((r) => {
        if (alive) setCount(r.ok ? r.data.count : null);
      })
      .catch(() => {
        if (alive) setCount(null);
      });
    return () => {
      alive = false;
    };
  }, [bridge, screen]);
  return count;
}
