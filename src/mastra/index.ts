/**
 * Entry point for `mastra dev`: wires config, security and the MAGNUS agent together.
 */
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { Mastra } from '@mastra/core/mastra';
import { LibSQLStore } from '@mastra/libsql';
import { loadConfig } from '../config/providers.js';
import { findProjectRoot } from '../config/root.js';
import { createAppLogger } from '../core/app-log.js';
import { createModelFactories, resolveGeminiProxy } from '../core/model-factories.js';
import { createActionLog } from '../security/action-log.js';
import { type ApprovalAgent, startApprovalSweeper, sweepPendingApprovals } from '../security/approvals.js';
import { cleanupTempFiles } from '../security/atomic-write.js';
import { createChainKeyStore, createEnvKeyStore, createKeyringStore } from '../security/key-store.js';
import { createMagnus } from './agent.js';

const config = loadConfig(process.env, findProjectRoot());
mkdirSync(path.join(config.projectRoot, '.mastra'), { recursive: true });
mkdirSync(config.sandboxDir, { recursive: true });
cleanupTempFiles(config.sandboxDir); // leftovers of a write that was interrupted by a crash

// The proxy address is a secret: it comes from env or the keyring and goes into every scrubber.
const geminiProxy = resolveGeminiProxy(createChainKeyStore([createEnvKeyStore(), createKeyringStore()]));
const secrets = [...config.secrets, ...geminiProxy.secrets];

const appLog = createAppLogger({ dir: config.logsDir, secrets });
const actionLog = createActionLog({ file: path.join(config.logsDir, 'actions.jsonl'), secrets });

const factories = createModelFactories(config);

/** Session permissions: one shared object, read by the toolset builder and by every tool at call time. */
const permissions = { ...config.permissions };

const built = createMagnus({
  config,
  appLog,
  actionLog,
  factories,
  baseFetchFor: geminiProxy.baseFetchFor,
  permissions,
});

export const magnus = built.agent;

export const mastra = new Mastra({
  agents: { magnus },
  storage: new LibSQLStore({ id: 'magnus-storage', url: config.storageUrl }),
});

// Fail-closed approvals: Mastra has no timeout, so we decline stale requests ourselves.
const SWEEPER_KEY = Symbol.for('magnus.approvalSweeper');
const g = globalThis as unknown as Record<symbol, { stop(): void } | undefined>;
g[SWEEPER_KEY]?.stop(); // dev reloads re-evaluate this module: never run two sweepers
g[SWEEPER_KEY] = startApprovalSweeper({
  intervalMs: config.sweepIntervalMs,
  sweep: async () => {
    const r = await sweepPendingApprovals({
      agent: magnus as unknown as ApprovalAgent,
      ttlMs: config.approvalTtlMs,
      now: () => new Date(),
      log: actionLog,
    });
    if (r.listError) appLog.warn('approval sweep: cannot list suspended runs', { error: r.listError });
    if (r.declined.length) appLog.info('approval sweep: declined expired requests', { runs: r.declined });
    if (r.failed.length) appLog.error('approval sweep: decline failed', { failed: r.failed });
  },
});

appLog.info('MAGNUS started', {
  cloudEnabled: config.cloudEnabled,
  providers: config.providers.map((p) => p.id),
  skipped: config.skipped,
  numCtx: config.ollama.numCtx,
  permissions,
  geminiProxy: geminiProxy.enabled,
});
if (geminiProxy.warning) appLog.warn(geminiProxy.warning);
