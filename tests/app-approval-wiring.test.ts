import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const main = readFileSync('src/app/main/index.ts', 'utf8');
const between = (from: string, to: string) => {
  const a = main.indexOf(from);
  const b = main.indexOf(to, a);
  expect(a, from).toBeGreaterThan(-1);
  return main.slice(a, b === -1 ? undefined : b);
};

describe('how the approval window is wired into the main process', () => {
  it('the approval channels trust the approval window ONLY (never the chat window)', () => {
    const block = between('registerApprovalIpc({', '});');
    expect(block).toContain('approvalWindow');
    expect(block).not.toContain('mainWindow');
  });

  it('the chat channels trust the chat window ONLY (never the approval window)', () => {
    const block = between('registerIpc({', 'registerApprovalIpc');
    expect(block).toContain('mainWindow');
    expect(block).not.toMatch(/getWebContents:[^\n]*approvalWindow/);
  });

  it('requests left from the last session are closed BEFORE the timer starts and before IPC accepts anything', () => {
    const abandon = main.indexOf('approvals.abandonOnStart()');
    expect(abandon).toBeGreaterThan(-1);
    expect(abandon).toBeLessThan(main.indexOf('approvals.start()'));
    expect(abandon).toBeLessThan(main.indexOf('registerIpc({'));
    expect(abandon).toBeLessThan(main.indexOf('registerApprovalIpc({'));
  });

  it('the approval window is created with the shared options factory (the same security values)', () => {
    expect(main).toContain('createApprovalWindowOptions(');
    expect(main).not.toMatch(/webPreferences\s*:/); // no hand-written webPreferences anywhere in main
  });

  it('closing the approval window hides it (not a decision) unless the app is quitting', () => {
    const block = between("win.on('close'", "win.on('closed'");
    expect(block).toContain('preventDefault()');
    expect(block).toContain('quitting');
  });

  it('the approval window never opens external links', () => {
    const block = between('function ensureApprovalWindow', 'function showApprovalWindow');
    expect(block).toMatch(/onExternalLink:\s*\(\)\s*=>\s*undefined/);
  });

  it('the approval service is told to decide through the agent client, and notices go to the chat', () => {
    const block = between('createApprovalService({', 'chat.setApprovals');
    // stage 6: the decisions go through a thin wrapper that only remembers an allow for MCP and then calls agentClient.decideApproval
    expect(block).toContain('agent: approvalAgent');
    expect(main).toMatch(/const approvalAgent = \{[\s\S]{0,600}agentClient\.decideApproval\(m\)/);
    expect(block).toContain('chat.addNotice');
    expect(block).toContain('actionLog');
  });

  it('the app asks before quitting while a request waits (any phase except idle counts as busy)', () => {
    expect(main).toMatch(/isAgentBusy:\s*\(\)\s*=>[^\n]*phase\s*!==\s*'idle'/);
  });
});
