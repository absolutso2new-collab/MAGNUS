import { describe, expect, it } from 'vitest';
import { checkClick, checkType, formatLinks, formatRead, isLoginAddress, looksLikeCardNumber, realHref, shortUrl, splitParts, type RawElement, type RawSnapshot } from '../src/app/main/browser/page-text.js';
import { EXTRACT_SCRIPT, clickScript, typeScript } from '../src/app/main/browser/page-script.js';

const el = (over: Partial<RawElement>): RawElement => ({ tag: 'a', text: 'x', href: 'https://example.com/', ...over });

describe('reading in parts', () => {
  const long = Array.from({ length: 200 }, (_, i) => `# Раздел ${i}\n\nТекст раздела ${i}, в котором есть ссылка [${i + 1}] и ещё слова для объёма.`).join('\n\n');
  const snap: RawSnapshot = { url: 'https://example.com/a?token=1#x', title: 'Большая', text: long, elements: Array.from({ length: 200 }, (_, i) => el({ text: `Ссылка ${i}`, href: `https://example.com/${i}` })) };
  it('every part is within the limit (about 3000 tokens = 9000 characters) and says where it is', () => {
    const r = formatRead(snap, 1, 9000);
    expect(r.text.length).toBeLessThanOrEqual(9200);
    expect(r.pages).toBeGreaterThan(1);
    expect(r.text).toContain(`Часть 1 из ${r.pages}`);
    expect(r.text).toContain('browser_read со страницей 2');
  });
  it('the parts together are the whole text, nothing lost, nothing repeated', () => {
    const parts = splitParts(long, 2000);
    expect(parts.join('\n\n').replace(/\s+/g, ' ')).toBe(long.replace(/\s+/g, ' '));
    expect(Math.max(...parts.map((p) => p.length))).toBeLessThanOrEqual(2000);
  });
  it('links named in a part are listed under that part with their numbers and addresses', () => {
    const r = formatRead(snap, 1, 9000);
    expect(r.text).toMatch(/\[1\] Ссылка 0 → https:\/\/example\.com\/0/);
  });
  it('the address in the heading has no query and no fragment', () => {
    expect(formatRead(snap, 1, 9000).text).toContain('Адрес: https://example.com/a');
    expect(formatRead(snap, 1, 9000).text).not.toContain('token=1');
    expect(shortUrl('https://e.com/p?q=secret#f')).toBe('https://e.com/p');
  });
  it('the list of links is paged within the limit too', () => {
    const r = formatLinks(snap, 1, 2000);
    expect(r.text.length).toBeLessThanOrEqual(2300);
    expect(r.pages).toBeGreaterThan(1);
  });
  it('an empty page and a page number past the end are answered, not crashed', () => {
    expect(formatRead({ url: 'https://e.com/', title: '', text: '', elements: [] }, 1, 9000).text).toContain('нет видимого текста');
    expect(formatRead(snap, 99999, 9000).page).toBe(formatRead(snap, 99999, 9000).pages);
  });
  it('control and direction characters in a page are removed', () => {
    const dirty = `x${String.fromCharCode(0)}y${String.fromCharCode(0x202e)}z${String.fromCharCode(0x2028)}w`;
    const r = formatRead({ url: 'https://e.com/', title: `a${String.fromCharCode(0x202e)}b`, text: dirty, elements: [] }, 1, 9000);
    for (const c of [0, 0x202e, 0x2028]) expect(r.text.includes(String.fromCharCode(c))).toBe(false);
  });
});

describe('search result addresses', () => {
  it('a DuckDuckGo redirect link gives the real address', () => {
    expect(realHref('https://duckduckgo.com/l/?uddg=https%3A%2F%2Fru.wikipedia.org%2Fwiki%2FX&rut=abc')).toBe('https://ru.wikipedia.org/wiki/X');
    expect(realHref('//duckduckgo.com/l/?uddg=https%3A%2F%2Fa.org%2F')).toBe('//duckduckgo.com/l/?uddg=https%3A%2F%2Fa.org%2F');
    expect(realHref('https://example.com/x')).toBe('https://example.com/x');
  });
});

describe('what the agent may click and type', () => {
  it('sign-in and payment addresses', () => {
    for (const u of ['https://accounts.google.com/signin', 'https://login.microsoftonline.com/', 'https://github.com/login', 'https://shop.example.com/checkout', 'https://example.com/login?next=/', 'https://www.paypal.com/', 'https://checkout.stripe.com/pay/x', 'https://auth.example.com/', 'https://passport.yandex.ru/auth']) expect(isLoginAddress(u), u).toBe(true);
    for (const u of ['https://ru.wikipedia.org/wiki/Вход', 'https://example.com/blog/login-tips', 'https://id.wikipedia.org/', 'https://example.com/']) expect(isLoginAddress(u), u).toBe(false);
  });
  it('clicks: an ordinary link and button are fine; password, payment, login forms and sign-in links are not', () => {
    expect(checkClick(el({}), 'https://example.com/').ok).toBe(true);
    expect(checkClick(el({ tag: 'button', type: 'button', text: 'Показать ещё', href: undefined }), 'https://example.com/').ok).toBe(true);
    expect(checkClick(el({ tag: 'input', type: 'password' }), 'https://example.com/').ok).toBe(false);
    expect(checkClick(el({ tag: 'button', type: 'submit', text: 'Отправить', inForm: true, formHasPassword: true }), 'https://example.com/').ok).toBe(false);
    expect(checkClick(el({ tag: 'button', type: 'submit', text: 'Pay', inForm: true, formHasPayment: true }), 'https://example.com/').ok).toBe(false);
    expect(checkClick(el({ tag: 'button', type: 'submit', text: 'Войти', inForm: true }), 'https://example.com/').ok).toBe(false);
    expect(checkClick(el({ tag: 'button', type: 'submit', text: 'Вход', inForm: true }), 'https://example.com/').ok).toBe(false);
    expect(checkClick(el({ tag: 'button', type: 'submit', text: 'Подтвердить платёж', inForm: true }), 'https://example.com/').ok).toBe(false);
    expect(checkClick(el({ tag: 'button', type: 'submit', text: 'Найти', inForm: true }), 'https://example.com/').ok).toBe(true);
    expect(checkClick(el({ href: 'https://accounts.google.com/signin' }), 'https://example.com/').ok).toBe(false);
    expect(checkClick(el({ href: 'https://duckduckgo.com/l/?uddg=https%3A%2F%2Faccounts.google.com%2Fsignin' }), 'https://example.com/').ok).toBe(false);
    expect(checkClick(el({}), 'https://accounts.google.com/signin').ok).toBe(false);
    expect(checkClick(el({ disabled: true }), 'https://example.com/').ok).toBe(false);
    expect(checkClick(undefined, 'https://example.com/').ok).toBe(false);
  });
  it('typing: an ordinary field is fine; not passwords, not payment fields, not login forms, not card numbers or keys', () => {
    const field = el({ tag: 'input', type: 'text', href: undefined, label: 'Поиск' });
    expect(checkType(field, 'как настроить роутер', 'https://example.com/').ok).toBe(true);
    expect(checkType({ ...field, type: 'password' }, 'x', 'https://example.com/').ok).toBe(false);
    expect(checkType({ ...field, autocomplete: 'cc-number' }, '1', 'https://example.com/').ok).toBe(false);
    expect(checkType({ ...field, name: 'card_cvv' }, '123', 'https://example.com/').ok).toBe(false);
    expect(checkType({ ...field, label: 'Номер карты' }, '1', 'https://example.com/').ok).toBe(false);
    expect(checkType({ ...field, formHasPassword: true }, 'me@e.com', 'https://example.com/').ok).toBe(false);
    expect(checkType({ ...field, formHasPayment: true }, 'Иван', 'https://example.com/').ok).toBe(false);
    expect(checkType(field, '4111 1111 1111 1111', 'https://example.com/').ok).toBe(false);
    expect(checkType(field, 'sk-abcdefghijklmnopqrstuvwxyz', 'https://example.com/').ok).toBe(false);
    expect(checkType(field, 'мой пароль: hunter2hunter2', 'https://example.com/').ok).toBe(false);
    expect(checkType(field, 'x', 'https://accounts.google.com/').ok).toBe(false);
    expect(checkType({ ...field, tag: 'button' }, 'x', 'https://example.com/').ok).toBe(false);
    expect(checkType({ ...field, type: 'hidden' }, 'x', 'https://example.com/').ok).toBe(false);
    expect(checkType(field, 'секрет-значение-123', 'https://example.com/', ['секрет-значение-123']).ok).toBe(false);
  });
  it('card numbers: the Luhn check, with spaces and dashes; an order number is not one', () => {
    expect(looksLikeCardNumber('4111 1111 1111 1111')).toBe(true);
    expect(looksLikeCardNumber('4111-1111-1111-1111')).toBe(true);
    expect(looksLikeCardNumber('5500005555555559')).toBe(true);
    expect(looksLikeCardNumber('заказ 1234567890123')).toBe(false);
    expect(looksLikeCardNumber('2026')).toBe(false);
  });
});

describe('the scripts that run inside the page', () => {
  it('are plain expressions, never fetch or send anything, never open a window', () => {
    for (const s of [EXTRACT_SCRIPT, clickScript(3), typeScript(2, 'текст "с кавычками" и \\ и `')]) {
      expect(() => new Function(`return ${s}`)).not.toThrow();
      expect(s).not.toMatch(/fetch\(|XMLHttpRequest|WebSocket|sendBeacon|window\.open|eval\(|new Function|import\(/);
    }
  });
  it('the typed text is a safe string literal in the script', () => {
    const s = typeScript(1, '"; alert(1); //');
    expect(s).toContain(JSON.stringify('"; alert(1); //'));
    expect(() => new Function(`return ${s}`)).not.toThrow();
  });
  it('the numbers in the scripts are integers whatever is passed', () => {
    expect(clickScript(2.9 as number)).toContain('[2 - 1]');
  });
  it('hidden text is skipped (the usual place to hide an injected instruction)', () => {
    expect(EXTRACT_SCRIPT).toContain('display === \'none\'');
    expect(EXTRACT_SCRIPT).toContain('aria-hidden');
    expect(EXTRACT_SCRIPT).toContain('opacity');
  });
});
