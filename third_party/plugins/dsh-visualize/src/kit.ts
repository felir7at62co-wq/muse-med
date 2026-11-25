/**
 * The moving parts generated cards share: numbers whose digits roll, bars
 * that fill, keyed rows that move to their new place, and the sweep of a
 * thing that just finished. They follow the frame's theme tokens, and where
 * the reader asks for less motion, or the host does, they jump to their end
 * states.
 *
 * - `<viz-num value="130">` rolls each digit to its new value. `unit` follows
 *   the number; every other attribute name of `dshViz.fmt` (`digits`, `sig`,
 *   `percent`, `compact`, `sign`, `currency`) formats it.
 * - `<viz-bar value="17" max="40">` fills to `value` of `max`; `done` turns it
 *   to the finished colour.
 * - `dshViz.rows(list, items, { key, render, done })` draws one child of
 *   `list` per item: `render(item, row, index)` fills the row element, `key(item, index)`
 *   names it, so a row keeps its element, moves when the order changes, and
 *   leaves when its item does. A row whose `done(item)` becomes true sweeps.
 * - `dshViz.sweep(el)` plays the finishing sweep over an element once.
 *
 * @module @nagi-ovo/dsh-visualize/kit
 */

/** Styles of the kit, appended to the frame stylesheet. */
export const KIT_CSS = `
:root { --viz-ease: cubic-bezier(0.3, 1.25, 0.5, 1); --viz-done: light-dark(rgb(0 168 96), rgb(38 196 122)); }
[hidden] { display: none !important; }
viz-num { display: inline-block; font-variant-numeric: tabular-nums; }
viz-bar { display: block; height: 6px; }
.viz-sweep { position: relative; overflow: clip; }
.viz-sweep::after { content: ''; position: absolute; inset: 0; pointer-events: none; background: linear-gradient(100deg, transparent 20%, color-mix(in srgb, var(--viz-done) 34%, transparent) 50%, transparent 80%); animation: viz-sweep 0.9s ease-out both; }
@keyframes viz-sweep { from { transform: translateX(-100%); } to { transform: translateX(100%); } }
.viz-row-in { animation: viz-row-in 0.35s ease-out both; }
@keyframes viz-row-in { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
`

/** Styles inside a `<viz-num>`. */
const NUM_CSS = ':host{display:inline-block}.n{display:inline-flex;align-items:flex-end;white-space:pre}'
  + '.c,.d{display:inline-block;height:1.2em;height:round(1.2em,1px);line-height:1.2em;line-height:round(1.2em,1px);overflow:hidden}'
  + '.s{display:block;transition:transform .6s var(--viz-ease)}.s>span{display:block;height:1.2em;height:round(1.2em,1px);text-align:center}'
  + '.still .s{transition:none}'

/** Styles inside a `<viz-bar>`. */
const BAR_CSS = ':host{display:block;height:6px}.t{height:100%;border-radius:999px;overflow:hidden;background:color-mix(in srgb,var(--foreground) 12%,transparent)}'
  + '.f{height:100%;width:0;border-radius:inherit;background:var(--primary);transition:width .6s var(--viz-ease),background-color .3s}'
  + ':host([done]) .f{background:var(--viz-done)}.still .f{transition:none}'

/**
 * The kit's part of the frame helper. It stands inside the helper's closure,
 * after `fmt` and `own`. The elements draw in shadow trees, so the streaming
 * preview, which reconciles the markup by child index, leaves them alone.
 */
export const KIT_SCRIPT = String.raw`
  function still() {
    return document.documentElement.hasAttribute('data-viz-still') || matchMedia('(prefers-reduced-motion: reduce)').matches;
  }
  var FORMATS = ['digits', 'sig', 'currency', 'unit'], SWITCHES = ['percent', 'compact', 'sign'];
  function numText(el) {
    var raw = el.getAttribute('value'), n = raw === null || raw === '' ? NaN : Number(raw), o = {};
    if (raw !== null && raw !== '' && n !== n) return raw;
    FORMATS.forEach(function (k) { if (el.hasAttribute(k)) o[k] = k === 'unit' || k === 'currency' ? el.getAttribute(k) : Number(el.getAttribute(k)); });
    SWITCHES.forEach(function (k) { if (el.hasAttribute(k)) o[k] = true; });
    return fmt(n, o);
  }
  // Characters are counted from the end, so a digit keeps its column when the
  // number grows by one.
  function drawNum(el, box) {
    var text = numText(el);
    if (el.vizText === text) return;
    var first = el.vizText === undefined;
    el.vizText = text;
    el.setAttribute('role', 'img');
    el.setAttribute('aria-label', text);
    var chars = text.split(''), have = [].slice.call(box.children).reverse(), next = [];
    for (var at = 0; at < chars.length; at++) {
      var ch = chars[chars.length - 1 - at], digit = ch >= '0' && ch <= '9', cell = have[at];
      if (!cell || cell.className !== (digit ? 'd' : 'c')) {
        cell = document.createElement('span');
        cell.className = digit ? 'd' : 'c';
        if (digit) {
          var strip = document.createElement('span');
          strip.className = 's';
          for (var d = 0; d < 10; d++) strip.appendChild(document.createElement('span')).textContent = String(d);
          cell.appendChild(strip);
        }
      }
      if (digit) {
        cell.firstChild.style.transitionDelay = (first ? 0 : Math.min(at, 8) * 24) + 'ms';
        cell.firstChild.style.transform = 'translateY(' + (-10 * Number(ch)) + '%)';
      } else cell.textContent = ch;
      next.unshift(cell);
    }
    have.forEach(function (cell) { if (next.indexOf(cell) === -1) cell.remove(); });
    next.forEach(function (cell, i) { if (box.children[i] !== cell) box.insertBefore(cell, box.children[i] || null); });
  }
  function drawBar(el, box) {
    var max = Number(el.getAttribute('max') || 1), value = Number(el.getAttribute('value') || 0);
    var part = max > 0 && isFinite(value) ? Math.max(0, Math.min(1, value / max)) : 0;
    el.setAttribute('role', 'progressbar');
    el.setAttribute('aria-valuemin', '0');
    el.setAttribute('aria-valuemax', String(max));
    el.setAttribute('aria-valuenow', String(value));
    box.firstChild.style.width = Number((part * 100).toFixed(2)) + '%';
  }
  function element(tag, watched, css, inner, draw) {
    function Part() { return Reflect.construct(HTMLElement, [], Part); }
    Part.prototype = Object.create(HTMLElement.prototype);
    Part.prototype.constructor = Part;
    Object.setPrototypeOf(Part, HTMLElement);
    Part.observedAttributes = watched;
    function redraw(el) {
      var root = el.shadowRoot;
      if (!root) {
        root = el.attachShadow({ mode: 'open' });
        root.innerHTML = '<style>' + css + '</style>' + inner;
      }
      root.lastChild.classList.toggle('still', still());
      draw(el, root.lastChild);
    }
    Part.prototype.connectedCallback = function () { redraw(this); };
    Part.prototype.attributeChangedCallback = function () { if (this.isConnected) redraw(this); };
    customElements.define(tag, Part);
  }
  element('viz-num', ['value'].concat(FORMATS, SWITCHES), ${JSON.stringify(NUM_CSS)}, '<span class="n"></span>', drawNum);
  element('viz-bar', ['value', 'max'], ${JSON.stringify(BAR_CSS)}, '<div class="t"><div class="f"></div></div>', drawBar);
  function sweep(el) {
    if (!el || still()) return;
    el.classList.remove('viz-sweep');
    void el.offsetWidth;
    el.classList.add('viz-sweep');
    setTimeout(function () { el.classList.remove('viz-sweep'); }, 1000);
  }
  function numbers(el) {
    return [].slice.call(el.querySelectorAll('viz-num,viz-bar')).map(function (part) { return { el: part, value: part.getAttribute('value') }; });
  }
  // A row that was drawn anew goes on from the numbers it showed before.
  function carry(before, after) {
    after.forEach(function (part, i) {
      var was = before[i];
      if (!was || was.el === part.el || was.el.tagName !== part.el.tagName || was.value === null || was.value === part.value) return;
      part.el.setAttribute('value', was.value);
      void part.el.offsetWidth;
      part.el.setAttribute('value', part.value === null ? '' : part.value);
    });
  }
  function rows(list, items, options) {
    list = typeof list === 'string' ? document.querySelector(list) : list;
    var tag = options.tag || 'div', held = list.vizRows || (list.vizRows = new Map()), first = list.vizDrawn !== true;
    var before = new Map(), quiet = still(), keep = new Map();
    held.forEach(function (row, key) { before.set(key, row.el.getBoundingClientRect()); });
    items.forEach(function (item, index) {
      var key = String(options.key ? options.key(item, index) : index);
      if (keep.has(key)) return;
      var row = held.get(key) || { el: document.createElement(tag), done: undefined };
      if (!held.has(key) && !first && !quiet) row.el.classList.add('viz-row-in');
      var parts = held.has(key) ? numbers(row.el) : [];
      options.render(item, row.el, index);
      carry(parts, numbers(row.el));
      var done = options.done ? options.done(item, index) === true : false;
      if (done && row.done === false) sweep(row.el);
      row.done = done;
      keep.set(key, row);
    });
    held.forEach(function (row, key) { if (!keep.has(key)) row.el.remove(); });
    var at = 0;
    keep.forEach(function (row) {
      if (list.children[at] !== row.el) list.insertBefore(row.el, list.children[at] || null);
      at++;
    });
    list.vizRows = keep;
    list.vizDrawn = true;
    if (quiet) return;
    keep.forEach(function (row, key) {
      var was = before.get(key);
      if (!was || !row.el.animate) return;
      var now = row.el.getBoundingClientRect(), dx = was.left - now.left, dy = was.top - now.top;
      if (dx || dy) row.el.animate([{ transform: 'translate(' + dx + 'px,' + dy + 'px)' }, { transform: 'none' }], { duration: 420, easing: 'cubic-bezier(0.3, 1.25, 0.5, 1)' });
    });
  }
`
