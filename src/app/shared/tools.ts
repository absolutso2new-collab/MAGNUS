import { TOOL_FLAG } from '../../security/permissions.js';

/** One tool of the registry, as the status panel shows it. */
export interface ToolInfo {
  id: string;
  /** Plain words for the owner. */
  label: string;
  /** The switch that must be on for the agent to be given this tool. */
  needs: 'read' | 'write';
}

/** What each tool does, in words. A test keeps this list equal to TOOL_FLAG and to the tools the agent really has. */
export const TOOL_LABEL: Readonly<Record<string, string>> = {
  read_file: 'Читает файл',
  list_dir: 'Показывает список файлов',
  write_file: 'Записывает файл (каждая запись с вашего одобрения)',
};

/** The registry: the tools that the permission layer knows. Read-only; nothing here turns a tool on. */
export function listTools(): ToolInfo[] {
  return Object.entries(TOOL_FLAG).map(([id, flag]) => ({ id, label: TOOL_LABEL[id] ?? id, needs: flag === 'writeFiles' ? 'write' : 'read' }));
}
