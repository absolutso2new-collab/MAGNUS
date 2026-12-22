export interface NamedWindow {
  hwnd: number;
  title: string;
  process: string;
}

const CYRILLIC: Readonly<Record<string, string>> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sh', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'u', я: 'ya',
};

export const translit = (s: string): string => [...s.toLowerCase()].map((c) => CYRILLIC[c] ?? c).join('');

export const normName = (s: string): string => translit(s).replace(/\.exe$/i, '').replace(/[^a-z0-9]+/g, '');

const MIN_QUERY = 3;

/** Other names of the same program: the owner says "аурограм", the program is AyuGram. */
const ALIASES: Readonly<Record<string, string>> = { aurogram: 'ayugram', augram: 'ayugram', ayugram: 'ayugram' };

export const nameAliases = (name: string): string[] => {
  const a = ALIASES[normName(name)];
  return a !== undefined && a !== normName(name) ? [a] : [];
};

/**
 * The windows that a person means by a name: the program ("аурограм", "chrome") or a part of the title. Process name matches
 * rank first, a title match is the fallback; the best rank is returned in the order of the list (several windows of one program).
 */
export function findWindows<T extends NamedWindow>(list: readonly T[], query: string): T[] {
  const q0 = normName(query);
  if (q0.length < MIN_QUERY) return [];
  const queries = [q0, ...nameAliases(query)];
  const rankOne = (w: T, q: string): number => {
    const p = normName(w.process);
    if (p !== '' && p === q) return 3;
    if (p !== '' && (p.includes(q) || (p.length >= 4 && q.includes(p)))) return 2;
    return normName(w.title).includes(q) ? 1 : 0;
  };
  const rank = (w: T): number => Math.max(...queries.map((q) => rankOne(w, q)));
  const scored = list.map((w) => ({ w, r: rank(w) })).filter((x) => x.r > 0);
  const best = Math.max(0, ...scored.map((x) => x.r));
  return scored.filter((x) => x.r === best).map((x) => x.w);
}
