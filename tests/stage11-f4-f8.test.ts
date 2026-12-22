import { describe, expect, it } from 'vitest';
import { readCheckpoint, writeCheckpoint, type CheckpointData } from '../src/app/main/computer/checkpoint.js';
import { createElevatedRestart } from '../src/app/main/computer/elevated-restart.js';
import { createFakeHost } from './helpers/fake-host.js';

// Audit F4: a checkpoint is honoured only in an elevated instance that Magnus itself started, with the one-time token of this restart.
// Audit F8: a stop cancels the wait for the UAC window of the restart.

const data: CheckpointData = { task: 'собрать мод', steps: ['shell_run ok'], session: { startedAt: 1, endsAt: 2, stepsUsed: 3, claudeUsed: 0, capturesUsed: 0, stepsLimit: 300 }, automat: true, level3: { unlimited: true } };
const store = () => {
  const m = new Map<string, string>();
  return { m, getRaw: async (k: string) => m.get(k), setRaw: async (k: string, v: string) => void m.set(k, v), deleteRaw: async (k: string) => void m.delete(k) };
};

describe('F4: the checkpoint needs elevation and the token of this restart', () => {
  it('a plain start ignores the checkpoint and removes it', async () => {
    const s = store();
    await writeCheckpoint(s, data, 1000, 'TOKEN');
    expect(await readCheckpoint(s, 2000, { elevated: false, token: 'TOKEN' })).toBeUndefined();
    expect(s.m.size).toBe(0);
  });
  it('an elevated start without a pending token ignores it', async () => {
    const s = store();
    await writeCheckpoint(s, data, 1000, 'TOKEN');
    expect(await readCheckpoint(s, 2000, { elevated: true, token: undefined })).toBeUndefined();
    expect(s.m.size).toBe(0);
  });
  it('a wrong token is ignored', async () => {
    const s = store();
    await writeCheckpoint(s, data, 1000, 'TOKEN');
    expect(await readCheckpoint(s, 2000, { elevated: true, token: 'OTHER' })).toBeUndefined();
  });
  it('the right token in an elevated instance is accepted once', async () => {
    const s = store();
    await writeCheckpoint(s, data, 1000, 'TOKEN');
    expect(await readCheckpoint(s, 2000, { elevated: true, token: 'TOKEN' })).toEqual(data);
    expect(await readCheckpoint(s, 2000, { elevated: true, token: 'TOKEN' })).toBeUndefined();
  });
  it('a forged checkpoint with no token field (a valid hash made by hand) is ignored', async () => {
    const s = store();
    const body = JSON.stringify({ at: 1000, data });
    const { createHash } = await import('node:crypto');
    s.m.set('automat_checkpoint', JSON.stringify({ sha: createHash('sha256').update(body, 'utf8').digest('hex'), body }));
    expect(await readCheckpoint(s, 2000, { elevated: true, token: 'TOKEN' })).toBeUndefined();
  });
  it('older than five minutes is dropped even with the right token', async () => {
    const s = store();
    await writeCheckpoint(s, data, 1000, 'TOKEN');
    expect(await readCheckpoint(s, 1000 + 5 * 60_000 + 1, { elevated: true, token: 'TOKEN' })).toBeUndefined();
    expect(s.m.size).toBe(0);
  });
  it('a checkpoint from the future is dropped', async () => {
    const s = store();
    await writeCheckpoint(s, data, 5000, 'TOKEN');
    expect(await readCheckpoint(s, 2000, { elevated: true, token: 'TOKEN' })).toBeUndefined();
  });
});

describe('F8: a stop cancels the wait for the UAC window of the restart', () => {
  function setup(over: { stopAt?: number; stopBefore?: boolean; stopDuringStart?: boolean } = {}) {
    let t = 0;
    const events: string[] = [];
    let stopped = over.stopBefore === true;
    const host = createFakeHost({ onSpawn: () => void events.push('launcher') });
    const files = {
      writePending: (n: string) => void events.push(`pending:${n}`),
      readReady: () => (events.includes('ready-written') ? { nonce: 'N' } : undefined),
      clear: () => void events.push('clear'),
    };
    const svc = createElevatedRestart({
      host,
      exePath: 'C:\\m\\Magnus.exe',
      files,
      newNonce: () => 'N',
      env: () => ({ PATH: 'x' }),
      waitMs: () => 60_000,
      now: () => t,
      sleep: async (ms) => {
        t += ms;
        if (over.stopAt !== undefined && t >= over.stopAt) stopped = true;
      },
      isElevated: () => false,
      installWritable: () => false,
      unsafeAccepted: async () => false,
      acceptUnsafe: async () => undefined,
      askOwner: async () => 'allow',
      writeCheckpoint: async (nonce: string) => {
        events.push(`checkpoint:${nonce}`);
        if (over.stopDuringStart === true) stopped = true;
      },
      dropCheckpoint: async () => void events.push('drop'),
      releaseLock: () => void events.push('release'),
      takeLock: () => void events.push('lock'),
      quit: () => void events.push('quit'),
      onWait: () => undefined,
      isStopped: () => stopped,
    });
    return { svc, events, host, ready: () => events.push('ready-written') };
  }
  it('the checkpoint is written with the nonce of the pending file', async () => {
    const x = setup({ stopAt: 1000 });
    await x.svc.restart();
    expect(x.events).toContain('checkpoint:N');
    expect(x.events).toContain('pending:N');
  });
  it('a stop while the UAC window is open: denied "stopped", launcher killed, checkpoint and pending removed, no quit', async () => {
    const x = setup({ stopAt: 2000 });
    expect(await x.svc.restart()).toEqual({ ok: false, denied: 'stopped' });
    expect(x.events).toContain('drop');
    expect(x.events).toContain('clear');
    expect(x.events).toContain('lock');
    expect(x.events).not.toContain('quit');
    expect(x.host.children[0]!.killed).toBe(true);
  });
  it('a stop before anything starts: nothing is written and nothing is launched', async () => {
    const x = setup({ stopBefore: true });
    expect(await x.svc.restart()).toEqual({ ok: false, denied: 'stopped' });
    expect(x.events).not.toContain('launcher');
    expect(x.events.some((e) => e.startsWith('checkpoint'))).toBe(false);
  });
  it('a stop that comes in the same moment as the answer of the new instance still wins', async () => {
    const x = setup({ stopDuringStart: true });
    x.ready();
    expect(await x.svc.restart()).toEqual({ ok: false, denied: 'stopped' });
    expect(x.events).not.toContain('quit');
  });
});
