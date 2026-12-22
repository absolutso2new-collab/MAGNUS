// The automatic check of the layout used by ui-shot (and by a unit test, with made-up rectangles).
// analyzeRects: the pure part (overlaps of the boxes of neighbouring elements, text that does not fit its box).
// COLLECT_SOURCE: the code that runs INSIDE the page, collects the boxes of the screen and calls analyzeRects.

/**
 * items: [{ id, group, left, top, right, bottom, scrollWidth, clientWidth, scrolls }]
 * Two boxes of one group overlap when they share more than `tolerance` pixels both ways. A box whose text is wider than the box is "clipped"
 * (unless it is meant to scroll). Returns [{ type: 'overlap', a, b } | { type: 'clipped', id }].
 */
function analyzeRects(items, tolerance) {
  var tol = tolerance === undefined ? 1 : tolerance;
  var problems = [];
  for (var i = 0; i < items.length; i++) {
    var a = items[i];
    if (!a.scrolls && a.clientWidth > 0 && a.scrollWidth > a.clientWidth + 1) problems.push({ type: 'clipped', id: a.id });
    for (var j = i + 1; j < items.length; j++) {
      var b = items[j];
      if (a.group !== b.group) continue;
      var w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      var h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (w > tol && h > tol) problems.push({ type: 'overlap', a: a.id, b: b.id });
    }
  }
  return problems;
}

/**
 * boxes: [{ id, top, bottom, textTop, textBottom }]: a framed container and the first and last content (text or control) inside it.
 * The space above the content and the space below it may differ by `tolerance` pixels at most; otherwise: { type: 'asymmetry', id, above, below }.
 */
function analyzeSymmetry(boxes, tolerance) {
  var tol = tolerance === undefined ? 2 : tolerance;
  var problems = [];
  for (var i = 0; i < boxes.length; i++) {
    var b = boxes[i];
    var above = Math.round((b.textTop - b.top) * 10) / 10;
    var below = Math.round((b.bottom - b.textBottom) * 10) / 10;
    if (Math.abs(above - below) > tol) problems.push({ type: 'asymmetry', id: b.id, above: above, below: below });
  }
  return problems;
}

/* eslint-disable */
function collectInPage(analyze, symmetry) {
  var SEL = 'button,input,select,textarea,label,h2,h3,h4,p,li,pre,code,.settings__name,.settings__note,.settings__text,.settings__hint,.switchrow__state,.settings__state,.conn__status,.ds-setting__label,.ds-setting__hint,.ds-switchrow__state,.ds-badge,.ds-item__title,.ds-item__meta,.ds-field__msg,.ds-empty__title,.ds-error__title';
  var root = window.__layoutRoot || document.querySelector('.app__screen');
  if (!root) return { problems: [{ type: 'no-screen' }], count: 0 };
  var visible = function (e) {
    var r = e.getBoundingClientRect();
    var cs = getComputedStyle(e);
    return r.width > 2 && r.height > 2 && !e.closest('.sr-only') && !(e.closest('details:not([open])') && !e.closest('summary')) && cs.visibility !== 'hidden' && cs.position !== 'fixed' && cs.position !== 'sticky';
  };
  var all = Array.prototype.slice.call(root.querySelectorAll(SEL)).filter(visible);
  var leaf = all.filter(function (e) {
    return !all.some(function (o) {
      return o !== e && e.contains(o);
    });
  });
  var groups = new Map();
  var items = leaf.map(function (e) {
    var r = e.getBoundingClientRect();
    var card = e.closest('.settings__card, .ds-section, .ds-card, .ds-empty, .ds-error, .voice-group, .conn__row, .memory__row, .logs__row, .help__topic') || root;
    if (!groups.has(card)) groups.set(card, 'g' + groups.size);
    var cs = getComputedStyle(e);
    var label = (e.getAttribute('data-testid') || e.getAttribute('aria-label') || e.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    return {
      id: e.tagName.toLowerCase() + (e.className && typeof e.className === 'string' ? '.' + e.className.split(' ')[0] : '') + ' «' + label + '»',
      group: groups.get(card),
      left: r.left,
      top: r.top,
      right: r.right,
      bottom: r.bottom,
      scrollWidth: e.scrollWidth,
      clientWidth: e.clientWidth,
      scrolls: cs.overflowX === 'auto' || cs.overflowX === 'scroll' || e.tagName === 'INPUT' || e.tagName === 'SELECT' || e.tagName === 'PRE',
    };
  });
  var cardsNarrow = [];
  var screenW = root.getBoundingClientRect().width;
  Array.prototype.forEach.call(root.querySelectorAll('.settings__card, .ds-section'), function (c) {
    var w = c.getBoundingClientRect().width;
    cardsNarrow.push(Math.round(w));
  });
  var framed = [];
  var CONTENT = 'button,input,select,textarea,.ds-switch,.ds-seg';
  var containers = (window.__layoutRoot ? [root] : []).concat(Array.prototype.slice.call(root.querySelectorAll('*'))).filter(function (e) {
    if (!visible(e)) return false;
    var cs = getComputedStyle(e);
    var full = parseFloat(cs.borderTopWidth) > 0 && parseFloat(cs.borderBottomWidth) > 0 && cs.borderTopStyle !== 'none' && cs.borderBottomStyle !== 'none';
    var stripe = parseFloat(cs.borderLeftWidth) >= 3 && cs.borderLeftStyle !== 'none';
    var inline = cs.display === 'inline' || cs.display === 'inline-block' || cs.display === 'inline-flex';
    var small = e.matches('button,input,select,textarea,.ds-badge,.ds-seg,.ds-seg__btn,.pill,.ds-tabs,.ds-tabs__tab,.btn');
    return (full || stripe) && !inline && !small && e.getBoundingClientRect().height > 24;
  });
  containers.forEach(function (c) {
    var cr = c.getBoundingClientRect();
    var tops = [];
    var bottoms = [];
    var add = function (r) {
      if (r.width < 1 || r.height < 1) return;
      tops.push(r.top);
      bottoms.push(r.bottom);
    };
    var walker = document.createTreeWalker(c, NodeFilter.SHOW_TEXT);
    var n;
    while ((n = walker.nextNode())) {
      if (!n.nodeValue || n.nodeValue.trim() === '') continue;
      var p = n.parentElement;
      if (!p || !visible(p) || p.closest('button,input,select,textarea,.sr-only')) continue;
      var rg = document.createRange();
      rg.selectNodeContents(n);
      add(rg.getBoundingClientRect());
    }
    Array.prototype.forEach.call(c.querySelectorAll(CONTENT), function (e) {
      if (visible(e) && !e.closest('.sr-only') && !(e.parentElement && e.parentElement.closest('.ds-switch,.ds-seg') && !e.matches('.ds-switch,.ds-seg'))) add(e.getBoundingClientRect());
    });
    if (tops.length === 0) return;
    var lbl = (c.getAttribute('data-testid') || (typeof c.className === 'string' ? c.className.split(' ')[0] : '') || c.tagName.toLowerCase()) + ' «' + (c.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 30) + '»';
    framed.push({ id: lbl, top: cr.top, bottom: cr.bottom, textTop: Math.min.apply(null, tops), textBottom: Math.max.apply(null, bottoms) });
  });
  var asym = symmetry(framed, 2);
  return { problems: analyze(items, 1).slice(0, 12).concat(asym.slice(0, 20)), asymmetries: asym.length, framed: framed.length, count: items.length, cardWidths: cardsNarrow, screenWidth: Math.round(screenW) };
}
/* eslint-enable */

const COLLECT_SOURCE = '(' + collectInPage.toString() + ')(' + analyzeRects.toString() + ',' + analyzeSymmetry.toString() + ')';

module.exports = { analyzeRects, analyzeSymmetry, COLLECT_SOURCE };
