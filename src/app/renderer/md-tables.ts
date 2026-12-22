export type TableAlign = 'left' | 'center' | 'right' | undefined;

export type MdPart = { kind: 'md'; text: string } | { kind: 'table'; head: string[]; rows: string[][]; align: TableAlign[] };

const splitRow = (line: string): string[] => {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells: string[] = [];
  let cur = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (c === '\\' && s[i + 1] === '|') {
      cur += '|';
      i++;
    } else if (c === '|') {
      cells.push(cur.trim());
      cur = '';
    } else cur += c;
  }
  cells.push(cur.trim());
  return cells;
};

const SEPARATOR = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/;

/**
 * react-markdown (without the GFM plugin, which this project does not have) shows a table as plain lines. This cuts GFM tables
 * out of the text, so the chat can draw them itself. A table needs a header row with a pipe and a separator row; text inside
 * a code fence is never touched. Everything that is not a table stays as it was.
 */
export function splitMarkdownTables(text: string): MdPart[] {
  const lines = text.split('\n');
  const parts: MdPart[] = [];
  let buffer: string[] = [];
  let fence: string | null = null;
  const flush = () => {
    if (buffer.length > 0) parts.push({ kind: 'md', text: buffer.join('\n') });
    buffer = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const mark = /^\s*(```+|~~~+)/.exec(line)?.[1];
    if (mark) {
      if (fence === null) fence = mark[0]!;
      else if (mark[0] === fence) fence = null;
    }
    const next = lines[i + 1];
    if (fence === null && !mark && line.includes('|') && next !== undefined && next.includes('-') && SEPARATOR.test(next)) {
      const head = splitRow(line);
      const sep = splitRow(next);
      if (sep.length === head.length) {
        const rows: string[][] = [];
        let j = i + 2;
        while (j < lines.length && lines[j]!.includes('|') && lines[j]!.trim() !== '') {
          const cells = splitRow(lines[j]!);
          rows.push(head.map((_, k) => cells[k] ?? ''));
          j++;
        }
        flush();
        const align = sep.map((c): TableAlign => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : c.startsWith(':') ? 'left' : undefined));
        parts.push({ kind: 'table', head, rows, align });
        i = j - 1;
        continue;
      }
    }
    buffer.push(line);
  }
  flush();
  return parts;
}
