import { describe, expect, it, vi } from 'vitest';
import { createLifecycle } from '../src/app/main/lifecycle.js';
import { ensureSingleInstance } from '../src/app/main/single-instance.js';

function setup(opts: { busy?: boolean; confirm?: boolean } = {}) {
  const deps = {
    isAgentBusy: vi.fn(() => opts.busy ?? false),
    confirmQuit: vi.fn(async () => opts.confirm ?? true),
    quit: vi.fn(),
    onQuit: vi.fn(),
  };
  return { deps, life: createLifecycle(deps) };
}
const closeEvent = () => ({ preventDefault: vi.fn() });

describe('window close button quits the app', () => {
  it('idle agent: the close quits at once, without asking and without going to the tray', async () => {
    const { deps, life } = setup({ busy: false });
    const e = closeEvent();
    life.onWindowClose(e);
    expect(e.preventDefault).toHaveBeenCalled();
    await vi.waitFor(() => expect(deps.quit).toHaveBeenCalledTimes(1));
    expect(deps.confirmQuit).not.toHaveBeenCalled();
  });

  it('busy agent: asks first, and stays open on a no', async () => {
    const { deps, life } = setup({ busy: true, confirm: false });
    life.onWindowClose(closeEvent());
    await vi.waitFor(() => expect(deps.confirmQuit).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(deps.quit).not.toHaveBeenCalled();
  });

  it('busy agent, a yes: quits', async () => {
    const { deps, life } = setup({ busy: true, confirm: true });
    life.onWindowClose(closeEvent());
    await vi.waitFor(() => expect(deps.quit).toHaveBeenCalledTimes(1));
  });
});

describe('quit through the tray menu', () => {
  it('idle agent: quits without asking, and the following close is not prevented', async () => {
    const { deps, life } = setup({ busy: false });
    expect(await life.requestQuit()).toBe(true);
    expect(deps.confirmQuit).not.toHaveBeenCalled();
    expect(deps.quit).toHaveBeenCalledTimes(1);
    const e = closeEvent();
    life.onWindowClose(e);
    expect(e.preventDefault).not.toHaveBeenCalled();
  });

  it('busy agent: asks, and quits only on a yes', async () => {
    const { deps, life } = setup({ busy: true, confirm: true });
    expect(await life.requestQuit()).toBe(true);
    expect(deps.confirmQuit).toHaveBeenCalledTimes(1);
    expect(deps.quit).toHaveBeenCalledTimes(1);
  });

  it('busy agent, answer no: nothing quits and a new close asks again', async () => {
    const { deps, life } = setup({ busy: true, confirm: false });
    expect(await life.requestQuit()).toBe(false);
    expect(deps.quit).not.toHaveBeenCalled();
    const e = closeEvent();
    life.onWindowClose(e);
    expect(e.preventDefault).toHaveBeenCalled();
  });

  it('a system-initiated quit (before-quit, shutdown) is not blocked', () => {
    const { life } = setup({ busy: true });
    life.markQuitting();
    const e = closeEvent();
    life.onWindowClose(e);
    expect(e.preventDefault).not.toHaveBeenCalled();
  });

  it('two quit requests at once ask only once', async () => {
    const { deps, life } = setup({ busy: true, confirm: true });
    await Promise.all([life.requestQuit(), life.requestQuit()]);
    expect(deps.confirmQuit).toHaveBeenCalledTimes(1);
  });
});

describe('nothing is left in the tray after the app exits', () => {
  it('the tray icon is removed on every way out, once', async () => {
    const closing = setup({ busy: false });
    closing.life.onWindowClose(closeEvent());
    await vi.waitFor(() => expect(closing.deps.quit).toHaveBeenCalledTimes(1));
    expect(closing.deps.onQuit).toHaveBeenCalledTimes(1);

    const system = setup({ busy: true });
    system.life.markQuitting();
    system.life.markQuitting();
    expect(system.deps.onQuit).toHaveBeenCalledTimes(1);

    const handover = setup({ busy: true });
    handover.life.handOver();
    expect(handover.deps.onQuit).toHaveBeenCalledTimes(1);
  });

  it('a quit that the owner declined does not touch the tray', async () => {
    const { deps, life } = setup({ busy: true, confirm: false });
    expect(await life.requestQuit()).toBe(false);
    expect(deps.onQuit).not.toHaveBeenCalled();
  });
});

describe('ensureSingleInstance', () => {
  function fakeApp(lock: boolean) {
    const handlers: Record<string, () => void> = {};
    return {
      requestSingleInstanceLock: vi.fn(() => lock),
      quit: vi.fn(),
      on: vi.fn((ev: string, fn: () => void) => void (handlers[ev] = fn)),
      handlers,
    };
  }

  it('the first instance keeps running and is told when a second one starts', () => {
    const app = fakeApp(true);
    const onSecond = vi.fn();
    expect(ensureSingleInstance(app as never, onSecond)).toBe(true);
    expect(app.quit).not.toHaveBeenCalled();
    app.handlers['second-instance']!();
    expect(onSecond).toHaveBeenCalledTimes(1);
  });

  it('a second instance quits at once and registers nothing', () => {
    const app = fakeApp(false);
    expect(ensureSingleInstance(app as never, vi.fn())).toBe(false);
    expect(app.quit).toHaveBeenCalledTimes(1);
    expect(app.on).not.toHaveBeenCalled();
  });
});
