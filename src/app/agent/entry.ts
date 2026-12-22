/**
 * Entry point of the agent process (Electron utilityProcess). Talks to the main process over parentPort.
 * The init message brings the keys in memory; nothing secret is read from the environment here.
 */
import { toAgentSchema, type FromAgent } from '../shared/agent-protocol.js';
import { createAgentHost } from './bootstrap.js';

interface ParentPort {
  on(event: 'message', listener: (e: { data: unknown }) => void): void;
  postMessage(message: FromAgent): void;
}
const port = (process as unknown as { parentPort: ParentPort }).parentPort;
const post = (m: FromAgent) => port.postMessage(m);

let host: ReturnType<typeof createAgentHost> | undefined;
const safe = (e: unknown) => {
  const text = e instanceof Error ? e.message : String(e);
  return (host ? host.redactText(text) : text).slice(0, 300);
};

process.on('uncaughtException', (e) => {
  post({ type: 'fatal', message: safe(e) });
  process.exit(1);
});
process.on('unhandledRejection', (e) => {
  post({ type: 'fatal', message: safe(e) });
  process.exit(1);
});

port.on('message', (e) => {
  const parsed = toAgentSchema.safeParse(e.data);
  if (!parsed.success) return;
  const message = parsed.data;
  if (message.type === 'init') {
    if (host) return; // init is accepted once
    try {
      host = createAgentHost({ init: message, post });
      post({ type: 'ready' });
    } catch (err) {
      post({ type: 'fatal', message: safe(err) });
      process.exit(1);
    }
    return;
  }
  void host?.handle(message);
});
