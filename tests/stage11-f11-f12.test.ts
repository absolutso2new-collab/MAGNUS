import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { forbiddenHotkey, paymentRule } from '../src/app/main/screen/control-guard.js';
import { blockedForInputReason, blockedWindowReason, type WinInfo, type WindowRules } from '../src/app/main/screen/window-guard.js';

// Audit F11 (the dangerous categories on the screen path) and F12 (the combinations of keys that slip past the list).

const rules: WindowRules = { selfPids: [1], selfImages: ['magnus.exe'], folderTitles: [], extraTitles: [] };
const win = (process: string, title = 'x'): WinInfo => ({ hwnd: 5, title, process, pid: 900, rect: { x: 0, y: 0, w: 10, h: 10 }, elevated: false });

describe('F12: the combination is judged by the set of keys, not by the list as typed', () => {
  it('a repeated key does not hide Win+R', () => {
    expect(forbiddenHotkey(['win', 'r', 'r'])).toBeDefined();
    expect(forbiddenHotkey(['win', 'win', 'r'])).toBeDefined();
    expect(forbiddenHotkey(['r', 'win'])).toBeDefined();
    expect(forbiddenHotkey(['Windows', 'R'])).toBeDefined();
    expect(forbiddenHotkey(['ctrl', 'ctrl', 'shift', 'esc'])).toBeDefined();
  });
  it('the keys that open a way to run a command are closed: Win alone, Win+E, Win+S, Win+Q, Win+V, Win+I, Win+digit, Ctrl+Esc', () => {
    for (const keys of [['win'], ['win', 'e'], ['win', 's'], ['win', 'q'], ['win', 'v'], ['win', 'i'], ['win', '1'], ['win', '5'], ['win', '0'], ['ctrl', 'esc']]) {
      expect(forbiddenHotkey(keys), keys.join('+')).toBeDefined();
    }
  });
  it('ordinary combinations still go: Ctrl+C, Ctrl+V, Alt+Tab, Ctrl+Shift+T, F5, Ctrl+L', () => {
    for (const keys of [['ctrl', 'c'], ['ctrl', 'v'], ['alt', 'tab'], ['ctrl', 'shift', 't'], ['f5'], ['ctrl', 'l'], ['enter'], ['ctrl', 'a']]) {
      expect(forbiddenHotkey(keys), keys.join('+')).toBeUndefined();
    }
  });
});

describe('F11: a card number typed on the screen path', () => {
  const CARD = '4111 1111 1111 1111';
  it('is refused with a plain reason, until the owner turned the question off', () => {
    const r = paymentRule(`номер ${CARD}`, []);
    expect(r.ok).toBe(false);
    expect(paymentRule(CARD, ['password']).ok).toBe(false);
    expect(paymentRule(CARD, ['payment'])).toEqual({ ok: true });
  });
  it('an ordinary text and a number that is not a card are fine', () => {
    expect(paymentRule('привет, как дела', [])).toEqual({ ok: true });
    expect(paymentRule('1234 5678 9012 3456', [])).toEqual({ ok: true });
    expect(paymentRule('заказ 12345', [])).toEqual({ ok: true });
  });
  it('the typing and the setting of text on the screen both go through the rule', () => {
    const src = readFileSync('src/app/main/screen/screen-service.ts', 'utf8');
    expect(src.match(/paymentRule\(a\.text, deps\.settings\(\)\.noAsk\)/g)?.length).toBe(2);
  });
});

describe('F11: the windows of the security settings of Windows are closed', () => {
  for (const exe of ['SecHealthUI.exe', 'msconfig.exe', 'UserAccountControlSettings.exe', 'mmc.exe', 'regedit.exe', 'taskmgr.exe']) {
    it(exe, () => {
      expect(blockedWindowReason(win(exe), rules), exe).toBeDefined();
      expect(blockedForInputReason(win(exe), rules), exe).toBeDefined();
    });
  }
  it('an ordinary program is not', () => {
    expect(blockedWindowReason(win('notepad.exe'), rules)).toBeUndefined();
  });
});
