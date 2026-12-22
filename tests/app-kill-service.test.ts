import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createKillService, KILL_ACCELERATOR, type KillSource } from '../src/app/main/kill-service.js';

let order: string[];
let journal: any[];
let waits: number[];

function setup(over: { access?: { reset(source: 'kill'): Promise<void> }; registerResult?: boolean | 'throw'; graceMs?: number; agentKill?: () => void; approvalsKillAll?: (abort: () => void | Promise<void>) => Promise<number>; abortThrows?: boolean; forceOffThrows?: boolean } = {}) {
  const changes: any[] = [];
  const shortcuts = {
    callbacks: new Map<string, () => void>(),
    register: vi.fn((accel: string, cb: () => void) => {
      if (over.registerResult === 'throw') throw new Error('shortcut api failed');
      const ok = over.registerResult ?? true;
      if (ok) shortcuts.callbacks.set(accel, cb);
      return ok;
    }),
    unregister: vi.fn((accel: string) => void shortcuts.callbacks.delete(accel)),
  };
  const locks: Array<string | undefined> = [];
  const svc = createKillService({
    chat: {
      beginKill: () => {
        order.push('run_abort');
        if (over.abortThrows) throw new Error('abort failed');
      },
      finishKill: async () => void order.push('run_finished'),
      markStopped: () => void order.push('chat_stopped'),
      resume: () => void order.push('chat_resumed'),
    },
    approvals: {
      killAll:
        over.approvalsKillAll ??
        (async (abort) => {
          order.push('approvals_start');
          await abort();
          order.push('approvals_rejected');
          return 2;
        }),
    },
    permissions: {
      forceOff: async (key, source) => {
        order.push(`force_off:${key}:${source}`);
        if (over.forceOffThrows) throw new Error('db closed');
      },
      setLock: async (key, reason) => void (order.push(`lock:${key}:${reason ? 'on' : 'off'}`), locks.push(reason)),
    },
    ...(over.access ? { access: over.access } : {}),
    agent: { kill: over.agentKill ?? (() => void order.push('agent_killed')) },
    closeApprovalWindow: () => void order.push('approval_window_closed'),
    shortcuts,
    actionLog: { append: (e) => void journal.push(e) },
    onChange: (s) => void changes.push(s),
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    now: () => 1_000,
    wait: async (ms) => void (waits.push(ms), order.push(`wait:${ms}`)),
    ...(over.graceMs !== undefined ? { graceMs: over.graceMs } : {}),
  });
  return { svc, shortcuts, changes, locks };
}

beforeEach(() => {
  order = [];
  journal = [];
  waits = [];
});

describe('the hotkey', () => {
  it('is Ctrl+Alt+Shift+K and is registered at start', () => {
    const { svc, shortcuts } = setup();
    svc.start();
    expect(KILL_ACCELERATOR).toBe('Control+Alt+Shift+K');
    expect(shortcuts.register).toHaveBeenCalledWith('Control+Alt+Shift+K', expect.any(Function));
    expect(svc.state().hotkey).toBe('registered');
  });

  it('pressing it kills, with the source "hotkey"', async () => {
    const { svc, shortcuts } = setup();
    svc.start();
    shortcuts.callbacks.get(KILL_ACCELERATOR)!();
    await vi.waitFor(() => expect(svc.state().stopped).toBe(true));
    await vi.waitFor(() => expect(journal.some((j) => j.tool === 'kill_switch' && j.args.source === 'hotkey')).toBe(true));
  });

  it('a key that is taken (register returns false): the state says so, the log has an error, write is locked with the reason', async () => {
    const { svc, locks } = setup({ registerResult: false });
    svc.start();
    await vi.waitFor(() => expect(locks.length).toBeGreaterThan(0));
    expect(svc.state().hotkey).toBe('unavailable');
    expect(locks.at(-1)).toMatch(/Ctrl\+Alt\+Shift\+K/);
    expect(journal.some((j) => j.tool === 'kill_switch_hotkey' && j.decision === 'denied')).toBe(true);
  });

  it('a registration that throws is treated like a taken key (never as "registered")', async () => {
    const { svc, locks } = setup({ registerResult: 'throw' });
    svc.start();
    await vi.waitFor(() => expect(locks.length).toBeGreaterThan(0));
    expect(svc.state().hotkey).toBe('unavailable');
  });

  it('registered normally: write is not locked', async () => {
    const { svc, locks } = setup();
    svc.start();
    await Promise.resolve();
    expect(locks.filter((l) => l !== undefined)).toEqual([]);
  });

  it('Retry: once the key is free, the state becomes registered and the write lock is lifted', async () => {
    const f = setup({ registerResult: false });
    f.svc.start();
    await vi.waitFor(() => expect(f.locks.length).toBe(1));
    f.shortcuts.register.mockImplementation((accel: string, cb: () => void) => (f.shortcuts.callbacks.set(accel, cb), true));
    await f.svc.retryHotkey();
    expect(f.svc.state().hotkey).toBe('registered');
    expect(f.locks.at(-1)).toBeUndefined();
  });

  it('Retry while it is still taken: stays unavailable and locked', async () => {
    const { svc, locks } = setup({ registerResult: false });
    svc.start();
    await svc.retryHotkey();
    expect(svc.state().hotkey).toBe('unavailable');
    expect(locks.every((l) => l !== undefined)).toBe(true);
  });

  it('"Continue without the key" is an explicit decision: lock lifted, journaled, state "waived"', async () => {
    const { svc, locks } = setup({ registerResult: false });
    svc.start();
    await svc.continueWithoutHotkey();
    expect(svc.state().hotkey).toBe('waived');
    expect(locks.at(-1)).toBeUndefined();
    expect(journal.some((j) => j.tool === 'kill_switch_hotkey_waived' && j.decision === 'auto')).toBe(true);
  });

  it('the waiver is only until restart: a new service starts locked again', async () => {
    const a = setup({ registerResult: false });
    a.svc.start();
    await a.svc.continueWithoutHotkey();
    const b = setup({ registerResult: false });
    b.svc.start();
    await vi.waitFor(() => expect(b.svc.state().hotkey).toBe('unavailable'));
  });

  it('the waiver does nothing when the key is registered', async () => {
    const { svc } = setup();
    svc.start();
    await svc.continueWithoutHotkey();
    expect(svc.state().hotkey).toBe('registered');
    expect(journal.some((j) => j.tool === 'kill_switch_hotkey_waived')).toBe(false);
  });

  it('stop() gives the key back', () => {
    const { svc, shortcuts } = setup();
    svc.start();
    svc.stop();
    expect(shortcuts.unregister).toHaveBeenCalledWith(KILL_ACCELERATOR);
  });
});

describe('what a kill does, and in which order', () => {
  it('the app is "stopped" first, so nothing new can start while the rest is done', async () => {
    const { svc, changes } = setup();
    const p = svc.kill('button');
    expect(svc.state().stopped).toBe(true); // synchronously
    await p;
    expect(changes[0].stopped).toBe(true);
  });

  it('ORDER: cancel the run, THEN reject the waiting requests, then close the window, write off, stop children, wait, kill the process', async () => {
    const { svc } = setup();
    const children: string[] = [];
    svc.registerStoppable('mcp', () => void (children.push('mcp'), order.push('child_stopped')));
    await svc.kill('hotkey');
    const idx = (s: string) => order.indexOf(s);
    expect(idx('run_abort')).toBeGreaterThanOrEqual(0);
    expect(idx('run_abort')).toBeLessThan(idx('approvals_rejected')); // cancel first, then reject
    expect(idx('approvals_rejected')).toBeLessThan(idx('approval_window_closed'));
    expect(idx('force_off:write:kill')).toBeGreaterThan(idx('approvals_rejected'));
    expect(idx('child_stopped')).toBeGreaterThan(idx('approvals_rejected'));
    expect(idx('wait:1000')).toBeGreaterThan(idx('child_stopped'));
    expect(idx('agent_killed')).toBeGreaterThan(idx('wait:1000')); // the hard stop comes after the short pause
    expect(order.at(-1)).not.toBe('run_abort');
  });

  it('the run is cancelled INSIDE the approval rejection (the abort is the first thing killAll does)', async () => {
    const { svc } = setup();
    await svc.kill('tray');
    expect(order.slice(order.indexOf('approvals_start'), order.indexOf('approvals_rejected') + 1)).toEqual(['approvals_start', 'run_abort', 'approvals_rejected']);
  });

  it('the pause before the hard stop is 1 second by default and never more than 2 seconds', async () => {
    await setup().svc.kill('button');
    expect(waits).toEqual([1000]);
    waits = [];
    await setup({ graceMs: 60_000 }).svc.kill('button');
    expect(waits).toEqual([2000]);
    waits = [];
    await setup({ graceMs: 0 }).svc.kill('button');
    expect(waits.every((w) => w >= 0 && w <= 2000)).toBe(true);
  });

  it('the process is stopped even if everything before it failed', async () => {
    const { svc } = setup({ abortThrows: true, forceOffThrows: true });
    svc.registerStoppable('bad', () => {
      throw new Error('child would not stop');
    });
    const r = await svc.kill('button');
    expect(order).toContain('agent_killed');
    expect(svc.state().stopped).toBe(true);
    expect(r.errors.length).toBeGreaterThan(0);
  });

  it('a failing step is reported, the following steps still run', async () => {
    const { svc } = setup({ forceOffThrows: true });
    const r = await svc.kill('button');
    expect(r.errors.join(' ')).toMatch(/write/i);
    expect(order).toContain('approval_window_closed');
    expect(order).toContain('agent_killed');
  });

  it('Write is turned off by the kill (explicitly, with the source "kill")', async () => {
    await setup().svc.kill('hotkey');
    expect(order).toContain('force_off:write:kill');
  });

  it('the chat is marked stopped and the run is finished as stopped', async () => {
    await setup().svc.kill('hotkey');
    expect(order).toContain('run_finished');
    expect(order).toContain('chat_stopped');
  });

  for (const source of ['hotkey', 'tray', 'button', 'approval_window'] as KillSource[]) {
    it(`the journal gets kill_switch with the source "${source}"`, async () => {
      await setup().svc.kill(source);
      const e = journal.find((j) => j.tool === 'kill_switch')!;
      expect(e).toMatchObject({ decision: 'killed', args: { source } });
      expect(e.result.steps).toContain('run_cancelled');
      expect(e.result.alreadyStopped).toBe(false);
    });
  }

  it('the report says how many requests were rejected', async () => {
    const r = await setup().svc.kill('button');
    expect(r.rejectedApprovals).toBe(2);
  });

  it('the state tells when and how it was stopped', async () => {
    const { svc } = setup();
    await svc.kill('tray');
    expect(svc.state()).toMatchObject({ stopped: true, stoppedAt: 1000, source: 'tray' });
  });
});

describe('the early journal entry', () => {
  it('"kill_switch_started" is written before any step runs, so a crash in the middle still leaves a trace', async () => {
    let atFirstStep: any[] = [];
    const { svc } = setup({
      approvalsKillAll: async (abort) => {
        atFirstStep = [...journal];
        await abort();
        return 0;
      },
    });
    await svc.kill('hotkey');
    expect(atFirstStep).toEqual([expect.objectContaining({ tool: 'kill_switch_started', decision: 'killed', args: { source: 'hotkey' } })]);
    expect(journal.map((j) => j.tool)).toEqual(['kill_switch_started', 'kill_switch']);
  });

  it('it is written once per kill: a repeated press while stopped adds only the usual kill_switch entry', async () => {
    const { svc } = setup();
    await svc.kill('tray');
    await svc.kill('tray');
    expect(journal.filter((j) => j.tool === 'kill_switch_started')).toHaveLength(1);
  });

  it('it holds no more than the source', async () => {
    const { svc } = setup();
    await svc.kill('button');
    expect(journal[0]).toEqual({ tool: 'kill_switch_started', args: { source: 'button' }, decision: 'killed', result: 'started' });
  });
});

describe('repeated and late kills (idempotent)', () => {
  it('a second kill when already stopped changes nothing and does not run the steps again, but is journaled', async () => {
    const { svc } = setup();
    await svc.kill('hotkey');
    order = [];
    const r = await svc.kill('hotkey');
    expect(r.alreadyStopped).toBe(true);
    expect(order).not.toContain('run_abort');
    expect(order).not.toContain('approvals_start');
    expect(journal.filter((j) => j.tool === 'kill_switch')).toHaveLength(2);
    expect(journal.at(-1).result.alreadyStopped).toBe(true);
  });

  it('while stopped, a repeated kill still makes sure Write is off, the window is closed and the process is gone', async () => {
    const { svc } = setup();
    await svc.kill('hotkey');
    order = [];
    await svc.kill('tray');
    expect(order).toEqual(expect.arrayContaining(['force_off:write:kill', 'approval_window_closed', 'agent_killed']));
  });

  it('two presses at the same moment do the work once', async () => {
    const { svc } = setup();
    const [a, b] = await Promise.all([svc.kill('hotkey'), svc.kill('hotkey')]);
    expect(order.filter((o) => o === 'run_abort')).toHaveLength(1);
    expect(order.filter((o) => o === 'agent_killed')).toHaveLength(1);
    expect(a).toBe(b);
  });

  it('ten presses in a row end in a normal stopped state', async () => {
    const { svc } = setup();
    for (let i = 0; i < 10; i++) await svc.kill('hotkey');
    expect(svc.state().stopped).toBe(true);
    expect(order.filter((o) => o === 'run_abort')).toHaveLength(1);
  });

  it('the agent process is not running at all (kill has nothing to stop): fine', async () => {
    const { svc } = setup({ agentKill: () => undefined });
    await expect(svc.kill('button')).resolves.toMatchObject({ alreadyStopped: false });
    expect(svc.state().stopped).toBe(true);
  });

  it('killing the process throws: the kill still ends stopped and reports the error', async () => {
    const { svc } = setup({
      agentKill: () => {
        throw new Error('already dead');
      },
    });
    const r = await svc.kill('button');
    expect(svc.state().stopped).toBe(true);
    expect(r.errors.join(' ')).toMatch(/process|agent/i);
  });

  it('a kill is possible while no run exists and nothing waits', async () => {
    const { svc } = setup({ approvalsKillAll: async (abort) => (await abort(), 0) });
    const r = await svc.kill('hotkey');
    expect(r.rejectedApprovals).toBe(0);
    expect(svc.state().stopped).toBe(true);
  });
});

describe('Continue', () => {
  it('is the only way out of "stopped": the chat is released, the journal has it', async () => {
    const { svc } = setup();
    await svc.kill('button');
    order = [];
    await svc.resume('button');
    expect(svc.state().stopped).toBe(false);
    expect(order).toContain('chat_resumed');
    expect(journal.find((j) => j.tool === 'kill_switch_resume')).toMatchObject({ decision: 'auto', args: { source: 'button' } });
  });

  it('does NOT turn Write back on (it stays off until the owner switches it on)', async () => {
    const { svc } = setup();
    await svc.kill('button');
    order = [];
    await svc.resume('button');
    expect(order.some((o) => o.startsWith('force_off') || o.startsWith('lock:write:off'))).toBe(false);
  });

  it('when the app is not stopped it does nothing', async () => {
    const { svc } = setup();
    await svc.resume('button');
    expect(order).toEqual([]);
    expect(journal).toEqual([]);
  });

  it('a kill after Continue works again from the start', async () => {
    const { svc } = setup();
    await svc.kill('button');
    await svc.resume('button');
    order = [];
    const r = await svc.kill('hotkey');
    expect(r.alreadyStopped).toBe(false);
    expect(order).toContain('run_abort');
  });
});

describe('the extension point for future child processes', () => {
  it('every registered child is stopped by a kill; a throwing one does not block the others', async () => {
    const { svc } = setup();
    const stopped: string[] = [];
    svc.registerStoppable('a', () => void stopped.push('a'));
    svc.registerStoppable('bad', async () => {
      throw new Error('stuck');
    });
    svc.registerStoppable('c', async () => void stopped.push('c'));
    const r = await svc.kill('button');
    expect(stopped.sort()).toEqual(['a', 'c']);
    expect(r.errors.join(' ')).toMatch(/bad/);
  });

  it('a child can be unregistered (it is gone already) and is then not touched', async () => {
    const { svc } = setup();
    const stop = vi.fn();
    const off = svc.registerStoppable('mcp', stop);
    off();
    await svc.kill('button');
    expect(stop).not.toHaveBeenCalled();
  });

  it('children are stopped only once even when the kill is repeated', async () => {
    const { svc } = setup();
    const stop = vi.fn();
    svc.registerStoppable('mcp', stop);
    await svc.kill('button');
    await svc.kill('button');
    expect(stop).toHaveBeenCalledTimes(1);
  });
});

describe('access level', () => {
  it('the kill switch returns the access level to 1 after Write is turned off and before the agent is killed', async () => {
    const access = { reset: vi.fn(async (source: 'kill') => void order.push(`access_reset:${source}`)) };
    const { svc } = setup({ access });
    const r = await svc.kill('hotkey');
    expect(access.reset).toHaveBeenCalledWith('kill');
    expect(r.steps).toContain('access_reset');
    expect(order.indexOf('force_off:write:kill')).toBeLessThan(order.indexOf('access_reset:kill'));
    expect(order.indexOf('access_reset:kill')).toBeLessThan(order.indexOf('agent_killed'));
  });

  it('a failing reset is reported and the following steps still run', async () => {
    const { svc } = setup({
      access: {
        reset: async () => {
          throw new Error('store closed');
        },
      },
    });
    const r = await svc.kill('button');
    expect(r.errors.join(' ')).toMatch(/access_reset.*store closed/);
    expect(r.steps).toContain('agent_killed');
  });

  it('a repeated press makes sure again that the level is 1', async () => {
    const access = { reset: vi.fn(async () => undefined) };
    const { svc } = setup({ access });
    await svc.kill('button');
    const again = await svc.kill('hotkey');
    expect(again.alreadyStopped).toBe(true);
    expect(access.reset).toHaveBeenCalledTimes(2);
    expect(again.steps).toContain('access_reset');
  });

  it('without the access service the steps are the same as before', async () => {
    const { svc } = setup();
    const r = await svc.kill('button');
    expect(r.steps).not.toContain('access_reset');
  });
});
