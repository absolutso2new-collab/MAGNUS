import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const main = readFileSync('src/app/main/index.ts', 'utf8');
const between = (from: string, to: string) => {
  const a = main.indexOf(from);
  const b = main.indexOf(to, a);
  expect(a, from).toBeGreaterThan(-1);
  return main.slice(a, b === -1 ? undefined : b);
};

describe('how the access window is wired into the main process', () => {
  it('the access channels trust the access window ONLY (never the chat window or the approval window)', () => {
    const block = between('registerAccessIpc({', '});');
    expect(block).toContain('accessWindow');
    expect(block).not.toContain('mainWindow');
    expect(block).not.toContain('approvalWindow');
  });

  it('the chat channels never trust the access window', () => {
    const block = between('registerIpc({', 'registerApprovalIpc');
    expect(block).not.toMatch(/getWebContents:[^\n]*accessWindow/);
  });

  it('the access window is created with the shared options factory and hidden, not closed, when the owner closes it', () => {
    expect(main).toContain('createAccessWindowOptions(');
    expect(main).not.toMatch(/webPreferences\s*:/);
    const block = between('function ensureAccessWindow', 'function showAccessWindow');
    expect(block).toContain('preventDefault()');
    expect(block).toContain('quitting');
    expect(block).toMatch(/onExternalLink:\s*\(\)\s*=>\s*undefined/);
  });

  it('the folder dialog is opened by main on the access window, for directories only, and the path never comes from a page', () => {
    const block = between('async function pickAccessFolder', '\n}\n');
    expect(block).toContain('showOpenDialog');
    expect(block).toContain("'openDirectory'");
    expect(block).not.toMatch(/multiSelections|openFile|createDirectory/);
  });

  it('the service is built from the one zone configuration of the project and starts at level 1 (load does not read a level)', () => {
    const block = between('createAccessService({', 'await access.load()');
    // stage 5: the zones of the project root, plus the install folder when the app is installed (it only adds to the forbidden list)
    expect(block).toMatch(/zones:\s*zonesNow/);
    expect(readFileSync('src/app/main/index.ts', 'utf8')).toContain('const zonesNow = () => protectCodeRoot(defaultZoneConfig(appRoot), roots);');
    expect(block).toContain('actionLog');
    expect(block).toMatch(/isStopped:\s*\(\)\s*=>\s*killService\?\.state\(\)\.stopped/);
  });

  it('the kill switch is given the access service, so a kill returns the level to 1', () => {
    const block = between('createKillService({', 'killService = kill');
    expect(block).toContain('access');
  });

  it('level 3: the one-hour timer lives in main (a ticking interval) and is stopped with the app', () => {
    expect(main).toMatch(/setInterval\(\s*\(\)\s*=>\s*\{\s*access\.tick\(\)/);
    expect(main).toMatch(/clearInterval\(accessTimer\)/);
  });

  it('level 3: both clocks are given to the service, the wall one and the monotonic one', () => {
    const block = between('createAccessService({', 'await access.load()');
    expect(block).toMatch(/now:\s*\(\)\s*=>\s*Date\.now\(\)/);
    expect(block).toMatch(/monoNow:\s*\(\)\s*=>\s*performance\.now\(\)/);
  });

  it('level 3: a Windows notification 5 minutes before the end, with no text from a model or a page', () => {
    const block = between('createAccessService({', 'await access.load()');
    expect(block).toContain('onExpiring');
    expect(block).toContain('Notification');
  });

  it('every level change closes the waiting writes outside the sandbox and tells the running agent', () => {
    const block = between('createAccessService({', 'await access.load()');
    expect(block).toContain('agentClient.setAccess(');
    expect(block).toContain("closeOutsideSandbox('level_changed')");
  });

  it('a renewal of level 3 (no level change) still sends the new deadline to the running agent', () => {
    const block = between('onChange: (state: AccessState)', 'log: scrubbedLog');
    expect(block).toContain('agentClient.setAccess(accessForAgent())');
  });

  it('the chat window gets the Stop channel; it is bound to the service with the fixed source "button"', () => {
    const ipc = readFileSync('src/app/main/ipc.ts', 'utf8');
    expect(ipc).toMatch(/CH\.accessStop[\s\S]{0,300}stop\('button'\)/);
  });

  it('every change of the access state reaches both the access window and the chat window', () => {
    const block = between('createAccessService({', 'await access.load()');
    expect(block).toContain('CH.accessEvent');
  });
});
