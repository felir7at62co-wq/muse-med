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
 * - `<viz-img ref="…">` shows an output of a live source by its reference:
 *   a small image (`size="full"` for the file), kept at the output's aspect
 *   ratio once known; where there is no link it says why.
 * - `<viz-video ref="…">` shows a video output's frame with a play button and
 *   plays the file only when pressed, with sound, one video of the card at a
 *   time. A link that lapses while it plays is asked for again once.
 * - `source="…"` on either names the declared source the reference came
 *   from; bind.ts sets it with `ref` (`data-viz-ref`). Outside a card that
 *   follows a source with outputs, both stay empty.
 *
 * @module @nagi-ovo/dsh-visualize/kit
 */

/** Styles of the kit, appended to the frame stylesheet. */
export const KIT_CSS = `
:root { --viz-ease: cubic-bezier(0.3, 1.25, 0.5, 1); --viz-done: light-dark(rgb(0 168 96), rgb(38 196 122)); }
[hidden] { display: none !important; }
viz-num { display: inline-block; font-variant-numeric: tabular-nums; }
viz-bar { display: block; height: 6px; }
viz-img, viz-video { display: block; position: relative; overflow: hidden; border-radius: 8px; background: color-mix(in srgb, var(--foreground) 6%, transparent); aspect-ratio: var(--viz-media-ratio, 16 / 9); }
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

/** Styles inside a `<viz-img>` and a `<viz-video>`. */
const MEDIA_CSS = ':host{display:block}.m{position:absolute;inset:0;display:flex;align-items:center;justify-content:center}'
  + 'img,video{display:block;width:100%;height:100%;object-fit:var(--viz-media-fit,cover)}video{object-fit:contain;background:#000}'
  + '.x{padding:6px 10px;font-size:12px;line-height:1.4;text-align:center;color:color-mix(in srgb,var(--foreground) 60%,transparent)}'
  + '.p{position:absolute;width:44px;height:44px;border:0;border-radius:999px;cursor:pointer;display:grid;place-items:center;'
  + 'background:rgb(0 0 0/.55);color:#fff;transition:transform .2s var(--viz-ease)}.p:hover{transform:scale(1.06)}.p:focus-visible{outline:2px solid var(--primary);outline-offset:2px}'
  + '.still .p{transition:none}'

/** What a media part says where its file would not load, and the play button's name. */
const MEDIA_BROKEN = '图片打不开'
const VIDEO_BROKEN = '视频打不开，点一下重试'
const PLAY_LABEL = '播放'

/** The play button's glyph. */
const PLAY_SVG = '<svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true"><path d="M6 4.2v11.6L16 10z" fill="currentColor"/></svg>'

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
  // An output's shape, once its link says it, so the card does not jump when the image arrives.
  function shape(el, item) {
    if (item.w && item.h) el.style.setProperty('--viz-media-ratio', item.w + ' / ' + item.h);
  }
  function said(box, text) {
    var x = box.querySelector('.x');
    x.textContent = text || '';
    x.hidden = !text;
  }
  function drawImg(el, box) {
    var ref = el.getAttribute('ref') || '', size = el.getAttribute('size') === 'full' ? 'full' : 'thumb', key = ref + '\n' + size;
    if (el.vizKey === key) return;
    el.vizKey = key;
    var img = box.querySelector('img');
    img.hidden = true;
    img.removeAttribute('src');
    img.alt = el.getAttribute('alt') || '';
    said(box, '');
    if (ref === '') return;
    var retried = false;
    var show = function (item) {
      if (el.vizKey !== key) return;
      if (!item.url) { said(box, item.failure); return; }
      shape(el, item);
      img.onerror = function () {
        if (el.vizKey !== key) return;
        if (retried) { img.hidden = true; said(box, ${JSON.stringify(MEDIA_BROKEN)}); return; }
        retried = true;
        media(el.getAttribute('source'), ref, size, show, true);
      };
      img.src = item.url;
      img.hidden = false;
    };
    media(el.getAttribute('source'), ref, size, show, false);
  }
  var playing = null;
  function drawVideo(el, box) {
    var ref = el.getAttribute('ref') || '';
    if (el.vizKey === ref) return;
    el.vizKey = ref;
    var poster = box.querySelector('img'), video = box.querySelector('video'), play = box.querySelector('.p');
    video.pause();
    video.removeAttribute('src');
    video.hidden = true;
    poster.hidden = true;
    poster.removeAttribute('src');
    play.hidden = ref === '';
    said(box, '');
    if (ref === '') return;
    var source = el.getAttribute('source'), retried = false;
    media(source, ref, 'thumb', function (item) {
      if (el.vizKey !== ref || !item.url) return;
      shape(el, item);
      poster.onerror = function () { poster.hidden = true; };
      poster.src = item.url;
      poster.hidden = false;
    }, false);
    var start = function (at) {
      play.hidden = true;
      said(box, '');
      media(source, ref, 'full', function (item) {
        if (el.vizKey !== ref) return;
        if (!item.url) { play.hidden = false; said(box, item.failure); return; }
        shape(el, item);
        video.src = item.url;
        video.hidden = false;
        poster.hidden = true;
        if (at > 0) video.currentTime = at;
        var started = video.play();
        if (started && started.catch) started.catch(function () { play.hidden = false; });
      }, true);
    };
    play.onclick = function () { retried = false; start(0); };
    video.onplay = function () {
      if (playing && playing !== video) playing.pause();
      playing = video;
    };
    video.onerror = function () {
      if (el.vizKey !== ref || !video.getAttribute('src')) return;
      if (!retried) { retried = true; start(video.currentTime || 0); return; }
      video.hidden = true;
      video.removeAttribute('src');
      poster.hidden = !poster.getAttribute('src');
      play.hidden = false;
      said(box, ${JSON.stringify(VIDEO_BROKEN)});
    };
  }
  element('viz-img', ['ref', 'size', 'source', 'alt'], ${JSON.stringify(MEDIA_CSS)}, '<div class="m"><img hidden><span class="x" hidden></span></div>', drawImg);
  element('viz-video', ['ref', 'source'], ${JSON.stringify(MEDIA_CSS)},
    '<div class="m"><img hidden><video hidden controls playsinline preload="none"></video><button class="p" type="button" aria-label="${PLAY_LABEL}" hidden>${PLAY_SVG}</button><span class="x" hidden></span></div>', drawVideo);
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
