import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { registerIpc } from '../src/app/main/ipc.js';
import { CH, INVOKE_CHANNELS, APPROVAL_INVOKE_CHANNELS, ACCESS_INVOKE_CHANNELS } from '../src/app/shared/channels.js';
import { listTools, TOOL_LABEL } from '../src/app/shared/tools.js';
import { createFileTools } from '../src/mastra/tools.js';
import { TOOL_FLAG } from '../src/security/permissions.js';
import { makeTmpProject } from './helpers.js';

// UI v2, stage 4: the status panel shows the real tool registry. The list comes from main, read-only.

describe('the tool registry that the status panel shows', () => {
  it('lists exactly the tools that the permission layer knows (TOOL_FLAG) and that the agent really has', () => {
    const p = makeTmpProject();
    try {
      const real = Object.keys(
        createFileTools(
          { readRoots: [p.sandbox], writeRoot: p.sandbox, backupDir: p.backups, flags: { readFiles: true, writeFiles: true }, now: () => new Date() },
          { append: vi.fn() },
        ),
      ).sort();
      expect(Object.keys(TOOL_FLAG).sort()).toEqual(real);
      expect(listTools().map((t) => t.id).sort()).toEqual(real);
    } finally {
      p.cleanup();
    }
  });
  it('is 3 tools today, each with a plain label and the permission it needs', () => {
    const tools = listTools();
    expect(tools).toHaveLength(3);
    for (const t of tools) {
      expect(TOOL_LABEL[t.id]).toBeTruthy();
      expect(t.label).toBe(TOOL_LABEL[t.id]);
      expect(t.needs).toBe(TOOL_FLAG[t.id] === 'writeFiles' ? 'write' : 'read');
    }
    expect(tools.find((t) => t.id === 'write_file')?.needs).toBe('write');
    expect(tools.find((t) => t.id === 'read_file')?.needs).toBe('read');
    expect(tools.find((t) => t.id === 'list_dir')?.needs).toBe('read');
  });
  it('has a label for every tool of TOOL_FLAG and none for a tool that does not exist', () => {
    expect(Object.keys(TOOL_LABEL).sort()).toEqual(Object.keys(TOOL_FLAG).sort());
  });
});

describe('the read-only channel tools:get', () => {
  const WIN = { id: 'win' };
  const good = { sender: WIN, senderFrame: { url: 'magnus://app/index.html', parent: null } };
  function setup() {
    const handlers = new Map<string, (e: any, payload: unknown) => Promise<any>>();
    registerIpc({
      ipcMain: { handle: (ch: string, fn: any) => void handlers.set(ch, fn) },
      trust: { getWebContents: () => WIN, origins: ['magnus://app'] },
      log: { error: vi.fn() },
      chat: {} as never,
      openExternal: vi.fn(),
      settings: {} as never,
      approvalWindow: { show: vi.fn() },
      permissions: {} as never,
      limits: {} as never,
      kill: {} as never,
      connections: {} as never,
      logs: {} as never,
      access: {} as never,
      accessWindow: { show: vi.fn() },
      memory: {} as never,
    consent: {} as never, usage: {} as never, models: {} as never, autostart: {} as never,
    });
    return handlers;
  }
  it('is on the list of channels of the chat window and on no other window list', () => {
    expect(INVOKE_CHANNELS).toContain(CH.toolsGet);
    expect(APPROVAL_INVOKE_CHANNELS as readonly string[]).not.toContain(CH.toolsGet);
    expect(ACCESS_INVOKE_CHANNELS as readonly string[]).not.toContain(CH.toolsGet);
  });
  it('answers the chat window with the registry', async () => {
    const r = await setup().get(CH.toolsGet)!(good, {});
    expect(r).toEqual({ ok: true, data: { tools: listTools() } });
  });
  it('refuses a foreign page, a sub frame and any payload', async () => {
    const h = setup().get(CH.toolsGet)!;
    expect((await h({ sender: WIN, senderFrame: { url: 'https://evil.example/', parent: null } }, {})).ok).toBe(false);
    expect((await h({ sender: WIN, senderFrame: { url: 'magnus://app/index.html', parent: {} } }, {})).ok).toBe(false);
    expect((await h(good, { tool: 'write_file' })).ok).toBe(false);
  });
  it('can only read: nothing about tools can be changed through it', () => {
    const src = readFileSync('src/app/preload/index.ts', 'utf8');
    expect(src).toContain('CH.toolsGet');
    expect(src).toMatch(/getTools:\s*\(\)\s*=>\s*ipcRenderer\.invoke\(CH\.toolsGet,\s*\{\}\)/);
    expect(src).not.toMatch(/setTool|enableTool|runTool/);
    expect(src).toMatch(/apiVersion:\s*18/);
  });
});
