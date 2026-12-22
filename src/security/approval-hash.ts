import { createHash } from 'node:crypto';

/** JSON with the keys of every object sorted: the same data always gives the same text. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => [k, sortKeys(v)]),
    );
  }
  return value;
}

/** SHA-256 (hex) of the canonical form of the tool arguments. The approval is bound to this hash. */
export function hashArgs(args: unknown): string {
  return createHash('sha256').update(canonicalJson(args), 'utf8').digest('hex');
}

/** The fields each tool really uses. Only these are hashed, so a field the tool ignores cannot cause a mismatch. */
const TOOL_FIELDS: Readonly<Record<string, readonly string[]>> = {
  write_file: ['path', 'content', 'realPath'],
  read_file: ['path'],
};

/**
 * Hash of the arguments of one tool call, as the owner sees them and as the tool executes them.
 * A tool that is not listed is hashed over all its arguments: nothing is ignored by default.
 * The tool name is part of the hash, so an approval for one tool is never valid for another.
 */
export function hashToolArgs(tool: string, args: unknown): string {
  const fields = TOOL_FIELDS[tool];
  const source = args !== null && typeof args === 'object' ? (args as Record<string, unknown>) : {};
  const picked = fields ? Object.fromEntries(fields.filter((f) => f in source).map((f) => [f, source[f]])) : args;
  return hashArgs({ tool, args: picked });
}

/**
 * Adds the real path (links resolved) to the arguments of write_file before they are hashed, so the approval is bound
 * to the place that will really be written. Any `realPath` the model sent is overwritten. Other tools are unchanged.
 */
export function bindRealPath(tool: string, args: unknown, real: string | undefined): unknown {
  if (tool !== 'write_file') return args;
  const source = args !== null && typeof args === 'object' ? (args as Record<string, unknown>) : {};
  return { ...source, realPath: real ?? '' };
}
