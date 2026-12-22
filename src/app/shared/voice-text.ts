/** Text helpers of the voice: what the recogniser says is worth a command, the stop word, and cutting an answer into sentences to speak. */

// Phrases a speech model invents out of silence or noise (known cases of Whisper on Russian audio).
const HALLUCINATIONS: readonly RegExp[] = [
  /продолжение следует/u,
  /субтитры\s+(сделал|создал|делал|подготовил|предоставил|добавил)/u,
  /редактор субтитров/u,
  /корректор\s+[а-яё]\./u,
  /спасибо за (просмотр|внимание)/u,
  /подписывайтесь на (канал|мой)/u,
  /ставьте лайк/u,
  /до новых встреч/u,
  /dimatorzok/u,
  /thanks? for watching/u,
  /amara\.org/u,
  /www\.\S+\.\S+/u,
];
const FILLER_ONLY = /^(а+|э+м*|м+|у+|о+|ну|да|угу|ага|хм+|мм+|ах|ох)$/u;
const WORD = /[\p{L}\p{N}]+/gu;

/** true if the text can be a command: not empty, not a known invented phrase, not a single filler, not one word said over and over. */
export function isMeaningful(text: string): boolean {
  if (typeof text !== 'string') return false;
  const lower = text.toLowerCase().replaceAll('ё', 'е');
  const words = lower.match(WORD) ?? [];
  if (words.length === 0) return false;
  if (words.join('').length < 2) return false;
  if (words.length === 1 && FILLER_ONLY.test(words[0]!)) return false;
  for (const re of HALLUCINATIONS) if (re.test(lower.replaceAll('ё', 'е')) || re.test(text.toLowerCase())) return false;
  // the same few words again and again ("да да да да да да")
  if (words.length >= 5 && new Set(words).size <= 2) return false;
  return true;
}

const STOP_WORDS = new Set(['стоп', 'стой', 'хватит', 'замолчи', 'тихо']);

/** The whole phrase is the stop word ("стоп", "стоп!", "Стоп."). A longer phrase that merely contains it is not. */
export function isStopWord(text: string): boolean {
  if (typeof text !== 'string') return false;
  const words = (text.toLowerCase().replaceAll('ё', 'е').match(WORD) ?? []);
  return words.length === 1 && STOP_WORDS.has(words[0]!);
}

export const MAX_SPOKEN_CHARS = 1500;

/** The text of an answer as it is spoken: no code, links, markup. Cut to a limit at the end of a sentence. */
export function toSpokenText(markdown: string): string {
  let t = String(markdown);
  t = t.replace(/```[\s\S]*?```/g, ' Код опущен. ');
  t = t.replace(/`([^`]*)`/g, '$1');
  t = t.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ');
  t = t.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');
  t = t.replace(/https?:\/\/\S+/g, ' ссылка ');
  t = t.replace(/^\s{0,3}#{1,6}\s+/gm, '');
  t = t.replace(/^\s*[-*+]\s+/gm, '');
  t = t.replace(/^\s*\d+[.)]\s+/gm, '');
  t = t.replace(/[*_~>|]+/g, ' ');
  t = t.replace(/\s+/g, ' ').trim();
  if (t.length > MAX_SPOKEN_CHARS) {
    const cut = t.slice(0, MAX_SPOKEN_CHARS);
    const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
    t = end > 200 ? cut.slice(0, end + 1) : cut;
  }
  return t;
}

/** Sentences, each not longer than `max` characters (a long one is cut at a comma or a space). */
export function splitSentences(text: string, max = 300): string[] {
  const parts = text.match(/[^.!?…]+[.!?…]*\s*/gu) ?? [];
  const out: string[] = [];
  for (const raw of parts) {
    let s = raw.trim();
    while (s.length > max) {
      let at = s.lastIndexOf(', ', max);
      if (at < 40) at = s.lastIndexOf(' ', max);
      if (at < 1) at = max;
      out.push(s.slice(0, at + 1).trim());
      s = s.slice(at + 1).trim();
    }
    if (s !== '' && /[\p{L}\p{N}]/u.test(s)) out.push(s);
  }
  return out;
}

/** A first fragment may be cut at a comma when the sentence is longer than this (the first sound should not wait for a long sentence). */
export const FIRST_FRAGMENT_MAX = 80;
const FIRST_FRAGMENT_MIN = 25;

/**
 * Cuts a streamed answer (pieces of text as the model writes it) into sentences to speak, as soon as each one is complete.
 * A code block is not read (it is held back until it closes, then replaced by "Код опущен."). The first fragment may end at a comma when the
 * first sentence is long. The whole spoken text is capped like `toSpokenText`.
 */
export function createSentenceStream() {
  let buffer = '';
  let first = true;
  let spoken = 0;

  const take = (sentence: string, out: string[]) => {
    const text = toSpokenText(sentence);
    if (text === '' || !/[\p{L}\p{N}]/u.test(text) || spoken >= MAX_SPOKEN_CHARS) return;
    spoken += text.length;
    out.push(text);
    first = false;
  };
  const extract = (final: boolean): string[] => {
    const out: string[] = [];
    buffer = buffer.replace(/```[\s\S]*?```/g, ' Код опущен. ');
    const open = buffer.indexOf('```');
    let ready = open === -1 ? buffer : buffer.slice(0, open);
    let held = open === -1 ? '' : buffer.slice(open);
    for (;;) {
      const m = /[.!?…]+(?=\s)|\n/u.exec(ready);
      let cut = m ? m.index + m[0].length : -1;
      if (first && ready.length > FIRST_FRAGMENT_MAX && (cut === -1 || cut > FIRST_FRAGMENT_MAX)) {
        const comma = /[,;:—]\s/u.exec(ready.slice(FIRST_FRAGMENT_MIN));
        if (comma && (cut === -1 || FIRST_FRAGMENT_MIN + comma.index + 1 < cut)) cut = FIRST_FRAGMENT_MIN + comma.index + 1;
      }
      if (cut === -1) break;
      take(ready.slice(0, cut), out);
      ready = ready.slice(cut);
    }
    if (final) {
      if (open === -1) take(ready, out);
      ready = '';
      held = '';
    }
    buffer = ready + held;
    return out;
  };
  return {
    /** New text from the model: the sentences that became complete. */
    push(delta: string): string[] {
      buffer += delta;
      return extract(false);
    },
    /** The answer is over: whatever is left. */
    flush(): string[] {
      return extract(true);
    },
  };
}

/** The wording of the speed for the voice model; 1.0 is the normal speed and adds nothing. */
export function tempoPhrase(tempo: number): string {
  if (tempo < 0.9) return 'говори медленнее обычного';
  if (tempo < 1.05) return '';
  if (tempo < 1.3) return 'говори чуть быстрее обычного, чётко и уверенно';
  return 'говори заметно быстрее обычного, чётко';
}
