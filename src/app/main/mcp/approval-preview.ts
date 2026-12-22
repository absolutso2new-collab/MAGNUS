import { createHash } from 'node:crypto';
import { CLASS_LABEL, type ToolClass } from '../../shared/mcp.js';
import type { ApprovalPreview } from '../../shared/approval.js';
import { showVisibly } from '../approval-preview.js';

/** The window shows at most this much of the arguments; more is cut, with the hash of the whole text. */
export const MCP_SHOWN_CHARS = 3000;
/** Above this the owner cannot see enough to decide: such a call cannot be allowed at all. */
export const MCP_MAX_CHARS = 20_000;

/**
 * What the approval window shows for an MCP call (tool "mcp_act"): server, tool, class and the arguments, built from the
 * real arguments by our code. The existing window renders `title` and `rawArgs`; nothing in the window changed.
 */
export function buildMcpApprovalPreview(args: unknown, describe: (q: string) => { cls: ToolClass; server: string; tool: string } | undefined): ApprovalPreview {
  const a = args !== null && typeof args === 'object' && !Array.isArray(args) ? (args as Record<string, unknown>) : undefined;
  const q = typeof a?.['tool'] === 'string' ? (a['tool'] as string) : '';
  const info = describe(q);
  if (!a || !info) return { title: 'Действие MCP', tool: 'mcp_act', rawArgs: 'Инструмент не из списка разрешённых: выполнить нельзя.', allowable: false };
  let json: string;
  try {
    json = JSON.stringify(a['args'] ?? {}, null, 2) ?? '{}';
  } catch {
    return { title: `MCP: ${q}`, tool: 'mcp_act', rawArgs: '[аргументы нельзя показать]', allowable: false };
  }
  const sha = createHash('sha256').update(json, 'utf8').digest('hex');
  const cut = json.length > MCP_SHOWN_CHARS;
  const shown = cut ? json.slice(0, MCP_SHOWN_CHARS) : json;
  const head = `Сервер: ${info.server}\nИнструмент: ${info.tool}\nКласс: ${CLASS_LABEL[info.cls]} (требует вашего одобрения каждый раз)\nАргументы (${json.length} знаков):\n`;
  const tail = cut ? `\n… показано ${MCP_SHOWN_CHARS} из ${json.length} знаков. SHA-256 всех аргументов: ${sha}` : '';
  const tooLong = json.length > MCP_MAX_CHARS;
  return {
    title: `MCP: ${info.server}.${info.tool} (${CLASS_LABEL[info.cls]})`,
    tool: 'mcp_act',
    rawArgs: showVisibly(head + shown + tail + (tooLong ? '\nСлишком длинные аргументы: разрешить нельзя.' : '')),
    contentSha256: sha,
    truncated: cut,
    allowable: !tooLong,
  };
}
