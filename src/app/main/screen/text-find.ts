export interface OcrLine {
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

const norm = (s: string): string => s.toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();

/**
 * The line of the recognised text that the owner means, and the point to click: an exact line first, then a line that starts with
 * the text, then one that contains it (the shortest first). Inside a longer line the point stands where the text stands.
 */
export function findTextLine(lines: readonly OcrLine[], query: string): { x: number; y: number; line: OcrLine } | undefined {
  const q = norm(query);
  if (q === '') return undefined;
  const ranked = lines
    .map((line) => {
      const t = norm(line.text);
      const at = t.indexOf(q);
      const rank = t === q ? 0 : at === 0 ? 1 : at > 0 ? 2 : 3;
      return { line, t, at, rank };
    })
    .filter((c) => c.rank < 3)
    .sort((a, b) => a.rank - b.rank || a.t.length - b.t.length);
  const best = ranked[0];
  if (!best) return undefined;
  const { line, t, at } = best;
  const centre = t.length === 0 ? 0.5 : (at + q.length / 2) / t.length;
  return { x: Math.round(line.x + line.w * Math.min(0.95, Math.max(0.05, centre))), y: Math.round(line.y + line.h / 2), line };
}
