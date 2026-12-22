import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { redact } from '../../../core/redact.js';
import { filterSecrets } from '../../../security/secret-filter.js';
import type { ActionLog } from '../../../security/action-log.js';
import { hashToolArgs } from '../../../security/approval-hash.js';
import { CLASS_LABEL, MCP_WRAP_CLOSE, MCP_WRAP_OPEN, TOOL_CLASSES, type McpCallMessage, type McpPromptTool, type McpServerEntry, type McpServerInfo, type McpState, type ServerState, type ToolClass } from '../../shared/mcp.js';
import type { Logger } from '../agent-client.js';
import { buildMcpEnv, type Launcher, type McpProcess } from './process.js';
import { buildRobloxPreset, commandHashOf, ROBLOX_ID } from './roblox-preset.js';
import { createRpcClient, RpcError, type RpcClient } from './rpc.js';
import { validateAgainstSchema } from './schema-check.js';

const STORE_KEY = 'mcp_servers';
const PROTOCOL_VERSION = '2025-06-18';
const MAX_TOOLS = 200;

const entrySchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/),
  title: z.string().max(100),
  command: z.string().min(1).max(500),
  args: z.array(z.string().max(1000)).max(20),
  cwd: z.string().max(500),
  envAllow: z.array(z.string().max(60)).max(10),
  commandHash: z.string().length(64),
  enabled: z.boolean(),
  tools: z.array(z.object({ name: z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/), cls: z.enum(TOOL_CLASSES), enabled: z.boolean(), note: z.string().max(200).optional(), dataLabel: z.enum(['public', 'private']).optional() })).max(MAX_TOOLS),
  preset: z.string().max(40).optional(),
  studioId: z.string().max(100).optional(),
  warning: z.string().max(500).optional(),
});

export interface McpLimits {
  startTimeoutMs: number;
  callTimeoutMs: number;
  /** Text returned to the model from one call. */
  maxResultChars: number;
  /** One protocol message from the server. */
  maxMessageBytes: number;
  /** Starts that failed in a row before the server is left alone until the owner acts. */
  maxFailures: number;
}
export const DEFAULT_LIMITS: McpLimits = { startTimeoutMs: 20_000, callTimeoutMs: 120_000, maxResultChars: 40_000, maxMessageBytes: 2 * 1024 * 1024, maxFailures: 3 };

export interface McpManagerDeps {
  store: { getRaw(key: string): Promise<string | undefined>; setRaw(key: string, value: string): Promise<void> };
  launcher: Launcher;
  parentEnv: Record<string, string | undefined>;
  /** Folder for the working directories and temp folders of the servers. */
  dataDir: string;
  fileExists: (p: string) => boolean;
  actionLog: Pick<ActionLog, 'append'>;
  log: Logger;
  isStopped: () => boolean;
  permissions: () => { read: boolean; write: boolean };
  /** 1, 2 or 3 now. */
  accessLevel: () => number;
  /** Is there a one-time approval of the owner for exactly this call? Used up by asking. */
  consumeApproval: (runId: string, toolCallId: string, argsHash: string) => boolean;
  /** Level 3 with the owner's switch: results of MCP may go to a cloud model (the filter of secrets is applied to them). */
  cloudSeesResults?: () => boolean;
  /** Why the agent may not use MCP right now (private/cloud rules are decided by the caller); '' = may. */
  now?: () => number;
  limits?: Partial<McpLimits>;
  /** Names of the secrets to scrub from results (keys of the app). */
  secrets?: () => readonly (string | undefined)[];
}

interface Live {
  proc: McpProcess;
  rpc: RpcClient;
  schemas: Map<string, unknown>;
  offered: Set<string>;
}

export type CallOutcome = { ok: true; text: string } | { ok: false; text: string };

/** Splits "server.tool" at the first dot (server ids have no dots; tool names may). */
export function splitQualified(q: string): { server: string; tool: string } | undefined {
  const i = q.indexOf('.');
  if (i < 1 || i === q.length - 1) return undefined;
  return { server: q.slice(0, i), tool: q.slice(i + 1) };
}

export function createMcpManager(deps: McpManagerDeps) {
  const limits: McpLimits = { ...DEFAULT_LIMITS, ...deps.limits };
  const now = deps.now ?? (() => Date.now());
  let entries: McpServerEntry[] = [];
  const live = new Map<string, Live>();
  const starting = new Map<string, Promise<Live>>();
  const states = new Map<string, { state: ServerState; reason?: string }>();
  const failures = new Map<string, number>();
  let generation = 0; // bumps on every stopAll: a start that finishes after a stop throws its process away

  const journal = (e: Parameters<ActionLog['append']>[0]) => {
    try {
      deps.actionLog.append(e);
    } catch (err) {
      deps.log.error('mcp: the journal could not be written', { error: err instanceof Error ? err.message : String(err) });
    }
  };
  const entryOf = (id: string) => entries.find((e) => e.id === id);
  const setState = (id: string, state: ServerState, reason?: string) => states.set(id, reason ? { state, reason } : { state });
  const save = async () => deps.store.setRaw(STORE_KEY, JSON.stringify(entries));
  const isChanged = (e: McpServerEntry) => commandHashOf(e) !== e.commandHash;

  async function load(): Promise<void> {
    try {
      const raw = await deps.store.getRaw(STORE_KEY);
      entries = raw ? z.array(entrySchema).max(10).parse(JSON.parse(raw)) : [];
    } catch {
      entries = []; // damaged: fail closed, nothing is connected
      deps.log.warn('mcp: the saved list of servers is damaged and was ignored');
    }
    // every server starts "off" after a restart of the app, whatever was saved
    for (const e of entries) {
      e.enabled = false;
      setState(e.id, 'off');
    }
  }

  async function stopOne(id: string, why: string): Promise<void> {
    const l = live.get(id);
    live.delete(id);
    if (l) {
      l.rpc.close(why);
      await l.proc.kill().catch(() => undefined);
    }
    if (states.get(id)?.state !== 'error') setState(id, 'off');
  }

  /** Stops every server process. Used by the kill switch, quitting the app and switching to private mode. */
  async function stopAll(why: string): Promise<void> {
    generation++;
    const ids = [...live.keys()];
    await Promise.all(ids.map((id) => stopOne(id, why)));
    for (const [id, p] of starting) {
      starting.delete(id);
      void p.then((l) => l.proc.kill()).catch(() => undefined);
    }
    if (ids.length > 0) journal({ tool: 'mcp:stop', args: { servers: ids.length, why }, decision: 'auto', result: 'stopped' });
  }

  async function startServer(e: McpServerEntry): Promise<Live> {
    if (isChanged(e)) throw new Error('Команда запуска изменилась. Подтвердите новую команду на экране «Инструменты (MCP)».');
    if ((failures.get(e.id) ?? 0) >= limits.maxFailures) throw new Error('Сервер несколько раз подряд не запустился. Нажмите «Проверить подключение», когда исправите причину.');
    const gen = generation;
    const tempDir = path.join(deps.dataDir, 'mcp', e.id, 'tmp');
    const cwd = path.join(deps.dataDir, 'mcp', e.id, 'work');
    mkdirSync(tempDir, { recursive: true });
    mkdirSync(cwd, { recursive: true });
    setState(e.id, 'starting');
    const proc = deps.launcher({ command: e.command, args: e.args, cwd, env: buildMcpEnv(deps.parentEnv, { tempDir, extra: e.envAllow }) });
    const rpc = createRpcClient({
      send: (line) => proc.write(line),
      maxLineBytes: limits.maxMessageBytes,
      defaultTimeoutMs: limits.callTimeoutMs,
      onRefused: (method) => journal({ tool: `mcp:${e.id}`, args: { serverRequest: method }, decision: 'denied', result: 'server request refused' }),
    });
    proc.onStdout((c) => rpc.feed(c));
    const l: Live = { proc, rpc, schemas: new Map(), offered: new Set() };
    proc.onExit((code) => {
      rpc.close('Процесс сервера завершился');
      if (live.get(e.id)?.proc === proc) {
        live.delete(e.id);
        failures.set(e.id, (failures.get(e.id) ?? 0) + 1);
        setState(e.id, 'error', `Процесс сервера завершился (код ${String(code)}).`);
        journal({ tool: `mcp:${e.id}`, args: { event: 'exited', code }, decision: 'error', result: 'server process ended' });
      }
    });
    try {
      await rpc.request(
        'initialize',
        { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'magnus', version: '0.1.0' } },
        limits.startTimeoutMs,
      );
      rpc.notify('notifications/initialized');
      let cursor: string | undefined;
      for (let page = 0; page < 5; page++) {
        const res = (await rpc.request('tools/list', cursor ? { cursor } : {}, limits.startTimeoutMs)) as { tools?: unknown; nextCursor?: unknown } | undefined;
        if (!Array.isArray(res?.tools)) throw new RpcError('bad_message', 'The server returned a wrong list of tools');
        for (const t of res.tools.slice(0, MAX_TOOLS)) {
          const tool = t as { name?: unknown; inputSchema?: unknown };
          if (typeof tool.name === 'string' && l.offered.size < MAX_TOOLS) {
            l.offered.add(tool.name);
            l.schemas.set(tool.name, tool.inputSchema);
          }
        }
        cursor = typeof res.nextCursor === 'string' && res.nextCursor !== '' ? res.nextCursor : undefined;
        if (!cursor) break;
      }
    } catch (err) {
      rpc.close('start failed');
      await proc.kill().catch(() => undefined);
      failures.set(e.id, (failures.get(e.id) ?? 0) + 1);
      throw err;
    }
    if (gen !== generation) {
      await proc.kill().catch(() => undefined);
      throw new Error('Остановлено');
    }
    live.set(e.id, l);
    failures.set(e.id, 0);
    setState(e.id, 'running');
    return l;
  }

  function ensure(e: McpServerEntry): Promise<Live> {
    const have = live.get(e.id);
    if (have && !have.rpc.isClosed()) return Promise.resolve(have);
    let p = starting.get(e.id);
    if (!p) {
      p = startServer(e)
        .catch((err) => {
          const reason = err instanceof RpcError && err.kind === 'timeout' ? 'Сервер не ответил при запуске.' : err instanceof Error ? err.message.slice(0, 200) : 'Не удалось запустить.';
          setState(e.id, 'error', reason);
          throw err;
        })
        .finally(() => starting.delete(e.id));
      starting.set(e.id, p);
    }
    return p;
  }

  const classOf = (e: McpServerEntry, tool: string) => e.tools.find((t) => t.name === tool);

  function deny(q: string, cls: ToolClass | '?', decision: 'denied' | 'killed' | 'error' | 'timeout', why: string, userText: string, runId?: string): CallOutcome {
    journal({ tool: `mcp:${q}`, args: { class: cls, ms: 0 }, decision, result: { reason: why }, ...(runId ? { taskId: runId } : {}) });
    return { ok: false, text: userText };
  }

  /** Wraps the answer of a tool as untrusted data. The markers are removed from the answer itself first. */
  function wrap(q: string, body: string): string {
    const clean = body.split(MCP_WRAP_OPEN).join('').split(MCP_WRAP_CLOSE).join('');
    return `${MCP_WRAP_OPEN}\nИсточник: ${q}\n${clean}\n${MCP_WRAP_CLOSE}`;
  }

  function resultText(res: unknown): { text: string; isError: boolean } {
    const r = res as { content?: unknown; isError?: unknown } | null;
    if (!r || !Array.isArray(r.content)) throw new RpcError('bad_message', 'The result has no content');
    const parts: string[] = [];
    for (const c of r.content.slice(0, 50)) {
      const part = c as { type?: unknown; text?: unknown; data?: unknown };
      if (part.type === 'text' && typeof part.text === 'string') parts.push(part.text);
      else if (part.type === 'image' && typeof part.data === 'string') parts.push(`[изображение, ${Math.round((part.data.length * 3) / 4)} байт: не передаётся модели]`);
      else parts.push('[вложение этого типа не передаётся]');
    }
    return { text: parts.join('\n'), isError: r.isError === true };
  }

  async function call(msg: McpCallMessage): Promise<CallOutcome> {
    const q = msg.tool;
    const t0 = now();
    const q2 = splitQualified(q);
    if (deps.isStopped()) return deny(q, '?', 'killed', 'stopped', 'Аварийная остановка включена: инструменты MCP недоступны.', msg.runId);
    const e = q2 ? entryOf(q2.server) : undefined;
    const tool = e && q2 ? classOf(e, q2.tool) : undefined;
    if (!e || !q2 || !tool || !tool.enabled) return deny(q, '?', 'denied', 'not in the allowlist', `Инструмент «${q}» не разрешён владельцем.`, msg.runId);
    if (!e.enabled) return deny(q, tool.cls, 'denied', 'server off', `Сервер «${e.title}» выключен.`, msg.runId);
    if ((msg.via === 'read') !== (tool.cls === 'read')) return deny(q, tool.cls, 'denied', 'wrong channel', `Инструмент «${q}» (${CLASS_LABEL[tool.cls]}) вызван не тем способом.`, msg.runId);
    // a tool the owner's preset marks "public" may answer a run that can use the cloud, but never one that already holds private data
    const label = tool.dataLabel ?? 'private';
    if (!msg.localOnly && deps.cloudSeesResults?.() !== true && (label !== 'public' || msg.holdsPrivate === true)) {
      return deny(q, tool.cls, 'denied', 'cloud run', `Результаты MCP не передаются облачным моделям. Включите «Приватно» или выключите «Облако», чтобы использовать «${q}».`, msg.runId);
    }
    const perm = deps.permissions();
    if (tool.cls === 'read' ? !perm.read : !perm.write) return deny(q, tool.cls, 'denied', 'permission off', `Нужное право (${tool.cls === 'read' ? 'Чтение' : 'Запись'}) выключено.`, msg.runId);
    if (tool.cls !== 'read' && deps.accessLevel() < 2) return deny(q, tool.cls, 'denied', 'level 1', `На уровне доступа 1 действия «${CLASS_LABEL[tool.cls]}» через MCP недоступны. Включите уровень 2 или 3 в окне доступа.`, msg.runId);
    if (e.preset === 'roblox-studio' && q2.tool !== 'list_roblox_studios') {
      if (!e.studioId) return deny(q, tool.cls, 'denied', 'no studio chosen', 'Сначала выберите Studio на экране «Инструменты (MCP)».', msg.runId);
      if (msg.args['studio_id'] !== e.studioId) return deny(q, tool.cls, 'denied', 'studio_id mismatch', 'studio_id не совпадает с выбранной владельцем Studio.', msg.runId);
    }
    if (tool.cls !== 'read') {
      // the hash is recomputed here from the real arguments: what the owner saw is what runs, once
      const hash = hashToolArgs('mcp_act', { tool: q, args: msg.args });
      if (!msg.toolCallId || !deps.consumeApproval(msg.runId, msg.toolCallId, hash)) {
        return deny(q, tool.cls, 'denied', 'no approval', 'Нет одобрения владельца для этого вызова. Ничего не выполнено.', msg.runId);
      }
    }
    let l: Live;
    try {
      l = await ensure(e);
    } catch (err) {
      return deny(q, tool.cls, 'error', 'start failed', `Сервер «${e.title}» не запущен: ${err instanceof Error ? err.message.slice(0, 160) : 'ошибка'}`, msg.runId);
    }
    if (!l.offered.has(q2.tool)) return deny(q, tool.cls, 'denied', 'not offered by server', `Сервер не предлагает инструмент «${q}».`, msg.runId);
    const problems = validateAgainstSchema(msg.args, l.schemas.get(q2.tool));
    if (problems.length > 0) return deny(q, tool.cls, 'denied', 'arguments do not fit the schema', `Аргументы не подходят: ${problems.slice(0, 3).join('; ')}`, msg.runId);
    try {
      const res = await l.rpc.request('tools/call', { name: q2.tool, arguments: msg.args }, limits.callTimeoutMs);
      let { text, isError } = resultText(res);
      text = redact(text, deps.secrets?.() ?? []);
      if (!msg.localOnly) text = filterSecrets(text, { known: deps.secrets?.() ?? [] });
      const bytes = Buffer.byteLength(text, 'utf8');
      if (text.length > limits.maxResultChars) text = `${text.slice(0, limits.maxResultChars)}\n[ответ обрезан: ${text.length} знаков]`;
      journal({ tool: `mcp:${q}`, args: { class: tool.cls, ms: now() - t0 }, decision: isError ? 'error' : tool.cls === 'read' ? 'auto' : 'approved', result: { bytes }, taskId: msg.runId });
      return { ok: !isError, text: wrap(q, text) };
    } catch (err) {
      const kind = err instanceof RpcError ? err.kind : 'error';
      const text = kind === 'timeout' ? 'Сервер не ответил вовремя.' : kind === 'too_large' ? 'Ответ сервера слишком большой и отброшен.' : kind === 'closed' ? 'Сервер остановлен.' : 'Сервер вернул ошибку.';
      journal({ tool: `mcp:${q}`, args: { class: tool.cls, ms: now() - t0 }, decision: kind === 'timeout' ? 'timeout' : kind === 'closed' ? 'killed' : 'error', result: { reason: kind }, taskId: msg.runId });
      if (kind === 'too_large') await stopOne(e.id, 'too large'); // the connection is no longer in step
      return { ok: false, text };
    }
  }

  function info(e: McpServerEntry): McpServerInfo {
    const st = states.get(e.id) ?? { state: 'off' as ServerState };
    const l = live.get(e.id);
    const changed = isChanged(e);
    return {
      id: e.id,
      name: e.title,
      state: changed ? 'error' : st.state,
      ...(changed ? { reason: 'Команда запуска изменилась. Подтвердите её, иначе сервер не запустится.' } : st.reason ? { reason: st.reason } : {}),
      enabled: e.enabled,
      commandLine: [e.command, ...e.args].join(' '),
      commandChanged: changed,
      commandHash: commandHashOf(e),
      tools: e.tools.map((t) => ({ ...t, needsApproval: t.cls !== 'read', offered: l ? l.offered.has(t.name) : false })),
      ...(e.studioId !== undefined ? { studioId: e.studioId } : {}),
      ...(e.warning ? { warning: e.warning } : {}),
    };
  }

  const audit = (what: string, args: Record<string, unknown>) => journal({ tool: `mcp:${what}`, args, decision: 'auto', result: 'changed' });

  return {
    load,
    stopAll,
    async state(blockedNow: string): Promise<McpState> {
      const r = buildRobloxPreset(deps.parentEnv, deps.fileExists, '');
      const have = entryOf(ROBLOX_ID) !== undefined;
      return {
        servers: entries.map(info),
        presets: have ? [] : [{ id: 'roblox-studio', title: 'Roblox Studio (официальный)', available: r.available, note: r.note }],
        blockedNow,
      };
    },
    async addRobloxPreset(): Promise<void> {
      if (deps.isStopped() || entryOf(ROBLOX_ID)) return;
      const r = buildRobloxPreset(deps.parentEnv, deps.fileExists, path.join(deps.dataDir, 'mcp', ROBLOX_ID, 'work'));
      if (!r.entry) throw new Error(r.note);
      entries.push(r.entry);
      setState(ROBLOX_ID, 'off');
      await save();
      audit('add', { server: ROBLOX_ID });
    },
    async setServerEnabled(id: string, enabled: boolean): Promise<void> {
      const e = entryOf(id);
      if (!e || deps.isStopped()) return;
      e.enabled = enabled;
      if (enabled) failures.set(id, 0);
      else await stopOne(id, 'switched off');
      if (!enabled) setState(id, 'off');
      await save();
      audit('server', { server: id, enabled });
    },
    async setToolEnabled(id: string, tool: string, enabled: boolean): Promise<void> {
      const t = entryOf(id)?.tools.find((x) => x.name === tool);
      if (!t || deps.isStopped()) return;
      t.enabled = enabled;
      await save();
      audit('tool', { server: id, tool, enabled, class: t.cls });
    },
    async setStudio(id: string, studioId: string): Promise<void> {
      const e = entryOf(id);
      if (!e || e.preset !== 'roblox-studio' || deps.isStopped()) return;
      e.studioId = studioId;
      await save();
      audit('studio', { server: id });
    },
    /** The owner confirmed the CURRENT command (the hash shown on the screen must be the one now computed). */
    async confirmCommand(id: string, hash: string): Promise<boolean> {
      const e = entryOf(id);
      if (!e || deps.isStopped() || commandHashOf(e) !== hash) return false;
      e.commandHash = hash;
      failures.set(id, 0);
      await save();
      audit('command', { server: id });
      return true;
    },
    /** Test hook and "edit" path: changing the command does NOT confirm it. */
    async _changeCommand(id: string, command: string, args: string[]): Promise<void> {
      const e = entryOf(id);
      if (!e) return;
      e.command = command;
      e.args = args;
      await stopOne(id, 'command changed');
      await save();
    },
    /** "Проверить подключение": start, list the tools, and report. Never calls a tool. */
    async check(id: string): Promise<{ ok: boolean; text: string }> {
      const e = entryOf(id);
      if (!e) return { ok: false, text: 'Сервер не найден.' };
      if (deps.isStopped()) return { ok: false, text: 'Аварийная остановка включена.' };
      failures.set(id, 0);
      try {
        const l = await ensure(e);
        const known = e.tools.filter((t) => l.offered.has(t.name)).length;
        journal({ tool: `mcp:check`, args: { server: id, offered: l.offered.size }, decision: 'auto', result: 'ok' });
        return { ok: true, text: `Работает. Сервер предлагает ${l.offered.size} инструментов, из вашего списка среди них ${known}.` };
      } catch (err) {
        const text = err instanceof RpcError && err.kind === 'timeout' ? 'Сервер не ответил вовремя.' : err instanceof Error ? err.message.slice(0, 200) : 'Не удалось запустить.';
        journal({ tool: `mcp:check`, args: { server: id }, decision: 'error', result: { reason: err instanceof RpcError ? err.kind : 'start' } });
        return { ok: false, text };
      }
    },
    /** The owner asks which Studios are connected (the owner picks one; nothing is guessed). Calls only list_roblox_studios. */
    async listStudios(id: string): Promise<{ ok: boolean; text: string }> {
      const e = entryOf(id);
      if (!e || e.preset !== 'roblox-studio') return { ok: false, text: 'Это действие есть только у Roblox Studio.' };
      if (deps.isStopped()) return { ok: false, text: 'Аварийная остановка включена.' };
      if (!e.enabled) return { ok: false, text: 'Сначала включите сервер.' };
      try {
        const l = await ensure(e);
        if (!l.offered.has('list_roblox_studios')) return { ok: false, text: 'Сервер не предлагает list_roblox_studios.' };
        const { text } = resultText(await l.rpc.request('tools/call', { name: 'list_roblox_studios', arguments: {} }, limits.callTimeoutMs));
        journal({ tool: 'mcp:roblox.list_roblox_studios', args: { class: 'read', owner: true }, decision: 'auto', result: { bytes: text.length } });
        // shown to the owner as plain text; control characters are dropped, nothing from it is executed
        return { ok: true, text: text.replace(/[ ---]+/g, ' ').slice(0, 2000) };
      } catch (err) {
        return { ok: false, text: err instanceof RpcError && err.kind === 'timeout' ? 'Сервер не ответил вовремя.' : 'Не удалось получить список.' };
      }
    },
    /** What the prompt tells the model: only enabled tools of enabled servers, with OUR descriptions. */
    promptTools(): { tools: McpPromptTool[]; notes: string[] } {
      const tools: McpPromptTool[] = [];
      const notes: string[] = [];
      for (const e of entries) {
        if (!e.enabled || isChanged(e)) continue;
        for (const t of e.tools) if (t.enabled) tools.push({ name: `${e.id}.${t.name}`, cls: t.cls, description: (t.note ?? '').slice(0, 300) });
        if (e.preset === 'roblox-studio') notes.push(e.studioId ? `${e.id}: use studio_id "${e.studioId}" in every ${e.id} call (chosen by the owner).` : `${e.id}: no Studio is chosen yet; only ${e.id}.list_roblox_studios works.`);
      }
      return { tools: tools.slice(0, 100), notes };
    },
    /** Class and title of "server.tool" for the approval window (undefined = not on the list). */
    describe(q: string): { cls: ToolClass; server: string; tool: string } | undefined {
      const p = splitQualified(q);
      const t = p ? classOf(entryOf(p.server) ?? ({ tools: [] } as unknown as McpServerEntry), p.tool) : undefined;
      return p && t ? { cls: t.cls, server: p.server, tool: p.tool } : undefined;
    },
    call,
    anyEnabled: () => entries.some((e) => e.enabled),
    runningCount: () => live.size,
    /** Test hook. */
    _entries: () => entries,
  };
}

export type McpManager = ReturnType<typeof createMcpManager>;
