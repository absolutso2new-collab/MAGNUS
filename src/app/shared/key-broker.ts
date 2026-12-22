import { z } from 'zod';
import { presetKeyNames } from '../../config/provider-presets.js';

/**
 * The key broker: the keys of the cloud models stay in main. The agent process builds its models with a placeholder instead of a key
 * and sends every request to main, which checks the host, puts the real key into the headers and streams the answer back.
 */
const PLACEHOLDER_PREFIX = 'magnus-broker-';
export const brokerPlaceholder = (keyName: string): string => `${PLACEHOLDER_PREFIX}${keyName}`;
export const isBrokerPlaceholder = (value: string): boolean => value.startsWith(PLACEHOLDER_PREFIX);

/** What the init message carries instead of the keys: a placeholder for each key main holds. The address of the proxy stays in main too. */
export function brokerInitSecrets(real: Readonly<Record<string, string>>): Record<string, string> {
  return Object.fromEntries(presetKeyNames().flatMap((name) => (real[name] ? [[name, brokerPlaceholder(name)]] : [])));
}

const MAX_BODY = 40_000_000;

export const netRequestSchema = z.strictObject({
  type: z.literal('net_request'),
  id: z.string().min(1).max(40),
  provider: z.string().min(1).max(40),
  url: z.string().min(1).max(4096),
  method: z.string().min(1).max(10),
  headers: z.record(z.string(), z.string()),
  body: z.string().max(MAX_BODY).optional(),
});
export type NetRequest = z.infer<typeof netRequestSchema>;
export const netAbortSchema = z.strictObject({ type: z.literal('net_abort'), id: z.string().min(1).max(40) });

export const netHeadSchema = z.strictObject({ type: z.literal('net_head'), id: z.string().min(1).max(40), status: z.number().int(), statusText: z.string().max(200), headers: z.record(z.string(), z.string()) });
/** One piece of the answer, base64. */
export const netChunkSchema = z.strictObject({ type: z.literal('net_chunk'), id: z.string().min(1).max(40), data: z.string() });
export const netEndSchema = z.strictObject({ type: z.literal('net_end'), id: z.string().min(1).max(40) });
export const netErrorSchema = z.strictObject({ type: z.literal('net_error'), id: z.string().min(1).max(40), message: z.string().max(500) });
export type NetReply = z.infer<typeof netHeadSchema> | z.infer<typeof netChunkSchema> | z.infer<typeof netEndSchema> | z.infer<typeof netErrorSchema>;
