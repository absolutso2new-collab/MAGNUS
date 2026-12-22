/**
 * The pure part of the browser of Magnus: what the page script returns, how it is cut into parts for the model, which elements the
 * agent may click or type into, and how a search result address is read. No Electron, no network: tested with made-up pages.
 */
import { checkMemoryText } from '../../../security/memory-filter.js';

/** One interactive element, as the page script reports it. The number `n` of an element is its place in the list plus one. */
export interface RawElement {
  tag: 'a' | 'button' | 'input' | 'textarea' | 'select';
  type?: string;
  name?: string;
  id?: string;
  autocomplete?: string;
  label?: string;
  placeholder?: string;
  text?: string;
  href?: string;
  inForm?: boolean;
  formHasPassword?: boolean;
  formHasPayment?: boolean;
  disabled?: boolean;
}

export interface RawSnapshot {
  url: string;
  title: string;
  /** Visible text: headings as "# ", list items as "- ", paragraphs apart, links and buttons followed by their number "[n]". */
  text: string;
  elements: RawElement[];
}

export const LINK_TEXT_MAX = 120;
export const LINK_HREF_MAX = 300;
const MAX_LINKS_PER_PART = 40;

const clean = (t: string): string => t.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f​-‏‪-‮⁠-⁯﻿]/g, '').replace(/[\p{Zl}\p{Zp}]/gu, ' ');

/** A DuckDuckGo result link points to its own redirector; the real address is in the "uddg" parameter. */
export function realHref(href: string): string {
  try {
    const u = new URL(href);
    if (/(^|\.)duckduckgo\.com$/i.test(u.hostname) && u.pathname === '/l/') {
      const target = u.searchParams.get('uddg');
      if (target) return target;
    }
  } catch {
    // not an absolute address: left as it is
  }
  return href;
}

/** The address without the part after "?" and "#": for the journal, the tab and the approval window (queries may carry personal data). */
export function shortUrl(raw: string): string {
  try {
    const u = new URL(raw);
    return `${u.protocol}//${u.host}${u.pathname}`.slice(0, 300);
  } catch {
    return '';
  }
}

export function elementLabel(el: RawElement): string {
  const base = el.text || el.label || el.placeholder || el.name || el.id || el.type || el.tag;
  return clean(base).replace(/\s+/g, ' ').trim().slice(0, LINK_TEXT_MAX);
}

/** [n] text → address, for the elements that have an address; buttons and fields get their kind. */
function linkLine(el: RawElement, n: number): string {
  const label = elementLabel(el) || '(без текста)';
  if (el.tag === 'a' && el.href) return `[${n}] ${label} → ${clean(realHref(el.href)).slice(0, LINK_HREF_MAX)}`;
  const kind = el.tag === 'input' ? `поле ${el.type ?? 'text'}` : el.tag === 'textarea' ? 'поле' : el.tag === 'select' ? 'список' : 'кнопка';
  return `[${n}] ${label} (${kind})`;
}

export interface ReadResult {
  text: string;
  page: number;
  pages: number;
}

/** Splits `text` into parts of at most `max` characters, at paragraph breaks when possible. */
export function splitParts(text: string, max: number): string[] {
  const parts: string[] = [];
  let rest = text.trim();
  while (rest.length > max) {
    const window = rest.slice(0, max);
    let cut = window.lastIndexOf('\n\n');
    if (cut < max * 0.5) cut = window.lastIndexOf('\n');
    if (cut < max * 0.5) cut = window.lastIndexOf(' ');
    if (cut < max * 0.3) cut = max;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  parts.push(rest);
  return parts.filter((p, i) => p !== '' || i === 0);
}

/** `browser_read`: part `page` of the text with the links that are named in this part. The whole answer is at most `pageChars` characters. */
export function formatRead(snap: RawSnapshot, page: number, pageChars: number): ReadResult {
  const footerBudget = Math.floor(pageChars * 0.25);
  const parts = splitParts(clean(snap.text), pageChars - footerBudget - 400);
  const pages = parts.length;
  const p = Math.min(Math.max(1, page), pages);
  const body = parts[p - 1] ?? '';
  const named = [...body.matchAll(/\[(\d{1,4})\]/g)].map((m) => Number(m[1]));
  const seen = new Set<number>();
  const lines: string[] = [];
  for (const n of named) {
    const el = snap.elements[n - 1];
    if (!el || seen.has(n) || lines.length >= MAX_LINKS_PER_PART) continue;
    seen.add(n);
    lines.push(linkLine(el, n));
  }
  let footer = lines.join('\n');
  if (footer.length > footerBudget) footer = footer.slice(0, footerBudget).replace(/\n[^\n]*$/, '');
  const head = `Заголовок: ${clean(snap.title).slice(0, 200) || '(без заголовка)'}\nАдрес: ${shortUrl(snap.url)}\nЧасть ${p} из ${pages}`;
  const next = p < pages ? `\nДальше: browser_read со страницей ${p + 1}.` : '\nЭто конец страницы.';
  const out = `${head}\n\n${body === '' ? '(на странице нет видимого текста)' : body}${footer ? `\n\nСсылки и элементы из этой части:\n${footer}` : ''}${next}`;
  return { text: out.slice(0, pageChars + 200), page: p, pages };
}

/** `browser_links`: the numbered list of everything that can be opened or clicked, `page` of it (in the same size limit). */
export function formatLinks(snap: RawSnapshot, page: number, pageChars: number): ReadResult {
  const lines = snap.elements.map((el, i) => linkLine(el, i + 1));
  const parts: string[] = [];
  let cur = '';
  for (const line of lines) {
    if (cur.length + line.length + 1 > pageChars - 300 && cur !== '') {
      parts.push(cur);
      cur = '';
    }
    cur += (cur === '' ? '' : '\n') + line;
  }
  parts.push(cur);
  const pages = parts.length;
  const p = Math.min(Math.max(1, page), pages);
  const body = parts[p - 1] || '(на странице нет ссылок и элементов)';
  const next = p < pages ? `\nДальше: browser_links со страницей ${p + 1}.` : '';
  return { text: `Адрес: ${shortUrl(snap.url)}\nСписок ${p} из ${pages}\n\n${body}${next}`, page: p, pages };
}

const LOGIN_HOSTS = new Set(['accounts.google.com', 'login.live.com', 'login.microsoftonline.com', 'login.yahoo.com', 'appleid.apple.com', 'id.apple.com', 'signin.aws.amazon.com', 'auth.openai.com', 'id.vk.com', 'oauth.vk.com', 'passport.yandex.ru', 'passport.yandex.com', 'id.tinkoff.ru', 'online.sberbank.ru']);
const LOGIN_HOST_PREFIX = /^(login|signin|sign-in|sso|auth|oauth|accounts|passport)\./i;
const LOGIN_HOST_SUFFIX = /(^|\.)(auth0\.com|okta\.com|onelogin\.com|paypal\.com|stripe\.com|pay\.google\.com|yoomoney\.ru|yookassa\.ru|cloudpayments\.ru|robokassa\.ru|payeer\.com|payu\.com|checkout\.com|adyen\.com)$/i;
const LOGIN_PATH = /^\/(login|log-in|logon|signin|sign-in|sign_in|signup|sign-up|register|auth|oauth2?|sso|account\/login|accounts\/login|checkout|payment|payments|pay|billing|cart\/checkout|order\/pay)(\/|$|\?)/i;
const LOGIN_TEXT = /(войти|вход(?![\p{L}])|авторизац|log ?in|sign ?in|оплат|оформить заказ|купить|pay now|buy now|checkout|place order|подтвердить плат[её]ж)/iu;
const PAYMENT_FIELD = /(card|cvv|cvc|cc-|iban|expir|security.?code|карт|срок действия|cardnumber|pan\b|номер карты)/i;

/** True for an address that is a sign-in or payment page (by name, by start of the name or by the path). */
export function isLoginAddress(raw: string): boolean {
  try {
    const u = new URL(raw);
    const h = u.hostname.toLowerCase();
    return LOGIN_HOSTS.has(h) || LOGIN_HOST_PREFIX.test(h) || LOGIN_HOST_SUFFIX.test(h) || LOGIN_PATH.test(u.pathname + (u.search ? '?' : '')) || (h === 'github.com' && /^\/(login|session)/.test(u.pathname));
  } catch {
    return false;
  }
}

export type InputVerdict = { ok: true } | { ok: false; reason: string };

const deny = (reason: string): InputVerdict => ({ ok: false, reason });

function isPaymentField(el: RawElement): boolean {
  return /(^|\b)cc-/.test(el.autocomplete ?? '') || PAYMENT_FIELD.test([el.name, el.id, el.label, el.placeholder].filter(Boolean).join(' '));
}

/** May the agent click this element? Never inside a sign-in or payment form, never on a way to a sign-in or payment page. */
export function checkClick(el: RawElement | undefined, pageUrl: string): InputVerdict {
  if (!el) return deny('Элемента с таким номером нет на странице. Сначала прочитайте страницу или список ссылок заново.');
  if (el.disabled) return deny('Этот элемент недоступен для нажатия.');
  if (isLoginAddress(pageUrl)) return deny('Это страница входа или оплаты: на таких страницах Магнус ничего не нажимает.');
  if (el.type === 'password' || isPaymentField(el)) return deny('Это поле пароля или оплаты: Магнус его не трогает.');
  if (el.formHasPassword || el.formHasPayment) return deny('Это форма входа или оплаты: Магнус её не отправляет.');
  if (el.tag === 'a' && el.href && isLoginAddress(realHref(el.href))) return deny('Эта ссылка ведёт на страницу входа или оплаты: Магнус по ней не переходит.');
  if ((el.tag === 'button' || el.type === 'submit') && el.inForm && LOGIN_TEXT.test(elementLabel(el))) return deny('Эта кнопка отправляет форму входа или оплаты: Магнус её не нажимает.');
  return { ok: true };
}

/** Luhn check: a run of 13..19 digits that is a valid card number. */
export function looksLikeCardNumber(text: string): boolean {
  for (const m of text.matchAll(/(?:\d[ -]?){13,19}/g)) {
    const digits = m[0].replace(/\D/g, '');
    if (digits.length < 13 || digits.length > 19) continue;
    let sum = 0;
    for (let i = 0; i < digits.length; i++) {
      let d = Number(digits[digits.length - 1 - i]);
      if (i % 2 === 1) {
        d *= 2;
        if (d > 9) d -= 9;
      }
      sum += d;
    }
    if (sum % 10 === 0) return true;
  }
  return false;
}

/** May the agent type this text into this field? No passwords, no payment fields, no login forms, no card numbers or keys in the text. */
export function checkType(el: RawElement | undefined, text: string, pageUrl: string, knownSecrets: readonly (string | undefined)[] = []): InputVerdict {
  if (!el) return deny('Поля с таким номером нет на странице. Сначала прочитайте страницу или список ссылок заново.');
  if (el.tag !== 'input' && el.tag !== 'textarea') return deny('В этот элемент нельзя вводить текст.');
  if (el.disabled) return deny('Это поле недоступно для ввода.');
  if (isLoginAddress(pageUrl)) return deny('Это страница входа или оплаты: на таких страницах Магнус ничего не вводит.');
  if (el.type === 'password') return deny('Это поле пароля: Магнус не вводит пароли.');
  if (el.type === 'hidden' || el.type === 'file' || el.type === 'checkbox' || el.type === 'radio' || el.type === 'submit' || el.type === 'button') return deny('В это поле нельзя вводить текст.');
  if (isPaymentField(el)) return deny('Это поле оплаты: Магнус не вводит данные карт.');
  if (el.formHasPassword || el.formHasPayment) return deny('Это форма входа или оплаты: Магнус в неё ничего не вводит.');
  if (looksLikeCardNumber(text)) return deny('Текст похож на номер банковской карты: такое Магнус не вводит.');
  const secret = checkMemoryText(text, knownSecrets);
  if (!secret.ok && (secret.reason === 'secret_like' || secret.reason === 'known_secret')) return deny('Текст похож на пароль, ключ или токен: такое Магнус не вводит.');
  return { ok: true };
}
