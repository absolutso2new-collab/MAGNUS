import { describe, expect, it, vi } from 'vitest';
import { buildTrayTemplate } from '../src/app/main/tray-menu.js';

const handlers = () => ({ open: vi.fn(), showApproval: vi.fn(), kill: vi.fn(), resume: vi.fn(), quit: vi.fn() });
const labels = (items: Array<{ label?: string; type?: string }>) => items.map((i) => (i.type === 'separator' ? '---' : i.label));

describe('tray menu', () => {
  it('always has "Остановить всё", also while the app is already stopped', () => {
    for (const stopped of [false, true]) {
      const items = buildTrayTemplate({ waiting: 0, stopped, handlers: handlers() });
      expect(labels(items)).toContain('Остановить всё');
    }
  });

  it('"Остановить всё" kills with the source "tray"', () => {
    const h = handlers();
    const item = buildTrayTemplate({ waiting: 0, stopped: false, handlers: h }).find((i) => i.label === 'Остановить всё')!;
    item.click!();
    expect(h.kill).toHaveBeenCalledWith('tray');
  });

  it('"Продолжить" appears only while stopped and resumes', () => {
    const h = handlers();
    expect(labels(buildTrayTemplate({ waiting: 0, stopped: false, handlers: h }))).not.toContain('Продолжить');
    const item = buildTrayTemplate({ waiting: 0, stopped: true, handlers: h }).find((i) => i.label === 'Продолжить')!;
    item.click!();
    expect(h.resume).toHaveBeenCalledTimes(1);
  });

  it('the approval window item appears only when requests wait, with their number', () => {
    expect(labels(buildTrayTemplate({ waiting: 0, stopped: false, handlers: handlers() })).some((l) => l?.includes('Окно одобрения'))).toBe(false);
    expect(labels(buildTrayTemplate({ waiting: 2, stopped: false, handlers: handlers() }))).toContain('Окно одобрения (ожидают: 2)');
  });

  it('the stop item comes before Exit and is not the last item (so it is not hit by accident together with Exit)', () => {
    const l = labels(buildTrayTemplate({ waiting: 0, stopped: false, handlers: handlers() }));
    expect(l.indexOf('Остановить всё')).toBeLessThan(l.indexOf('Выход'));
    expect(l[l.indexOf('Остановить всё') + 1]).toBe('---');
  });

  it('open and exit are wired', () => {
    const h = handlers();
    const items = buildTrayTemplate({ waiting: 0, stopped: false, handlers: h });
    items.find((i) => i.label === 'Открыть M.A.G.N.U.S')!.click!();
    items.find((i) => i.label === 'Выход')!.click!();
    expect(h.open).toHaveBeenCalled();
    expect(h.quit).toHaveBeenCalled();
  });
});
