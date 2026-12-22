import path from 'node:path';
import type { McpServerEntry, McpToolEntry, ToolClass } from '../../shared/mcp.js';
import { commandHashOf, type PresetResult } from './roblox-preset.js';

/** DeskDive stdio MCP tool preset (https://github.com/lymvista/DeskDive — native Rust <6ms capture & desktop control). */
const TOOLS: readonly [string, ToolClass, boolean, string][] = [
  ['screenshot', 'read', true, 'fast native Rust screen capture (<6 ms)'],
  ['list_windows', 'read', true, 'list open desktop windows'],
  ['ui_tree', 'read', true, 'read native accessibility / UI Automation tree'],
  ['click', 'input', false, 'click at screen coordinates'],
  ['double_click', 'input', false, 'double-click at screen coordinates'],
  ['right_click', 'input', false, 'right-click at screen coordinates'],
  ['move_mouse', 'input', false, 'move mouse cursor'],
  ['scroll', 'input', false, 'scroll mouse wheel'],
  ['type_text', 'input', false, 'type text into the focused window'],
  ['press_key', 'input', false, 'press a key or hotkey chord'],
  ['focus_window', 'input', false, 'bring a window to the foreground'],
];

export const DESKDIVE_ID = 'deskdive';
export const DESKDIVE_WARNING = 'DeskDive MCP управляет экраном, мышью и клавиатурой напрямую. Включайте только доверенные инструменты ввода.';

export function deskDiveExePath(env: Record<string, string | undefined>): string | undefined {
  const local = env['LOCALAPPDATA'];
  return local ? path.win32.join(local, 'Programs', 'DeskDive', 'deskdive.exe') : undefined;
}

/** Builds the DeskDive stdio MCP preset when deskdive.exe is installed locally. */
export function buildDeskDivePreset(env: Record<string, string | undefined>, exists: (p: string) => boolean, cwd: string): PresetResult {
  const exe = deskDiveExePath(env);
  if (!exe) return { available: false, note: 'Не найдена папка LOCALAPPDATA.' };
  if (!exists(exe)) return { available: false, note: `Файл не найден: ${exe}. Установите DeskDive (https://github.com/lymvista/DeskDive).` };
  const args = ['--mcp'];
  const tools: McpToolEntry[] = TOOLS.map(([name, cls, enabled, note]) => ({ name, cls, enabled, note }));
  return {
    available: true,
    note: exe,
    entry: {
      id: DESKDIVE_ID,
      title: 'DeskDive (Rust MCP, <6 ms)',
      command: exe,
      args,
      cwd,
      envAllow: ['LOCALAPPDATA'],
      commandHash: commandHashOf({ command: exe, args, cwd }),
      enabled: false,
      tools,
      preset: 'deskdive',
      studioId: '',
      warning: DESKDIVE_WARNING,
    },
  };
}
