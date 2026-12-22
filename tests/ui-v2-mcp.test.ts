import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { registerIpc } from '../src/app/main/ipc.js';
import { ACCESS_INVOKE_CHANNELS, APPROVAL_INVOKE_CHANNELS, CH, INVOKE_CHANNELS } from '../src/app/shared/channels.js';
import { mcpState } from '../src/app/shared/mcp.js';

// Stage 6: the MCP channels. Only the chat window may call them; none of them carries a command, a path or an argument of a tool.

const MCP_CHANNELS = [CH.mcpGet, CH.mcpServerSet, CH.mcpToolSet, CH.mcpCheck, CH.mcpPresetAdd, CH.mcpCommandConfirm, CH.mcpStudioSet, CH.mcpStudiosList];

describe('the empty MCP state', () => {
  it('has no servers, no presets and nothing blocked', () => {
    expect(mcpState()).toEqual({ servers: [], presets: [], blockedNow: '' });
  });
});

describe('the MCP channels', () => {
  const WIN = { id: 'win' };
  const good = { sender: WIN, senderFrame: { url: 'magnus://app/index.html', parent: null } };
  function setup(withMcp = true) {
    const handlers = new Map<string, (e: any, payload: unknown) => Promise<any>>();
    const mcp = {
      state: vi.fn(async () => mcpState()),
      setServer: vi.fn(async () => undefined),
      setTool: vi.fn(async () => undefined),
      check: vi.fn(async () => ({ ok: true, text: 'ok' })),
      addPreset: vi.fn(async () => undefined),
      confirmCommand: vi.fn(async () => true),
      setStudio: vi.fn(async () => undefined),
      listStudios: vi.fn(async () => ({ ok: true, text: 'x' })),
    };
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
      consent: {} as never,
      usage: {} as never,
      models: {} as never,
      autostart: {} as never,
      ...(withMcp ? { mcp } : {}),
    });
    return { handlers, mcp };
  }
  it('are on the chat window list only', () => {
    for (const ch of MCP_CHANNELS) {
      expect(INVOKE_CHANNELS).toContain(ch);
      expect(APPROVAL_INVOKE_CHANNELS as readonly string[]).not.toContain(ch);
      expect(ACCESS_INVOKE_CHANNELS as readonly string[]).not.toContain(ch);
    }
  });
  it('without a manager the screen shows the empty state and every switch does nothing', async () => {
    const { handlers } = setup(false);
    expect(await handlers.get(CH.mcpGet)!(good, {})).toEqual({ ok: true, data: mcpState() });
  });
  it('refuse a foreign page and a sub frame', async () => {
    const { handlers, mcp } = setup();
    for (const ch of MCP_CHANNELS) {
      const h = handlers.get(ch)!;
      expect((await h({ sender: WIN, senderFrame: { url: 'https://evil.example/', parent: null } }, {})).ok).toBe(false);
      expect((await h({ sender: { id: 'other' }, senderFrame: { url: 'magnus://app/index.html', parent: null } }, {})).ok).toBe(false);
      expect((await h({ sender: WIN, senderFrame: { url: 'magnus://app/index.html', parent: {} } }, {})).ok).toBe(false);
    }
    expect(mcp.setServer).not.toHaveBeenCalled();
  });
  it('accept exactly their fields: no command, no arguments, no extra field', async () => {
    const { handlers, mcp } = setup();
    expect((await handlers.get(CH.mcpGet)!(good, { command: 'npx x' })).ok).toBe(false);
    expect((await handlers.get(CH.mcpServerSet)!(good, { id: 'roblox', enabled: true, command: 'calc.exe' })).ok).toBe(false);
    expect((await handlers.get(CH.mcpServerSet)!(good, { id: '../x', enabled: true })).ok).toBe(false);
    expect((await handlers.get(CH.mcpPresetAdd)!(good, { preset: 'something-else' })).ok).toBe(false);
    expect((await handlers.get(CH.mcpPresetAdd)!(good, { preset: 'roblox-studio', command: 'x' })).ok).toBe(false);
    expect((await handlers.get(CH.mcpStudioSet)!(good, { id: 'roblox', studioId: 'a b; rm' })).ok).toBe(false);
    expect(mcp.setServer).not.toHaveBeenCalled();
    expect(mcp.addPreset).not.toHaveBeenCalled();
    expect((await handlers.get(CH.mcpServerSet)!(good, { id: 'roblox', enabled: true })).ok).toBe(true);
    expect(mcp.setServer).toHaveBeenCalledWith('roblox', true);
    expect((await handlers.get(CH.mcpCommandConfirm)!(good, { id: 'roblox', commandHash: 'a'.repeat(64) })).ok).toBe(true);
    expect(mcp.confirmCommand).toHaveBeenCalledWith('roblox', 'a'.repeat(64));
  });
  it('no page code can add a server with its own command or call a tool', () => {
    for (const file of ['src/app/shared/channels.ts', 'src/app/preload/index.ts', 'src/app/main/ipc.ts', 'src/app/renderer/components/McpScreen.tsx']) {
      expect(readFileSync(file, 'utf8'), file).not.toMatch(/mcp(Add|Connect|Start|Run|Install|Remove|Call)\b|child_process|utilityProcess|spawn\(|fork\(/);
    }
    expect(readFileSync('src/app/shared/channels.ts', 'utf8')).not.toMatch(/mcp:(call|run|start|install|connect)/);
  });
});
