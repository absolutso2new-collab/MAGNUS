/**
 * Builds the MAGNUS agent from explicit dependencies. Used by `mastra dev` (src/mastra/index.ts)
 * and by the Electron agent process (src/app/agent). It reads no environment and no keys itself.
 */
import { randomUUID } from 'node:crypto';
import { Agent } from '@mastra/core/agent';
import type { MagnusConfig } from '../config/providers.js';
import type { AppLogger } from '../core/app-log.js';
import { buildModelList, type ModelFactories } from '../core/models.js';
import { createProviderRouter, type ProviderRouter } from '../core/router.js';
import type { ActionLog } from '../security/action-log.js';
import { applyDeadline, LEVEL_ONE, type RunAccess } from '../security/access-policy.js';
import type { ApprovalGate } from '../security/approval-gate.js';
import type { FileOpsContext } from '../security/file-ops.js';
import { DEFAULT_LIMITS, type Limits } from '../security/limits.js';
import { stopReasonFromSteps } from '../security/loop-guard.js';
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import { currentRequest, FULL_MODE_TOOL, isUiOnlyRequest, needsFullAfterOpen, POWER_TOOLS, quickRunDone, wantsFullMode } from './quick-stop.js';
import type { ZoneConfig } from '../security/zones.js';
import { buildToolset, type Permissions } from '../security/permissions.js';
import { buildLeanPrompt, buildSystemPrompt } from './system-prompt.js';
import { createAutomatWriteTool, createFileTools } from './tools.js';
import { createComputerTools, type ComputerBridge } from './computer-tools.js';
import { isQuickTool, isScreenTool } from '../app/shared/computer.js';
import { createMcpTools, type McpBridge } from './mcp-tools.js';
import { createBrowserTools, type BrowserBridge } from './browser-tools.js';

export interface CreateMagnusOptions {
  config: MagnusConfig;
  appLog: AppLogger;
  actionLog: Pick<ActionLog, 'append'>;
  factories: ModelFactories;
  /** Per-provider base fetch (the Gemini proxy). */
  baseFetchFor?: (providerId: string) => typeof fetch | undefined;
  /** Session permissions: one shared object, read by the toolset builder and by every tool at call time. */
  permissions: Permissions;
  router?: ProviderRouter;
  now?: () => Date;
  /** One-time approvals checked by write_file itself. Set by the app; `mastra dev` leaves it out. */
  gate?: ApprovalGate;
  /** The limits of the next run, read at call time (the app lowers them from the settings). Default: the config values. */
  limits?: () => Limits;
  /** Forbidden places. Default: only the sandbox is known. */
  zones?: ZoneConfig;
  /** Level, chosen folders and local-only mark of the run working now, read at every tool call. Default: level 1. */
  access?: () => RunAccess;
  /** A tool read outside the sandbox. */
  onOutsideRead?: () => void;
  /** A file is about to be written (real path). */
  onWrite?: (realPath: string) => void;
  /** The way to the MCP servers in main. Without it the agent has no MCP tools (`mastra dev`). */
  mcp?: McpBridge;
  /** An MCP answer was received: the run now holds data from outside the sandbox. */
  onMcpResult?: () => void;
  /** The way to the browser of Magnus and to the queue of suggested notes in main. Without it the agent has neither (`mastra dev`). */
  browser?: BrowserBridge;
  /** A tool returned data from this computer (a file or a folder listing): the network tools are closed for the rest of the run. */
  onPrivateData?: () => void;
  /** The way to the terminal, programs, administrator rights and the screen in main. Without it the agent has none of them (`mastra dev`). */
  computer?: ComputerBridge;
  /** SHA-256 of the values the app keeps secret: cut from what a cloud run reads. */
  knownSecretHashes?: () => ReadonlySet<string>;
}

/** The run that writes a summary of the dialog: nothing else is told to the model, no tool is given. */
export const COMPACT_SYSTEM = 'You write short, accurate summaries of a conversation between the owner and his assistant MAGNUS. Answer only with the summary text, in the language of the conversation, written about the owner and the assistant in the third person, with no preface, no advice and no tool calls.';

export function createMagnus(opts: CreateMagnusOptions) {
  const { config, appLog, factories, permissions } = opts;
  const limits = (): Limits =>
    opts.limits?.() ?? {
      steps: config.maxSteps,
      tokens: config.maxTokens,
      totalMs: config.maxRunMs,
      cloudFirstChunkMs: DEFAULT_LIMITS.cloudFirstChunkMs,
      cloudStepMs: DEFAULT_LIMITS.cloudStepMs,
      localFirstChunkMs: DEFAULT_LIMITS.localFirstChunkMs,
      localStepMs: DEFAULT_LIMITS.localStepMs,
      pages: DEFAULT_LIMITS.pages,
      pageChars: DEFAULT_LIMITS.pageChars,
    };
  const router =
    opts.router ?? createProviderRouter({ providers: config.providers, cloudEnabled: config.cloudEnabled, now: () => Date.now() });

  const fileCtx: FileOpsContext = {
    readRoots: [config.sandboxDir, config.docsDir],
    writeRoot: config.sandboxDir,
    backupDir: config.backupDir,
    flags: permissions,
    now: opts.now ?? (() => new Date()),
    ...(opts.zones ? { zones: opts.zones } : {}),
    ...(opts.access ? { access: opts.access } : {}),
    ...(opts.onOutsideRead ? { onOutsideRead: opts.onOutsideRead } : {}),
    ...(opts.onWrite ? { onWrite: opts.onWrite } : {}),
    ...(opts.onPrivateData ? { onData: opts.onPrivateData } : {}),
  };
  const tools = createFileTools(
    fileCtx,
    opts.actionLog,
    opts.gate,
    opts.knownSecretHashes ? { knownSecretHashes: opts.knownSecretHashes } : {},
  );

  const mcpTools = opts.mcp ? createMcpTools({ bridge: opts.mcp, ...(opts.gate ? { gate: opts.gate } : {}), ...(opts.onMcpResult ? { onResult: opts.onMcpResult } : {}) }) : undefined;

  const visionRun = (isPrivate: boolean): boolean => {
    const list = router.available(isPrivate ? { private: true } : {});
    return list.length > 0 && list.every((p) => p.id === 'gemini');
  };
  const browserTools = opts.browser ? createBrowserTools({ bridge: opts.browser, ...(opts.gate ? { gate: opts.gate } : {}), vision: visionRun }) : undefined;
  const computerTools = opts.computer ? createComputerTools({ bridge: opts.computer }) : undefined;
  const automatWrite = createAutomatWriteTool(fileCtx, opts.actionLog);
  const nowMs = () => (opts.now ?? (() => new Date()))().getTime();
  const accessNow = () => applyDeadline(opts.access?.() ?? LEVEL_ONE, nowMs());
  /**
   * Stage 12: in the mode "Авто" a run starts short: the ready-made scripts and a short prompt. The runner sets "toolset" to "full" and
   * starts the run again when the model calls full_mode. Outside the mode, and without the tools of the computer, a run is full at once.
   */
  const leanRun = (requestContext: { get(k: string): unknown }): boolean => {
    const a = accessNow();
    return computerTools !== undefined && a.level === 3 && a.automat === true && permissions.writeFiles && requestContext.get('toolset') !== 'full';
  };
  let lastRunWasLean = false;
  const fullModeTool = createTool({
    id: FULL_MODE_TOOL,
    description: 'Ask for all tools: the terminal, files, the mouse and keyboard, reading the screen and web pages. Call it when no ready-made script can do the request. The run starts again with everything.',
    inputSchema: z.object({ why: z.string().max(300) }),
    outputSchema: z.object({ ok: z.boolean(), text: z.string() }),
    execute: async () => ({ ok: true, text: 'Полный набор инструментов подключается.' }),
  } as never);

  const agent = new Agent({
    id: 'magnus',
    name: 'MAGNUS',
    // Built by our code for every run: the real models, tools, permissions and access level of this request.
    instructions: ({ requestContext }) => {
      const now = (opts.now ?? (() => new Date()))().getTime();
      const models = router
        .available(requestContext.get('private') === true ? { private: true } : {})
        .flatMap((p) => {
          const cfg = config.providers.find((c) => c.id === p.id);
          return cfg ? [{ provider: cfg.id, model: cfg.model }] : [];
        });
      if (requestContext.get('compact') === true) {
        lastRunWasLean = false;
        return COMPACT_SYSTEM;
      }
      lastRunWasLean = leanRun(requestContext);
      if (lastRunWasLean) return buildLeanPrompt({ models, memory: (requestContext.get('memory') as string[] | undefined) ?? [] });
      return buildSystemPrompt({
        models,
        permissions: { readFiles: permissions.readFiles, writeFiles: permissions.writeFiles },
        browser: browserTools !== undefined,
        limits: { pages: limits().pages, pageChars: limits().pageChars },
        access: applyDeadline(opts.access?.() ?? LEVEL_ONE, now),
        computer: computerTools !== undefined && accessNow().level === 3 && (permissions.writeFiles || permissions.readFiles),
        sandboxDir: config.sandboxDir,
        docsDir: config.docsDir,
        nowMs: now,
        memory: (requestContext.get('memory') as string[] | undefined) ?? [],
        mcp: (requestContext.get('mcp') as { tools: { name: string; cls: string; description: string }[]; notes: string[] } | undefined) ?? { tools: [], notes: [] },
      });
    },
    // Rebuilt for every run: cooldowns, the cloud flag and the "private" marker are applied here.
    model: ({ requestContext }) => {
      let taskId = requestContext.get('taskId') as string | undefined;
      if (!taskId) {
        taskId = randomUUID().slice(0, 8);
        requestContext.set('taskId', taskId);
      }
      const list = buildModelList({
        config,
        router,
        factories,
        log: appLog.child({ taskId }),
        private: requestContext.get('private') === true,
        timeouts: {
          cloud: { firstChunkMs: limits().cloudFirstChunkMs, stepMs: limits().cloudStepMs },
          local: { firstChunkMs: limits().localFirstChunkMs, stepMs: limits().localStepMs },
        },
        ...(opts.baseFetchFor ? { baseFetchFor: opts.baseFetchFor } : {}),
      });
      appLog.child({ taskId }).info('models selected', { order: list.map((m) => m.id) });
      return list as never;
    },
    // First layer of permissions: a disabled tool is not given to the agent at all.
    tools: ({ requestContext }: { requestContext: { get(k: string): unknown } }) => {
      if (requestContext.get('compact') === true) return {} as never;
      if (computerTools && leanRun(requestContext)) {
        const lean: Record<string, unknown> = { [FULL_MODE_TOOL]: fullModeTool };
        for (const [name, tool] of Object.entries(computerTools)) if (isQuickTool(name) || name === 'screen_read' || name === 'list_windows') lean[name] = tool;
        return lean as never;
      }
      const base = buildToolset(tools, permissions) as Record<string, unknown>;
      const access = accessNow();
      // a session of "Автомат" (main says so): the tools that ask the owner are replaced by ones that do not; each checks the session itself
      const automat = access.level === 3 && access.automat === true;
      if (automat && permissions.writeFiles) base['write_file'] = automatWrite;
      if (browserTools) {
        // the same two layers as the files: a switched-off permission means the tool is not handed over at all
        if (permissions.readFiles) for (const [name, tool] of Object.entries(browserTools.read)) base[name] = tool;
        if (permissions.writeFiles) for (const [name, tool] of Object.entries(automat ? browserTools.inputAuto : browserTools.input)) base[name] = tool;
        base['memory_propose'] = browserTools.memory_propose;
      }
      if (computerTools && access.level === 3) {
        // a small local model outside a session does not get the long list of the screen tools
        const screenToo = automat || requestContext.get('private') !== true;
        const uiOnly = isUiOnlyRequest(currentRequest());
        for (const [name, tool] of Object.entries(computerTools)) {
          if (!screenToo && isScreenTool(name)) continue;
          if (uiOnly && POWER_TOOLS.has(name)) continue;
          if (name === 'shell_bg_list' || name === 'shell_bg_read' || name === 'session_note' || name === 'playbook_search' || name === 'playbook_propose' ? permissions.readFiles : permissions.writeFiles) base[name] = tool;
        }
      }
      const listed = (requestContext.get('mcp') as { tools?: { cls: string }[] } | undefined)?.tools ?? [];
      if (!mcpTools || listed.length === 0) return base as never;
      // same two layers as the files: a switched-off permission means the tool is not handed over at all
      if (permissions.readFiles && listed.some((t) => t.cls === 'read')) base['mcp_read'] = mcpTools.mcp_read;
      if (permissions.writeFiles && listed.some((t) => t.cls !== 'read')) base['mcp_act'] = automat ? mcpTools.mcp_act_auto : mcpTools.mcp_act;
      return base as never;
    },
    // a function: the limits are read again for every run, so a change applies from the next run
    defaultOptions: (() => {
      const l = limits();
      return {
        maxSteps: l.steps,
        stopWhen: ({ steps }: { steps: any[] }) =>
          stopReasonFromSteps(steps, { maxTokens: l.tokens }) !== null ||
          quickRunDone(steps) ||
          wantsFullMode(steps) ||
          (lastRunWasLean && needsFullAfterOpen(steps)),
        modelSettings: { timeout: { totalMs: l.totalMs } },
      };
    }) as never,
  });

  return { agent, router, tools, fileCtx };
}
