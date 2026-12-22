/**
 * Scripts that run INSIDE the web page, in an isolated world of the page (own globals: the page cannot change the functions below, but sees
 * the same DOM). They only read the page and, on the agent's request, click or type; they never send anything anywhere.
 * Every script is an expression that returns plain data.
 */

export const MAX_ELEMENTS = 1500;
export const MAX_TEXT_CHARS = 400_000;

/** Returns { url, title, text, elements }; keeps the elements in globalThis.__magnusEls for click and type. */
export const EXTRACT_SCRIPT = `(() => {
  const MAX_EL = ${MAX_ELEMENTS};
  const MAX_TEXT = ${MAX_TEXT_CHARS};
  const els = [];
  const infos = [];
  let out = '';
  let size = 0;
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'CANVAS', 'IFRAME', 'OBJECT', 'EMBED', 'HEAD', 'META', 'LINK', 'AUDIO', 'VIDEO', 'MAP']);
  const BLOCK = new Set(['P', 'DIV', 'SECTION', 'ARTICLE', 'MAIN', 'HEADER', 'FOOTER', 'NAV', 'ASIDE', 'UL', 'OL', 'LI', 'TABLE', 'TR', 'FORM', 'PRE', 'BLOCKQUOTE', 'FIGURE', 'FIGCAPTION', 'DETAILS', 'SUMMARY', 'DL', 'DT', 'DD', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HR', 'FIELDSET']);
  const push = (s) => {
    if (size > MAX_TEXT) return;
    out += s;
    size += s.length;
  };
  const hidden = (e) => {
    if (e.hasAttribute('hidden') || e.getAttribute('aria-hidden') === 'true') return true;
    const s = getComputedStyle(e);
    if (s.display === 'none' || s.visibility === 'hidden' || s.visibility === 'collapse') return true;
    if (parseFloat(s.opacity) === 0) return true;
    if (parseFloat(s.fontSize) < 2) return true;
    const r = e.getBoundingClientRect();
    if ((r.width < 2 || r.height < 2) && s.overflow !== 'visible') return true;
    if (r.right < -50 || r.bottom < -50 && window.scrollY === 0) return true;
    return false;
  };
  const textOf = (e) => (e.innerText || e.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 200);
  const labelOf = (e) => {
    const aria = e.getAttribute('aria-label');
    if (aria) return aria.trim().slice(0, 150);
    if (e.id) {
      const l = document.querySelector('label[for="' + CSS.escape(e.id) + '"]');
      if (l) return textOf(l);
    }
    const wrap = e.closest('label');
    if (wrap) return textOf(wrap);
    return (e.getAttribute('title') || '').slice(0, 150);
  };
  const number = (e, tag) => {
    if (els.length >= MAX_EL) return 0;
    els.push(e);
    const form = e.closest ? e.closest('form') : null;
    const info = { tag: tag };
    if (tag === 'input') info.type = (e.getAttribute('type') || 'text').toLowerCase();
    if (e.getAttribute('name')) info.name = e.getAttribute('name').slice(0, 80);
    if (e.id) info.id = e.id.slice(0, 80);
    if (e.getAttribute('autocomplete')) info.autocomplete = e.getAttribute('autocomplete').slice(0, 40);
    const lab = labelOf(e);
    if (lab) info.label = lab;
    if (e.getAttribute('placeholder')) info.placeholder = e.getAttribute('placeholder').slice(0, 100);
    if (tag === 'a') {
      info.href = e.href || '';
      info.text = textOf(e) || (e.querySelector('img') ? (e.querySelector('img').alt || '') : '');
    } else if (tag === 'button') {
      info.text = textOf(e) || e.value || '';
      info.type = (e.getAttribute('type') || 'submit').toLowerCase();
    } else if (tag === 'input' && ['submit', 'button', 'reset'].indexOf(info.type) >= 0) {
      info.text = e.value || '';
    }
    if (form) {
      info.inForm = true;
      info.formHasPassword = !!form.querySelector('input[type="password"]');
      info.formHasPayment = !!form.querySelector('input[autocomplete^="cc-"], input[name*="card" i], input[name*="cvv" i], input[name*="cvc" i], input[id*="card" i]');
    }
    if (e.disabled) info.disabled = true;
    infos.push(info);
    return els.length;
  };
  const walk = (node, depth) => {
    if (size > MAX_TEXT || depth > 60) return;
    if (node.nodeType === 3) {
      const t = node.nodeValue.replace(/\\s+/g, ' ');
      if (t.trim() !== '') push(t);
      return;
    }
    if (node.nodeType !== 1) return;
    const tag = node.tagName.toUpperCase();
    if (SKIP.has(tag)) return;
    if (hidden(node)) return;
    const block = BLOCK.has(tag);
    if (/^H[1-6]$/.test(tag)) push('\\n\\n' + '#'.repeat(Number(tag[1])) + ' ');
    else if (tag === 'LI') push('\\n- ');
    else if (tag === 'BR') push('\\n');
    else if (block) push(tag === 'P' || tag === 'UL' || tag === 'OL' || tag === 'TABLE' || tag === 'SECTION' || tag === 'ARTICLE' ? '\\n\\n' : '\\n');
    if (tag === 'TD' || tag === 'TH') push(' | ');
    if (tag === 'IMG') {
      const alt = (node.getAttribute('alt') || '').trim();
      if (alt) push('[картинка: ' + alt.slice(0, 100) + '] ');
      return;
    }
    let n = 0;
    if (tag === 'A' && node.getAttribute('href') !== null) n = number(node, 'a');
    else if (tag === 'BUTTON') n = number(node, 'button');
    else if (tag === 'INPUT' && (node.getAttribute('type') || 'text').toLowerCase() !== 'hidden') n = number(node, 'input');
    else if (tag === 'TEXTAREA') n = number(node, 'textarea');
    else if (tag === 'SELECT') n = number(node, 'select');
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
      const info = infos[n - 1];
      const t = info && (info.text || info.label || info.placeholder || info.name || '');
      if (n) push('[' + (tag === 'SELECT' ? 'список' : 'поле') + ': ' + t + '] [' + n + '] ');
      return;
    }
    if (node.shadowRoot) walk(node.shadowRoot, depth + 1);
    for (let c = node.firstChild; c; c = c.nextSibling) walk(c, depth + 1);
    if (n) push(' [' + n + '] ');
    if (block) push(/^H[1-6]$/.test(tag) ? '\\n\\n' : '\\n');
  };
  walk(document.body || document.documentElement, 0);
  globalThis.__magnusEls = els;
  const text = out.replace(/[ \\t]+\\n/g, '\\n').replace(/\\n[ \\t]+/g, '\\n').replace(/[ \\t]{2,}/g, ' ').replace(/\\n{3,}/g, '\\n\\n').trim();
  return { url: location.href, title: document.title || '', text: text, elements: infos };
})()`;

/** Clicks element number `n` of the last extraction. Returns { ok, reason? }. */
export const clickScript = (n: number): string => `(() => {
  const els = globalThis.__magnusEls || [];
  const e = els[${Math.trunc(n)} - 1];
  if (!e || !e.isConnected) return { ok: false, reason: 'gone' };
  if (e.tagName === 'A') e.target = '_self';
  e.scrollIntoView({ block: 'center' });
  e.click();
  return { ok: true };
})()`;

/** Types `text` into field number `n` (the value is set the way the page itself would see it: input and change events). */
export const typeScript = (n: number, text: string): string => `(() => {
  const els = globalThis.__magnusEls || [];
  const e = els[${Math.trunc(n)} - 1];
  if (!e || !e.isConnected) return { ok: false, reason: 'gone' };
  const tag = e.tagName;
  if (tag !== 'INPUT' && tag !== 'TEXTAREA') return { ok: false, reason: 'not-a-field' };
  if ((e.getAttribute('type') || 'text').toLowerCase() === 'password') return { ok: false, reason: 'password' };
  e.scrollIntoView({ block: 'center' });
  e.focus();
  const proto = tag === 'INPUT' ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(e, ${JSON.stringify(text)});
  e.dispatchEvent(new Event('input', { bubbles: true }));
  e.dispatchEvent(new Event('change', { bubbles: true }));
  return { ok: true };
})()`;

export const scrollScript = (direction: 'up' | 'down' | 'top' | 'bottom'): string => `(() => {
  const h = window.innerHeight * 0.85;
  const d = ${JSON.stringify(direction)};
  if (d === 'top') window.scrollTo(0, 0);
  else if (d === 'bottom') window.scrollTo(0, document.documentElement.scrollHeight);
  else window.scrollBy(0, d === 'down' ? h : -h);
  return { y: Math.round(window.scrollY), max: Math.round(document.documentElement.scrollHeight - window.innerHeight) };
})()`;
