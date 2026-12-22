import { createContext, useContext } from 'react';
import type { MagnusBridge } from '../shared/chat.js';

export const BridgeContext = createContext<MagnusBridge | null>(null);

export function useBridge(): MagnusBridge {
  const bridge = useContext(BridgeContext);
  if (!bridge) throw new Error('The bridge is not provided');
  return bridge;
}
