import { createHash } from 'node:crypto';
import path from 'node:path';
import type { McpServerEntry, McpToolEntry, ToolClass } from '../../shared/mcp.js';

/** Hash of what is started: the owner confirms this, every start compares it. */
export function commandHashOf(s: { command: string; args: readonly string[]; cwd: string }): string {
  return createHash('sha256').update(JSON.stringify({ c: s.command, a: [...s.args], w: s.cwd }), 'utf8').digest('hex');
}

/** Tool name, class, on by default, our own one-line description. Source: https://create.roblox.com/docs/studio/mcp (read 2026-10-29). */
const TOOLS: readonly [string, ToolClass, boolean, string][] = [
  ['list_roblox_studios', 'read', true, 'list the connected Studio instances (name, id, place)'],
  ['get_studio_state', 'read', true, 'play state and available datamodel types'],
  ['script_read', 'read', true, 'read a script by path, whole or by line range'],
  ['script_search', 'read', true, 'find scripts by name (max 10)'],
  ['script_grep', 'read', true, 'search all scripts for a string (max 50 matches)'],
  ['search_game_tree', 'read', true, 'explore the instance tree'],
  ['inspect_instance', 'read', true, 'properties, attributes and children of one instance'],
  ['get_console_output', 'read', true, 'the Studio output log'],
  ['screen_capture', 'read', true, 'screenshot of the viewport'],
  ['wait_job_finished', 'read', false, 'status of a procedural model job'],
  ['search_asset', 'read', false, 'search the Creator Store'],
  ['http_get', 'read', false, 'fetch allowed Roblox documentation pages'],
  ['skill', 'read', false, 'reference material (debugging etc.)'],
  ['multi_edit', 'write', false, 'edit scripts (creates a script if missing)'],
  ['insert_asset', 'write', false, 'insert an asset by id'],
  ['upload_image', 'write', false, 'upload images from URLs'],
  ['store_image', 'write', false, 'load a local image file'],
  ['generate_mesh', 'write', false, 'generate a mesh from a text prompt'],
  ['generate_material', 'write', false, 'generate a material variant'],
  ['generate_procedural_model', 'write', false, 'build a procedural model'],
  ['execute_luau', 'code', false, 'run Luau code in Studio'],
  ['start_stop_play', 'code', false, 'start or stop playtesting'],
  ['subagent', 'code', false, 'launch an autonomous Studio subagent'],
  ['character_navigation', 'input', false, 'move the player character'],
  ['user_keyboard_input', 'input', false, 'simulate keyboard input'],
  ['user_mouse_input', 'input', false, 'simulate mouse input'],
];

export const ROBLOX_WARNING = 'Документация Roblox: «MCP clients can read and modify content in your open Roblox places. Make sure to only connect clients you trust.» Работайте только в тестовом аккаунте и в копии пустого place.';
export const ROBLOX_ID = 'roblox';

/** Where the documentation says the server lives on Windows: cmd.exe /c %LOCALAPPDATA%\Roblox\mcp.bat (expanded here, not by a shell). */
export function robloxBatPath(env: Record<string, string | undefined>): string | undefined {
  const local = env['LOCALAPPDATA'];
  return local ? path.win32.join(local, 'Roblox', 'mcp.bat') : undefined;
}

export interface PresetResult {
  entry?: McpServerEntry;
  available: boolean;
  note: string;
}

/** Builds the preset only if mcp.bat exists. Nothing is started and Studio is not touched. */
export function buildRobloxPreset(env: Record<string, string | undefined>, exists: (p: string) => boolean, cwd: string): PresetResult {
  const bat = robloxBatPath(env);
  if (!bat) return { available: false, note: 'Не найдена папка LOCALAPPDATA.' };
  if (!exists(bat)) return { available: false, note: `Файл не найден: ${bat}. Установите Roblox Studio и откройте её хотя бы раз.` };
  const args = ['/c', bat];
  const tools: McpToolEntry[] = TOOLS.map(([name, cls, enabled, note]) => ({ name, cls, enabled, note }));
  return {
    available: true,
    note: bat,
    entry: {
      id: ROBLOX_ID,
      title: 'Roblox Studio (официальный)',
      command: 'cmd.exe',
      args,
      cwd,
      envAllow: ['LOCALAPPDATA'] /* mcp.bat most likely looks for Studio through it; if the real server needs more, it fails and the owner decides */,
      commandHash: commandHashOf({ command: 'cmd.exe', args, cwd }),
      enabled: false,
      tools,
      preset: 'roblox-studio',
      studioId: '',
      warning: ROBLOX_WARNING,
    },
  };
}
