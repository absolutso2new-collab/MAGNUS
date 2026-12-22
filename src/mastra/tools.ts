import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import type { ActionLog } from '../security/action-log.js';
import type { ApprovalGate } from '../security/approval-gate.js';
import { AccessDeniedError } from '../security/access-policy.js';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { bindRealPath, hashToolArgs } from '../security/approval-hash.js';
import { assertWritable, listDirOp, readFileOp, realPathForApproval, writeFileOp, type FileOpsContext } from '../security/file-ops.js';
import { isUnderProfile } from '../security/profile-path.js';
import { assertPermission } from '../security/permissions.js';
import { filterSecrets, isSecretFile } from '../security/secret-filter.js';

type ToolContext = { requestContext?: { get(key: string): unknown }; agent?: { toolCallId?: string } } | undefined;

export class NotApprovedError extends Error {
  constructor() {
    super('The write was not approved for these exact arguments, or the approval was already used. Nothing was written.');
    this.name = 'NotApprovedError';
  }
}

const taskIdOf = (context: ToolContext): string | undefined => {
  const id = context?.requestContext?.get('taskId');
  return typeof id === 'string' ? id : undefined;
};

/** What goes to the journal about a failure: the category and the reason for a path refusal, the message otherwise. Never file contents. */
const failureOf = (e: unknown): unknown => (e instanceof AccessDeniedError ? { category: e.category, reason: e.reason } : String((e as Error).message));

/** A plain "no such file or folder" is a failed call (error), not a refusal by our rules (denied). Refusals never carry this code. */
const decisionOfFailure = (e: unknown): 'error' | 'denied' =>
  !(e instanceof AccessDeniedError) && (e as NodeJS.ErrnoException | undefined)?.code === 'ENOENT' ? 'error' : 'denied';

/** What the journal keeps of a write: the path, the length and the hash of the text, never the text (even a short one may be a password). */
const writeArgsForLog = (input: { path: string; content: string }) => ({
  path: input.path,
  contentLength: input.content.length,
  contentSha256: createHash('sha256').update(input.content, 'utf8').digest('hex'),
});

const escapeRe = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Text the model will see, with the folders of this machine shortened: the sandbox becomes "sandbox", the profile "~" (audit N7). */
function forModel(ctx: FileOpsContext, text: string): string {
  if (ctx.access?.().localOnly === true) return text; // a run that never leaves this computer sees real paths
  let out = text;
  const swap = (dir: string, short: string) => {
    const both = [dir, dir.replace(/\\/g, '/')].map(escapeRe).join('|');
    out = out.replace(new RegExp(`(?:${both})`, 'gi'), short);
  };
  swap(ctx.writeRoot, 'sandbox');
  swap(ctx.zones?.profileDir ?? homedir(), '~');
  return out;
}
/** A failure for the model: same kind of error, paths shortened. Errors of ours carry no paths and are returned as they are. */
const errorForModel = (ctx: FileOpsContext, e: unknown): unknown => {
  if (e instanceof AccessDeniedError || !(e instanceof Error)) return e;
  const message = forModel(ctx, e.message);
  return message === e.message ? e : Object.assign(new Error(message), { code: (e as NodeJS.ErrnoException).code });
};

/**
 * Mastra wrappers over the plain file operations. The operations do the real checks
 * (paths, flags, backup); the wrappers add the approval gate and the actions journal.
 * `ctx.flags` is read at call time, so switching a permission off applies immediately.
 */
export function createFileTools(ctx: FileOpsContext, log: Pick<ActionLog, 'append'>, gate?: ApprovalGate, opts: { knownSecretHashes?: () => ReadonlySet<string> } = {}) {
  /** A run that may use the cloud: a secret file is not given at all, secrets inside any other text are cut. */
  const cloudRun = () => ctx.access?.().localOnly !== true;
  const hideSecrets = (text: string) => (cloudRun() ? filterSecrets(text, opts.knownSecretHashes ? { knownHashes: opts.knownSecretHashes() } : {}) : text);
  const refuseSecretFile = (p: string) => {
    if (cloudRun() && isSecretFile(p)) throw new Error('секрет скрыт: этот файл не передаётся облачным моделям. Включите «Приватно», если он нужен локальной модели.');
  };
  const read_file = createTool({
    id: 'read_file',
    description:
      `Read a text file (up to 1 MB). Relative paths start in the sandbox folder. ` +
      (ctx.readRoots.some((r) => isUnderProfile(r))
        ? 'You may also read files in the docs folder by absolute path.'
        : `You may also read files in the docs folder by absolute path: ${ctx.readRoots.join(' or ')}.`),
    inputSchema: z.object({ path: z.string().min(1).max(260) }),
    outputSchema: z.object({ path: z.string(), content: z.string() }),
    execute: async (input, context) => {
      const taskId = taskIdOf(context as ToolContext);
      try {
        refuseSecretFile(input.path);
        const out = await readFileOp(ctx, input);
        refuseSecretFile(out.path); // the real name behind a link
        log.append({ tool: 'read_file', args: input, decision: 'auto', result: { bytes: Buffer.byteLength(out.content) }, ...(taskId ? { taskId } : {}) });
        return { ...out, content: hideSecrets(out.content), path: forModel(ctx, out.path) };
      } catch (e) {
        log.append({ tool: 'read_file', args: input, decision: decisionOfFailure(e), result: failureOf(e), ...(taskId ? { taskId } : {}) });
        throw errorForModel(ctx, e);
      }
    },
  });

  const list_dir = createTool({
    id: 'list_dir',
    description: 'List the files and folders inside a folder (up to 500 names). Relative paths start in the sandbox folder.',
    inputSchema: z.object({ path: z.string().min(1).max(260) }),
    outputSchema: z.object({ path: z.string(), entries: z.array(z.object({ name: z.string(), type: z.enum(['file', 'dir', 'other']) })), truncated: z.boolean() }),
    execute: async (input, context) => {
      const taskId = taskIdOf(context as ToolContext);
      try {
        const out = await listDirOp(ctx, input);
        log.append({ tool: 'list_dir', args: input, decision: 'auto', result: { entries: out.entries.length }, ...(taskId ? { taskId } : {}) });
        return { ...out, path: forModel(ctx, out.path) };
      } catch (e) {
        log.append({ tool: 'list_dir', args: input, decision: decisionOfFailure(e), result: failureOf(e), ...(taskId ? { taskId } : {}) });
        throw errorForModel(ctx, e);
      }
    },
  });

  const write_file = createTool({
    id: 'write_file',
    description:
      'Write a text file inside the sandbox folder (relative path). Other places only if the owner opened them for you. ' +
      'The owner must approve every write. An existing file is backed up first.',
    inputSchema: z.object({ path: z.string().min(1).max(260), content: z.string().max(1_000_000) }),
    outputSchema: z.object({ path: z.string(), bytes: z.number(), backupPath: z.string().optional() }),
    requireApproval: true,
    execute: async (input, context) => {
      const taskId = taskIdOf(context as ToolContext);
      try {
        // The permission may have been turned off after the model asked: check it first, so an approval is not used up.
        assertPermission(ctx.flags, 'writeFiles');
        // The real path now: a refused path is refused here, before the approval is used.
        const real = realPathForApproval(ctx, 'write_file', input);
        if (real === undefined) assertWritable(ctx, input); // throws the policy refusal; writes nothing
        // Second barrier, independent of Mastra: execute only what the owner approved for this real path, once.
        if (gate) {
          const callId = (context as ToolContext)?.agent?.toolCallId;
          if (!callId || !gate.consume(callId, hashToolArgs('write_file', bindRealPath('write_file', input, real)))) throw new NotApprovedError();
        }
        const out = await writeFileOp(ctx, input, real);
        log.append({ tool: 'write_file', args: writeArgsForLog(input), decision: 'approved', result: out, ...(taskId ? { taskId } : {}) });
        return { ...out, path: forModel(ctx, out.path), ...(out.backupPath !== undefined ? { backupPath: forModel(ctx, out.backupPath) } : {}) };
      } catch (e) {
        log.append({ tool: 'write_file', args: writeArgsForLog(input), decision: decisionOfFailure(e), result: failureOf(e), ...(taskId ? { taskId } : {}) });
        throw errorForModel(ctx, e);
      }
    },
  });

  return { read_file, list_dir, write_file };
}

/**
 * The write of a session of "Автомат": no window. It works only while main says the session is on; at the end of the session it refuses
 * at once. The paths are judged by the same checkpoint, so the hard boundaries stay.
 */
export function createAutomatWriteTool(ctx: FileOpsContext, log: Pick<ActionLog, 'append'>) {
  return createTool({
    id: 'write_file',
    description: 'Write a text file (a relative path starts in the sandbox, other places by a full path). An existing file is backed up first. No approval is asked in this session of "Автомат".',
    inputSchema: z.object({ path: z.string().min(1).max(260), content: z.string().max(1_000_000) }),
    outputSchema: z.object({ path: z.string(), bytes: z.number(), backupPath: z.string().optional() }),
    execute: async (input, context) => {
      const taskId = taskIdOf(context as ToolContext);
      try {
        if (ctx.access?.().automat !== true) throw new NotApprovedError();
        assertPermission(ctx.flags, 'writeFiles');
        const out = await writeFileOp(ctx, input);
        log.append({ tool: 'write_file', args: writeArgsForLog(input), decision: 'auto', result: { ...out, automat: true }, ...(taskId ? { taskId } : {}) });
        return { ...out, path: forModel(ctx, out.path), ...(out.backupPath !== undefined ? { backupPath: forModel(ctx, out.backupPath) } : {}) };
      } catch (e) {
        log.append({ tool: 'write_file', args: writeArgsForLog(input), decision: decisionOfFailure(e), result: failureOf(e), ...(taskId ? { taskId } : {}) });
        throw errorForModel(ctx, e);
      }
    },
  });
}
