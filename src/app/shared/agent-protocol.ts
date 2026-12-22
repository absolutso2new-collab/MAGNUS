import { z } from 'zod';
import type { Limits } from '../../security/limits.js';
import { mcpCallSchema, mcpPromptToolSchema, mcpResultSchema } from './mcp.js';
import { browserCallSchema, browserResultSchema } from './browser.js';
import { computerCallSchema, computerResultSchema } from './computer.js';
import { netAbortSchema, netChunkSchema, netEndSchema, netErrorSchema, netHeadSchema, netRequestSchema } from './key-broker.js';

/** One message of the conversation sent to the model. */
export const contextMessageSchema = z.strictObject({ role: z.enum(['user', 'assistant']), content: z.string() });
export type ContextMessage = z.infer<typeof contextMessageSchema>;

export const modelCallSchema = z.object({
  provider: z.string(),
  model: z.string(),
  status: z.number().optional(),
  ms: z.number(),
  fallbackReason: z.string().optional(),
});
export type ModelCallEvent = z.infer<typeof modelCallSchema>;

/** The limits of one run (all keys optional here: the agent cuts them to its own ceiling anyway). */
export const runLimitsSchema = z.object({
  steps: z.number().int(),
  tokens: z.number().int(),
  totalMs: z.number().int(),
  cloudFirstChunkMs: z.number().int(),
  cloudStepMs: z.number().int(),
  localFirstChunkMs: z.number().int(),
  localStepMs: z.number().int(),
  pages: z.number().int(),
  pageChars: z.number().int(),
}).partial();

/** One provider in the status the agent reports (order is the config order). */
export const providerStatusSchema = z.object({ id: z.string(), available: z.boolean(), kind: z.string().optional(), retryInMs: z.number().optional() });
export type ProviderStatus = z.infer<typeof providerStatusSchema>;

/** The access of one run: the level and, for level 2, the chosen folders. Whether the run is local-only is decided by the agent, not here. */
export const runAccessSchema = z.strictObject({
  level: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  folders: z.array(z.string().max(500)).max(20),
  /** Level 3: the wall-clock end (ms). The agent refuses tool calls from that moment on its own. */
  until: z.number().int().positive().optional(),
  /** Level 3 with no time limit (the owner's choice). Without it a level 3 with no deadline counts as level 1. */
  unlimited: z.boolean().optional(),
  /** Level 3 only: the owner allowed writing into system folders. */
  systemWrite: z.boolean().optional(),
  /** Level 3 only: cloud models may see files and tool results. */
  cloudFiles: z.boolean().optional(),
  /** Level 3 only: a session of the "Автомат" mode is on. */
  automat: z.boolean().optional(),
});
export type RunAccessMessage = z.infer<typeof runAccessSchema>;

/** agent process -> main, for one run. */
export const agentEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string() }),
  /** A real event of the tool stream. "not_run": the runner itself closed the call without running it (declined, changed after the approval). */
  z.object({ type: z.literal('tool'), tool: z.string(), state: z.enum(['call', 'result', 'error', 'not_run']), toolCallId: z.string().optional(), argsSummary: z.string().max(300).optional(), preview: z.string().max(300).optional() }),
  z.object({ type: z.literal('model_call'), call: modelCallSchema }),
  /** A tool call is waiting for the owner. The arguments are the real ones; main builds what the window shows from them. */
  z.object({ type: z.literal('approval_request'), toolCallId: z.string(), tool: z.string(), args: z.record(z.string(), z.unknown()) }),
  /** The arguments held by Mastra no longer match what was approved: the call was cancelled. */
  z.object({ type: z.literal('approval_args_changed'), approvalId: z.string() }),
  /** Spent so far in this run (from the step-finish chunks of the model stream). */
  z.object({ type: z.literal('usage'), steps: z.number().int(), tokens: z.number().int(), elapsedMs: z.number().int(), inputTokens: z.number().int().optional() }),
  /** A read outside the sandbox was allowed in this run: its question and answer must stay private. */
  z.object({ type: z.literal('outside_read') }),
  /** A file was written in a run that had read personal data (outside the sandbox, or a marked file): main keeps the mark. `path` is the real path. */
  z.object({ type: z.literal('tainted_file'), path: z.string().min(1).max(1000) }),
  z.object({ type: z.literal('finish') }),
  z.object({ type: z.literal('aborted') }),
  z.object({ type: z.literal('error'), message: z.string().max(500) }),
]);
export type AgentEvent = z.infer<typeof agentEventSchema>;

export interface AgentRunRequest {
  runId: string;
  messages: ContextMessage[];
  private: boolean;
  /** The limits current when the request was sent (applied to this run only). */
  limits?: Limits | undefined;
  /** The enabled cloud providers in the owner's order, current when the request was sent. Missing = nothing saved (environment order). */
  providerOrder?: string[] | undefined;
  /** The owner's choice of models: may the local model answer this request (missing = yes). A private request always may. */
  allowLocal?: boolean | undefined;
  /** The owner asked to run this request with the full set of tools at once (the short first step is skipped). */
  fullMode?: boolean | undefined;
  /** A summary of the dialog is wanted: no tools, a tiny prompt, the whole history (never the short first step). */
  compact?: boolean | undefined;
  /** The access level and folders current when the request was sent. Missing = level 1. */
  access?: RunAccessMessage | undefined;
  /** The files the owner has not cleared marks from (lower-case real paths). Missing = the agent keeps what it knows. */
  tainted?: string[] | undefined;
  /** The owner notes this request may carry (main decides which: all for a private request, only the ones marked for the cloud otherwise). */
  memory?: string[] | undefined;
  /** The MCP tools this run may use and notes for the prompt (main decides; missing = none). */
  mcp?: { tools: z.infer<typeof mcpPromptToolSchema>[]; notes: string[] } | undefined;
}

export const agentPermissionsSchema = z.object({ type: z.literal('permissions'), readFiles: z.boolean(), writeFiles: z.boolean(), cloud: z.boolean() });
export type AgentPermissions = Omit<z.infer<typeof agentPermissionsSchema>, 'type'>;

/** main -> agent process. The secrets are sent once, in memory; they are never put in the process environment. */
export const toAgentSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('init'),
    projectRoot: z.string(),
    /** Only in the installed app: the program folder (an archive), which the agent may never touch. Missing in development. */
    codeRoot: z.string().optional(),
    /** non-secret configuration (MAGNUS_*, OLLAMA_*, model names) */
    env: z.record(z.string(), z.string()),
    /** With `broker`: placeholders only, the keys stay in main. Without it (tests, `mastra dev`): GEMINI_API_KEY, GROQ_API_KEY, MAGNUS_GEMINI_PROXY. */
    secrets: z.record(z.string(), z.string()),
    /** Every request of a cloud model goes through main (net_request), which holds the keys. */
    broker: z.boolean().optional(),
    /** SHA-256 of the values the app keeps secret: the filter recognizes them without knowing them. */
    secretHashes: z.array(z.string().length(64)).max(100).optional(),
    permissions: z.object({ readFiles: z.boolean(), writeFiles: z.boolean() }),
    /** The Cloud switch (default on when missing; MAGNUS_CLOUD=off in the environment is a ceiling the agent applies itself). */
    cloud: z.boolean().optional(),
  }),
  /** The owner changed a switch: the flags are replaced in place; the toolset and the model list are rebuilt for the next run. */
  agentPermissionsSchema,
  z.object({
    type: z.literal('run'),
    runId: z.string().min(1).max(64),
    messages: z.array(contextMessageSchema).min(1),
    private: z.boolean(),
    limits: runLimitsSchema.optional(),
    providerOrder: z.array(z.string()).max(8).optional(),
    allowLocal: z.boolean().optional(),
    fullMode: z.boolean().optional(),
    compact: z.boolean().optional(),
    access: runAccessSchema.optional(),
    tainted: z.array(z.string().max(1000)).max(5000).optional(),
    memory: z.array(z.string().max(500)).max(20).optional(),
    mcp: z.strictObject({ tools: z.array(mcpPromptToolSchema).max(100), notes: z.array(z.string().max(300)).max(10) }).optional(),
  }),
  /** The answer of main to an mcp_call of this process. */
  mcpResultSchema,
  /** The answer of main to a browser_call of this process. */
  browserResultSchema,
  /** The answer of main to a computer_call of this process. */
  computerResultSchema,
  /** The answer of the key broker to a net_request, piece by piece. */
  netHeadSchema,
  netChunkSchema,
  netEndSchema,
  netErrorSchema,
  /** The level or the folders changed while a run may be working: replaced in place. */
  z.object({ type: z.literal('access'), level: z.union([z.literal(1), z.literal(2), z.literal(3)]), folders: z.array(z.string().max(500)).max(20), until: z.number().int().positive().optional(), unlimited: z.boolean().optional(), systemWrite: z.boolean().optional(), cloudFiles: z.boolean().optional(), automat: z.boolean().optional() }),
  z.object({ type: z.literal('abort'), runId: z.string() }),
  z.object({
    type: z.literal('approval_decision'),
    runId: z.string(),
    toolCallId: z.string(),
    approvalId: z.string(),
    decision: z.enum(['allow', 'decline']),
    argsHash: z.string(),
    reason: z.string().max(300).optional(),
  }),
]);
export type ToAgent = z.infer<typeof toAgentSchema>;

/** What main tells the agent process about the owner's decision. The arguments are never part of it. */
export type ApprovalDecisionMessage = Omit<Extract<ToAgent, { type: 'approval_decision' }>, 'type'>;

export const fromAgentSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ready') }),
  z.object({ type: z.literal('event'), runId: z.string(), event: agentEventSchema }),
  z.object({ type: z.literal('fatal'), message: z.string().max(500) }),
  /** A tool of an MCP server is asked for. Main decides everything. */
  mcpCallSchema,
  /** A tool of the browser (or the queue of suggested notes) is asked for. Main decides everything. */
  browserCallSchema,
  /** A tool of the computer (terminal, programs, administrator, screen) is asked for. Main decides everything. */
  computerCallSchema,
  /** A request of a cloud model: main puts the key in and sends it (the key broker). */
  netRequestSchema,
  netAbortSchema,
  /** Order and cooldowns of the providers (read only for the owner). */
  z.object({ type: z.literal('providers'), providers: z.array(providerStatusSchema) }),
]);
export type FromAgent = z.infer<typeof fromAgentSchema>;
