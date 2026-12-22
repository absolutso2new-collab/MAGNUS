import { MEMORY_MAX_TEXT } from '../app/shared/memory.js';

export type MemoryTextCheck = { ok: true; text: string } | { ok: false; reason: 'empty' | 'too_long' | 'control_chars' | 'known_secret' | 'secret_like' };

/** What a human reads in the window for each refusal. Never contains the text or a part of it. */
export const MEMORY_REFUSAL_TEXT: Readonly<Record<Exclude<MemoryTextCheck, { ok: true }>['reason'], string>> = {
  empty: 'Текст пустой',
  too_long: `Слишком длинная запись (не больше ${MEMORY_MAX_TEXT} символов)`,
  control_chars: 'В тексте есть управляющие символы',
  known_secret: 'В тексте есть значение, которое приложение хранит как секрет. Такое в память не сохраняется',
  secret_like: 'Похоже на ключ, токен или пароль. Такое в память не сохраняется',
};

/** NUL and other control characters (tab and line breaks are fine), invisible direction and format characters. */
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]/;

/** Line and paragraph separators (U+2028, U+2029): many models read them as a line break. */
const LINE_SEPARATORS = /[\p{Zl}\p{Zp}]/u;

const SECRET_PATTERNS: readonly RegExp[] = [
  /\bBearer\s+[A-Za-z0-9._~+/-]{10,}/i,
  /\bsk-[A-Za-z0-9_-]{16,}/,
  /\bAIza[0-9A-Za-z_-]{20,}/,
  /\bgsk_[A-Za-z0-9]{16,}/,
  /\b(?:ghp|gho|ghs|ghu|github_pat)_[A-Za-z0-9_]{20,}/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  // "password: value", "пароль = value", "api_key=value": the word and a value of at least 6 characters without spaces
  /(?:password|passwd|pwd|secret|token|api[_ -]?key|пароль|токен|секрет|ключ)\s*[:=]\s*\S{6,}/i,
  // an address with a login and password inside
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s:@/]+:[^\s@/]+@/i,
];

/** A long run of letters and digits without spaces: a token, a key or a digest (a path has backslashes and dots, so it does not match). */
const LONG_TOKEN = /[A-Za-z0-9+/_-]{32,}={0,2}/g;

const MIN_KNOWN_SECRET = 6;

/**
 * Checks a note before it is stored. A safety net, not a guarantee: the regular expressions do not catch everything,
 * so the owner still sees the text before it is saved. The answer never repeats the text.
 */
export function checkMemoryText(raw: string, knownSecrets: readonly (string | undefined)[]): MemoryTextCheck {
  const text = raw.trim();
  if (text === '') return { ok: false, reason: 'empty' };
  if (text.length > MEMORY_MAX_TEXT) return { ok: false, reason: 'too_long' };
  if (CONTROL.test(text) || LINE_SEPARATORS.test(text)) return { ok: false, reason: 'control_chars' };
  for (const s of knownSecrets) {
    if (s !== undefined && s.length >= MIN_KNOWN_SECRET && text.includes(s)) return { ok: false, reason: 'known_secret' };
  }
  if (SECRET_PATTERNS.some((re) => re.test(text))) return { ok: false, reason: 'secret_like' };
  for (const m of text.matchAll(LONG_TOKEN)) {
    if (/[A-Za-z]/.test(m[0]) && /\d/.test(m[0])) return { ok: false, reason: 'secret_like' };
  }
  return { ok: true, text };
}
