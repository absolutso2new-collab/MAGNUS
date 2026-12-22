import { describe, expect, it, vi } from 'vitest';
import { createAutostartService } from '../src/app/main/autostart-service.js';

// "Запускать вместе с Windows": off by default, only in the installed app, only the owner's switch, no arguments are ever passed.

function setup(opts: { packaged?: boolean; current?: boolean; killed?: boolean; throwOnSet?: boolean } = {}) {
  let open = opts.current ?? false;
  const app = {
    getLoginItemSettings: vi.fn(() => ({ openAtLogin: open })),
    setLoginItemSettings: vi.fn((s: { openAtLogin: boolean; args?: string[] }) => {
      if (opts.throwOnSet) throw new Error('registry denied');
      open = s.openAtLogin;
    }),
  };
  const actionLog = { append: vi.fn() };
  const svc = createAutostartService({ app, packaged: opts.packaged ?? true, actionLog, isStopped: () => opts.killed ?? false, exePath: 'C:\\Users\\a\\AppData\\Local\\Programs\\Magnus\\Magnus.exe' });
  return { svc, app, actionLog };
}

describe('autostart service', () => {
  it('is off by default and is read from the system, not from a copy', () => {
    expect(setup().svc.state()).toEqual({ available: true, enabled: false });
    expect(setup({ current: true }).svc.state()).toEqual({ available: true, enabled: true });
  });

  it('is not available in development: nothing is registered for electron.exe', async () => {
    const { svc, app, actionLog } = setup({ packaged: false });
    expect(svc.state()).toEqual({ available: false, enabled: false });
    await expect(svc.set(true)).rejects.toThrow(/установленн/i);
    expect(app.setLoginItemSettings).not.toHaveBeenCalled();
    expect(actionLog.append).not.toHaveBeenCalled();
  });

  it('turns on and off, passes no arguments (the launch guard refuses every switch), and writes the audit without data', async () => {
    const { svc, app, actionLog } = setup();
    expect(await svc.set(true)).toEqual({ available: true, enabled: true });
    const call = app.setLoginItemSettings.mock.calls[0]![0];
    expect(call.openAtLogin).toBe(true);
    expect(call.args ?? []).toEqual([]);
    expect(await svc.set(false)).toEqual({ available: true, enabled: false });
    expect(actionLog.append).toHaveBeenCalledTimes(2);
    expect(actionLog.append.mock.calls[0]![0]).toMatchObject({ tool: 'setting:autostart', args: { value: true }, decision: 'auto', result: 'changed' });
  });

  it('refuses a value that is not a boolean', async () => {
    const { svc, app } = setup();
    for (const v of ['true', 1, null, undefined, {}]) await expect(svc.set(v as never)).rejects.toThrow();
    expect(app.setLoginItemSettings).not.toHaveBeenCalled();
  });

  it('while everything is stopped the switch cannot be changed (kill switch)', async () => {
    const { svc, app } = setup({ killed: true });
    await expect(svc.set(true)).rejects.toThrow(/остановлен/i);
    expect(app.setLoginItemSettings).not.toHaveBeenCalled();
  });

  it('a system failure is a readable refusal and the state stays as it was', async () => {
    const { svc, actionLog } = setup({ throwOnSet: true });
    await expect(svc.set(true)).rejects.toThrow(/не удалось/i);
    expect(svc.state().enabled).toBe(false);
    expect(actionLog.append).not.toHaveBeenCalled();
  });
});
