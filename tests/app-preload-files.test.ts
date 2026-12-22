import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CH } from '../src/app/shared/channels.js';

const read = (f: string) => readFileSync(f, 'utf8');

describe('preload scripts', () => {
  it('the approval preload uses exactly the channel names of the shared list', () => {
    const src = read('src/app/preload/approval.ts');
    expect(src).toContain(`'${CH.approvalSnapshot}'`);
    expect(src).toContain(`'${CH.approvalDecide}'`);
    expect(src).toContain(`'${CH.approvalEvent}'`);
    expect(src).toContain(`'${CH.approvalKill}'`);
  });

  it('the chat preload uses the kill switch channel names of the shared list', () => {
    const src = read('src/app/preload/index.ts');
    for (const ch of [CH.killGet, CH.killTrigger, CH.killResume, CH.killRetryHotkey, CH.killWaiveHotkey, CH.killEvent]) expect(src).toContain('CH.' + Object.entries(CH).find(([, v]) => v === ch)![0]);
  });

  it('the chat preload uses the connections channel names of the shared list, and the approval preload none of them', () => {
    const chat = read('src/app/preload/index.ts');
    const approval = read('src/app/preload/approval.ts');
    for (const name of ['connectionsGet', 'connectionsSet', 'connectionsRemove', 'connectionsProbe', 'connectionsEvent', 'logsList', 'logsRead']) {
      expect(chat).toContain(`CH.${name}`);
      expect(approval).not.toContain(CH[name as keyof typeof CH]);
    }
  });

  it('the approval preload exposes no chat channel, and the chat preload exposes no approval decision channel', () => {
    const approval = read('src/app/preload/approval.ts');
    const chat = read('src/app/preload/index.ts');
    for (const ch of [CH.chatSend, CH.chatStop, CH.chatHistory, CH.privateSet]) expect(approval).not.toContain(ch);
    expect(chat).not.toContain('approvalDecide');
    expect(chat).not.toContain('approvalSnapshot');
    expect(chat).not.toContain('approval:decide');
  });

  it('the access preload uses exactly the access channel names of the shared list and no chat, approval or kill channel', () => {
    const src = read('src/app/preload/access.ts');
    for (const ch of [CH.accessState, CH.accessPick, CH.accessRemove, CH.accessRequest, CH.accessConfirm, CH.accessCancel, CH.accessDisable, CH.accessEvent]) expect(src).toContain(`'${ch}'`);
    for (const ch of [CH.chatSend, CH.chatStop, CH.chatHistory, CH.privateSet, CH.approvalDecide, CH.approvalSnapshot, CH.killTrigger, CH.permissionsSet, CH.connectionsSet, CH.logsRead]) expect(src).not.toContain(ch);
  });

  it('the chat preload can read the access level and open the access window, but has no way to change it', () => {
    const chat = read('src/app/preload/index.ts');
    expect(chat).toContain('CH.accessGet');
    expect(chat).toContain('CH.accessShow');
    expect(chat).toContain('CH.accessEvent');
    for (const name of ['accessState', 'accessPick', 'accessRemove', 'accessRequest', 'accessConfirm', 'accessCancel', 'accessDisable']) {
      expect(chat).not.toContain(`CH.${name}`);
      expect(chat).not.toContain(CH[name as keyof typeof CH]);
    }
  });

  it('a sandboxed preload cannot load other files: each preload imports nothing but electron (and types)', () => {
    for (const f of ['src/app/preload/approval.ts', 'src/app/preload/access.ts']) {
      const imports = [...read(f).matchAll(/^import\s+(?!type\b)[^;]*from\s+'([^']+)'/gm)].map((m) => m[1]);
      expect(imports, f).toEqual(['electron']);
    }
  });

  it('the built preload folder has no shared chunk (when a build exists)', () => {
    if (!existsSync('out/preload')) return; // not built yet: the check runs after `npm run app:build`
    expect(readdirSync('out/preload').filter((n) => n !== 'index.cjs' && n !== 'approval.cjs' && n !== 'access.cjs')).toEqual([]);
  });
});
