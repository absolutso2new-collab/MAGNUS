import { describe, expect, it, vi } from 'vitest';
import { registerIpc } from '../src/app/main/ipc.js';
import { CH } from '../src/app/shared/channels.js';
import { buildComputerPreview, isComputerRequest } from '../src/app/main/computer/preview.js';

// Audit F2: a click in the main window can also widen the rights (the notes of the agent, the limits, the rights to read and write,
// level 3 settings, MCP, the browser profile). While an agent program may be running, the owner confirms such a change in the
// approval window (with the code). Without a gate (old tests, `mastra dev`) nothing changes.

const WIN = { id: 'win' };
const goodEvent = { sender: WIN, senderFrame: { url: 'magnus://app/index.html', parent: null } };
const PANEL = { entries: [], count: 0, maxEntries: 100, maxText: 500, chars: 0 };

function setup(gate?: (what: string) => Promise<boolean>) {
  const handlers = new Map<string, (e: any, payload: unknown) => Promise<any>>();
  const calls: string[] = [];
  const track = (name: string) => vi.fn(async () => (calls.push(name), undefined));
  registerIpc({
    ...(gate ? { ownerGate: gate } : {}),
    ipcMain: { handle: (ch: string, fn: never) => void handlers.set(ch, fn) },
    trust: { getWebContents: () => WIN as never, origins: ['magnus://app'] } as never,
    log: { error: vi.fn() },
    chat: {} as never,
    openExternal: vi.fn(),
    settings: {} as never,
    approvalWindow: { show: vi.fn() },
    permissions: { state: () => ({}), set: track('permissions.set') } as never,
    limits: {} as never,
    kill: { state: () => ({ stopped: false }) } as never,
    connections: {} as never,
    logs: {} as never,
    access: { state: () => ({}), setDuration: track('access.setDuration'), setSystemWrite: track('access.setSystemWrite'), setCloudFiles: track('access.setCloudFiles') } as never,
    accessWindow: { show: vi.fn() },
    memory: { panel: async () => PANEL } as never,
    proposals: { decide: track('proposals.decide'), setAutoApprove: track('proposals.setAutoApprove') } as never,
    playbooks: { decide: track('playbooks.decide') } as never,
    automat: { setSettings: track('automat.setSettings'), panel: () => ({}) } as never,
    mcp: { state: async () => ({}), setServer: track('mcp.setServer'), setTool: track('mcp.setTool'), confirmCommand: track('mcp.confirmCommand') } as never,
    consent: {} as never, usage: {} as never, models: {} as never, autostart: {} as never,
  } as never);
  return { handlers, calls };
}

const widen: [string, string, unknown, string][] = [
  ['accepting a suggested note', CH.memoryProposalDecide, { id: 1, action: 'approve' }, 'proposals.decide'],
  ['approving a playbook', CH.playbookDecide, { id: 1, action: 'approve' }, 'playbooks.decide'],
  ['turning on the auto-approval of notes', CH.memoryAutoApprove, { value: true }, 'proposals.setAutoApprove'],
  ['a longer level 3', CH.accessSettings, { durationMinutes: 480 }, 'access.setDuration'],
  ['writing to system folders', CH.accessSettings, { systemWrite: true }, 'access.setSystemWrite'],
  ['files to cloud models', CH.accessSettings, { cloudFiles: true }, 'access.setCloudFiles'],
  ['turning on the write right', CH.permissionsSet, { key: 'write', value: true }, 'permissions.set'],
  ['limits of Automat', CH.automatSettings, { steps: 500 }, 'automat.setSettings'],
  ['enabling an MCP server', CH.mcpServerSet, { id: 'roblox', enabled: true }, 'mcp.setServer'],
  ['enabling an MCP tool', CH.mcpToolSet, { id: 'roblox', tool: 'run_code', enabled: true }, 'mcp.setTool'],
  ['confirming an MCP command', CH.mcpCommandConfirm, { id: 'roblox', commandHash: 'a'.repeat(64) }, 'mcp.confirmCommand'],
];

describe('F2: widening changes from the main window go through the owner gate', () => {
  for (const [name, channel, payload, call] of widen) {
    it(`${name}: refused gate means nothing changes`, async () => {
      const gate = vi.fn(async () => false);
      const x = setup(gate);
      const r = await x.handlers.get(channel)!(goodEvent, payload);
      expect(r.ok, name).toBe(false);
      expect(gate).toHaveBeenCalledTimes(1);
      expect(x.calls).not.toContain(call);
    });
    it(`${name}: allowed gate lets it through`, async () => {
      const x = setup(async () => true);
      const r = await x.handlers.get(channel)!(goodEvent, payload);
      expect(r.ok, name).toBe(true);
      expect(x.calls).toContain(call);
    });
    it(`${name}: no gate configured keeps the old behaviour`, async () => {
      const x = setup();
      const r = await x.handlers.get(channel)!(goodEvent, payload);
      expect(r.ok, name).toBe(true);
    });
  }
  it('narrowing changes do not ask: rejecting a note, turning the auto-approval off, turning a right off', async () => {
    const gate = vi.fn(async () => false);
    const x = setup(gate);
    expect((await x.handlers.get(CH.memoryProposalDecide)!(goodEvent, { id: 1, action: 'reject' })).ok).toBe(true);
    expect((await x.handlers.get(CH.memoryAutoApprove)!(goodEvent, { value: false })).ok).toBe(true);
    expect((await x.handlers.get(CH.permissionsSet)!(goodEvent, { key: 'write', value: false })).ok).toBe(true);
    expect((await x.handlers.get(CH.accessSettings)!(goodEvent, { systemWrite: false })).ok).toBe(true);
    expect(gate).not.toHaveBeenCalled();
  });
});

describe('F2: the request in the approval window', () => {
  it('"setting_change" is a request of main with its own title and the text of the change', () => {
    expect(isComputerRequest('setting_change')).toBe(true);
    const p = buildComputerPreview('setting_change', { what: 'Включить право «Запись»' });
    expect(p.title).toMatch(/изменение настройки/i);
    expect(p.rawArgs).toContain('Включить право «Запись»');
    expect(p.allowable).toBe(true);
  });
});

describe('F2: main gives the gate its rule', () => {
  it('the gate asks only while an agent program may be running, through the approval window', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync('src/app/main/index.ts', 'utf8');
    expect(src).toContain("ownerGate: async (what) => !challengeRequired() || (await stack.ask.ask({ runId: 'automat', private: false, tool: 'setting_change', args: { what } })) === 'allow',");
  });
});
