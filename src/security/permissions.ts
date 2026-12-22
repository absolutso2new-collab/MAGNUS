/**
 * Session permissions. Two independent layers (see ARCHITECTURE.md):
 *  1. buildToolset: a disabled tool is never handed to the agent.
 *  2. assertPermission: every tool re-checks its own flag when it runs.
 */

export interface Permissions {
  readFiles: boolean;
  writeFiles: boolean;
}

export type PermissionFlag = keyof Permissions;

export class PermissionDeniedError extends Error {
  readonly flag: PermissionFlag;
  constructor(flag: PermissionFlag) {
    super(`Permission "${flag}" is off for this session`);
    this.name = 'PermissionDeniedError';
    this.flag = flag;
  }
}

/** Which flag guards which tool. A tool missing here is denied by default. */
export const TOOL_FLAG: Readonly<Record<string, PermissionFlag>> = {
  read_file: 'readFiles',
  list_dir: 'readFiles',
  write_file: 'writeFiles',
};

export function buildToolset<T>(tools: Record<string, T>, flags: Permissions): Record<string, T> {
  const out: Record<string, T> = {};
  for (const [name, tool] of Object.entries(tools)) {
    const flag = TOOL_FLAG[name];
    if (flag !== undefined && flags[flag] === true) out[name] = tool;
  }
  return out;
}

export function assertPermission(flags: Permissions, flag: PermissionFlag): void {
  if (flags[flag] !== true) throw new PermissionDeniedError(flag);
}
