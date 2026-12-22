export type TokenKind = 'plain' | 'keyword' | 'string' | 'comment' | 'number';
export interface Token {
  kind: TokenKind;
  text: string;
}
export type Lang = 'js' | 'json' | 'python' | 'bash' | 'text';

const ALIASES: Record<string, Lang> = {
  js: 'js', jsx: 'js', mjs: 'js', cjs: 'js', javascript: 'js', ts: 'js', tsx: 'js', typescript: 'js',
  json: 'json', jsonc: 'json',
  py: 'python', python: 'python',
  sh: 'bash', bash: 'bash', shell: 'bash', zsh: 'bash', powershell: 'bash', ps1: 'bash',
};

/** The name after the three backticks, as one of the languages we colour; anything else is plain text. */
export function normalizeLang(name: string | undefined): Lang {
  return (name ? ALIASES[name.toLowerCase()] : undefined) ?? 'text';
}

const words = (s: string): ReadonlySet<string> => new Set(s.split(' '));
const KEYWORDS: Record<Lang, ReadonlySet<string>> = {
  js: words('const let var function return if else for while do switch case break continue new class extends import export from default async await try catch finally throw typeof instanceof in of this super true false null undefined void interface type enum implements readonly as public private protected static'),
  json: words('true false null'),
  python: words('def class return if elif else for while in not and or is import from as with try except finally raise pass break continue lambda yield None True False self async await global del'),
  bash: words('if then else elif fi for while do done case esac function in echo cd ls cat grep export return exit set unset local npm git node sudo'),
  text: words(''),
};
const LINE_COMMENT: Record<Lang, string | undefined> = { js: '//', json: undefined, python: '#', bash: '#', text: undefined };

const isDigit = (c: string): boolean => c >= '0' && c <= '9';
const isWordStart = (c: string): boolean => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '_' || c === '$';
const isWord = (c: string): boolean => isWordStart(c) || isDigit(c);

/**
 * Splits code into coloured pieces. No library, one pass, linear time; the pieces always add up to exactly the input.
 * The result is drawn as React text nodes, so nothing in the code is ever treated as markup.
 */
export function highlightCode(code: string, language?: string): Token[] {
  const lang = normalizeLang(language);
  if (lang === 'text') return [{ kind: 'plain', text: code }];
  const keywords = KEYWORDS[lang];
  const lineComment = LINE_COMMENT[lang];
  const tokens: Token[] = [];
  let plainStart = 0;
  const pushPlain = (end: number) => {
    if (end > plainStart) tokens.push({ kind: 'plain', text: code.slice(plainStart, end) });
  };
  const emit = (start: number, end: number, kind: TokenKind) => {
    pushPlain(start);
    tokens.push({ kind, text: code.slice(start, end) });
    plainStart = end;
  };
  const n = code.length;
  let i = 0;
  while (i < n) {
    const c = code[i]!;
    // comments
    if (lineComment && code.startsWith(lineComment, i) && (lang !== 'bash' && lang !== 'python' ? true : i === 0 || /\s/.test(code[i - 1]!))) {
      let end = code.indexOf('\n', i);
      if (end < 0) end = n;
      emit(i, end, 'comment');
      i = end;
      continue;
    }
    if (lang === 'js' && c === '/' && code[i + 1] === '*') {
      const close = code.indexOf('*/', i + 2);
      const end = close < 0 ? n : close + 2;
      emit(i, end, 'comment');
      i = end;
      continue;
    }
    // strings: a quote ends at the same quote, a backslash skips the next character; ' and " stop at the end of the line
    if (c === '"' || c === "'" || (c === '`' && lang !== 'json')) {
      let j = i + 1;
      while (j < n) {
        const d = code[j]!;
        if (d === '\\') j += 2;
        else if (d === c) {
          j++;
          break;
        } else if (d === '\n' && c !== '`') break;
        else j++;
      }
      const end = Math.min(j, n);
      emit(i, end, 'string');
      i = end;
      continue;
    }
    if (isDigit(c) && (i === 0 || !isWord(code[i - 1]!))) {
      let j = i + 1;
      while (j < n && (isDigit(code[j]!) || code[j] === '.' || code[j] === '_')) j++;
      emit(i, j, 'number');
      i = j;
      continue;
    }
    if (isWordStart(c)) {
      let j = i + 1;
      while (j < n && isWord(code[j]!)) j++;
      if (keywords.has(code.slice(i, j))) emit(i, j, 'keyword');
      i = j;
      continue;
    }
    i++;
  }
  pushPlain(n);
  return tokens.length === 0 ? [{ kind: 'plain', text: code }] : tokens;
}
