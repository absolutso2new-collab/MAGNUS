import { useEffect, useState } from 'react';
import type { MagnusBridge } from '../shared/chat.js';
import type { ToolInfo } from '../shared/tools.js';

/**
 * The tool registry from main (read-only). null = no data: an old preload without the function, or main could not answer.
 * The panel then says "нет данных" instead of a number.
 */
export function useTools(bridge: MagnusBridge): ToolInfo[] | null {
  const [tools, setTools] = useState<ToolInfo[] | null>(null);
  useEffect(() => {
    if (typeof bridge.getTools !== 'function') return;
    let alive = true;
    void bridge.getTools().then((r) => {
      if (alive && r.ok) setTools(r.data.tools);
    });
    return () => {
      alive = false;
    };
  }, [bridge]);
  return tools;
}
