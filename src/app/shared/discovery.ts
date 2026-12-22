import { z } from 'zod';

/** R3: what the search for local models gives to the window. Plain data. */
export type ServerState = 'running' | 'installed' | 'absent';

export interface DiscoveredServer {
  id: 'ollama' | 'lmstudio' | 'openai-compatible';
  label: string;
  port: number;
  state: ServerState;
  models: string[];
  /** Only Ollama can be connected in this version. */
  canConnect: boolean;
  note?: string;
}

export interface MemoryAdvice {
  ramGb: number;
  vramGb: number | undefined;
  /** About how many billions of parameters the computer can carry (a 4-bit model). */
  maxBillions: number;
  text: string;
}

export interface DiscoveryInfo {
  servers: DiscoveredServer[];
  at: number;
  advice: MemoryAdvice;
}

export type FitVerdict = 'good' | 'weak' | 'fail';
export interface FitResult {
  verdict: FitVerdict;
  /** Plain words for the owner. */
  text: string;
  ms: number;
}

export const discoverSchema = z.strictObject({ force: z.boolean() });
export const localModelCheckSchema = z.strictObject({ model: z.string().min(1).max(100) });
