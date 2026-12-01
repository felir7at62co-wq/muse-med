/**
 * How a card with live data shows its figures without a script of its own.
 * The model writes the layout; where a figure goes, an attribute says. The
 * frame helper (the plugin's own script) reads the attributes, follows the
 * sources the call declared, and puts what it reads into the text and
 * attributes below, and nowhere else.
 *
 * - `data-viz-text="SOURCE.path"` sets the element's text; `data-viz-as`
 *   (`time`, `datetime`, `date`) writes a time stamp, and a figure the source
 *   did not give leaves the text empty and sets `data-viz-nodata`.
 * - `data-viz-value`, `data-viz-max` set the attribute of that name, for
 *   `<viz-num>` and `<viz-bar>`; `data-viz-done` turns `done` on or off.
 * - `data-viz-show` shows the element where the figure is true, `data-viz-state`
 *   sets `data-state` to a lowercase token, `data-viz-var="name:SOURCE.path"`
 *   sets the number `--viz-name` for the card's own CSS.
 * - `data-viz-each="SOURCE.path"` repeats its first child element for each item
 *   of an array. Inside, a path starting with `.` reads the item (`.title`,
 *   `.counts.done`, `.` for the item itself) and `#` is the row's number.
 *   `data-viz-key=".id"` keeps a row's element when the order changes,
 *   `data-viz-row-done=".finished"` plays the finishing sweep once.
 * - `data-viz-at="SOURCE"` writes when the source was read; `data-viz-failure="SOURCE"`
 *   writes why it could not be, and hides itself otherwise.
 * - `data-viz-param="SOURCE.name"` on an input, select, textarea or button
 *   reads that source again with the parameter `name` set to the control's
 *   value: when an input or select changes (typing waits a moment), or when
 *   a button is pressed (its `value`; an empty one drops the parameter).
 *   Parameters the call declared stay as declared. A change of an input or
 *   select drops what buttons set, so a filter starts from the first page.
 * - `data-viz-ref` sets `ref` on a `<viz-img>` or `<viz-video>` to an output
 *   reference, and `source` to the source it came from (for a path inside a
 *   row, the source of the row's list); the part gets the link itself.
 *
 * A card with live data has no link out: once the document is parsed every
 * link that leaves the card loses its address, an animation of an address is
 * removed, and a click on one that is left is cancelled; only a link to a
 * place in the card (`#…`) stays. The text of a `<style>` is
 * never set, so a figure never becomes CSS.
 *
 * A path is a source name, `#2` for the second declaration of a source, then
 * `.name` and `[0]` steps. Only the own properties of what the source gave can
 * be read. Pure, so the node-side checks and the frame share one grammar.
 *
 * @module @nagi-ovo/dsh-visualize/bind
 */

/** Attribute names (after `data-viz-`) that take a path. */
export const PATH_ATTRIBUTES = ['text', 'value', 'max', 'done', 'show', 'state', 'ref', 'each', 'key', 'row-done'] as const

/** Attribute names (after `data-viz-`) that name a source. */
export const SOURCE_ATTRIBUTES = ['at', 'failure'] as const

/** Every attribute the frame reads, with `var` which takes `name:path` and `param` which takes `source.name`. */
export const BINDING_ATTRIBUTES = [...PATH_ATTRIBUTES, ...SOURCE_ATTRIBUTES, 'var', 'as', 'param'] as const

/** A source, which of its declarations, and one parameter name. */
const PARAM = String.raw`^([a-z][a-z0-9_]*)(?:#([1-9][0-9]?))?\.([a-z][a-z0-9_]{0,39})$`

/** One step of a path: `.name` or `[3]`. */
const STEP = String.raw`\.([A-Za-z_][A-Za-z0-9_]*)|\[([0-9]{1,4})\]`

/** A source name, and which of its declarations. */
const SOURCE = String.raw`^([a-z][a-z0-9_]*)(?:#([1-9][0-9]?))?`

/** A parsed path. */
export type BindingPath =
  | { readonly kind: 'source'; readonly source: string; readonly nth: number; readonly keys: readonly (string | number)[] }
  | { readonly kind: 'relative'; readonly keys: readonly (string | number)[] }
  | { readonly kind: 'row' }

/**
 * Read the steps of a path's tail.
 * @param tail - text of `.name` and `[3]` steps, or empty.
 * @returns the steps, or undefined where the text is anything else.
 */
function steps(tail: string): (string | number)[] | undefined {
  const keys: (string | number)[] = []
  let at = 0
  for (const match of tail.matchAll(new RegExp(STEP, 'gu'))) {
    if (match.index !== at) return undefined
    at += match[0].length
    keys.push(match[1] ?? Number(match[2]))
  }
  return at === tail.length ? keys : undefined
}

/**
 * Parse a path.
 * @param text - the attribute's value.
 * @returns the path, or undefined where the text is not one.
 */
export function parseBindingPath(text: string): BindingPath | undefined {
  if (text === '#') return { kind: 'row' }
  if (text.startsWith('.') || text.startsWith('[')) {
    const keys = steps(text === '.' ? '' : text)
    return keys === undefined ? undefined : { kind: 'relative', keys }
  }
  const head = new RegExp(SOURCE, 'u').exec(text)
  if (head === null) return undefined
  const keys = steps(text.slice(head[0].length))
  return keys === undefined ? undefined : { kind: 'source', source: head[1]!, nth: head[2] === undefined ? 1 : Number(head[2]), keys }
}

/** A name for a custom property of the card, after `--viz-`. */
const VAR_NAME = /^[a-z][a-z0-9-]{0,30}$/u

/** One reading of an attribute that names where a figure comes from. */
export interface Binding {
  /** The attribute's name after `data-viz-`. */
  readonly attribute: (typeof BINDING_ATTRIBUTES)[number]
  /** The attribute's value. */
  readonly value: string
  /** The source and which declaration it reads, where the value names one. */
  readonly source?: { readonly name: string; readonly nth: number }
  /** Why the value is not a path, where it is not. */
  readonly problem?: string
}

/** An attribute of a fragment, quoted or not. */
const ATTRIBUTE = new RegExp(String.raw`(?<![A-Za-z0-9_-])data-viz-(${BINDING_ATTRIBUTES.join('|')})\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+))`, 'gu')

/**
 * Every binding attribute in a fragment, checked against the grammar.
 * @param fragment - the card's markup.
 * @returns the bindings, in order, each with its source or its problem.
 */
export function bindingsOf(fragment: string): Binding[] {
  return [...fragment.matchAll(ATTRIBUTE)].map((match): Binding => {
    const attribute = match[1] as Binding['attribute']
    const value = (match[2] ?? match[3] ?? match[4] ?? '').trim()
    const named = (text: string): Binding['source'] | undefined => {
      const head = new RegExp(`${SOURCE}$`, 'u').exec(text)
      return head === null ? undefined : { name: head[1]!, nth: head[2] === undefined ? 1 : Number(head[2]) }
    }
    if ((SOURCE_ATTRIBUTES as readonly string[]).includes(attribute)) {
      const source = named(value)
      return source === undefined ? { attribute, value, problem: 'a source name, such as board or board#2' } : { attribute, value, source }
    }
    if (attribute === 'param') {
      const found = new RegExp(PARAM, 'u').exec(value)
      return found === null
        ? { attribute, value, problem: 'a source and one of its parameters, such as board.state or board#2.cursor' }
        : { attribute, value, source: { name: found[1]!, nth: found[2] === undefined ? 1 : Number(found[2]) } }
    }
    if (attribute === 'as') {
      return ['time', 'datetime', 'date'].includes(value) ? { attribute, value } : { attribute, value, problem: 'time, datetime or date' }
    }
    const text = attribute === 'var' ? value.slice(value.indexOf(':') + 1) : value
    if (attribute === 'var' && (!value.includes(':') || !VAR_NAME.test(value.slice(0, value.indexOf(':'))))) {
      return { attribute, value, problem: 'name:path, the name lowercase letters, digits and dashes' }
    }
    const path = parseBindingPath(text)
    if (path === undefined) return { attribute, value, problem: 'a path such as board.counts.active, board.rows, or .title inside data-viz-each' }
    if ((attribute === 'key' || attribute === 'row-done') && path.kind !== 'relative') return { attribute, value, problem: 'a path starting with a dot, read in a row' }
    return path.kind === 'source' ? { attribute, value, source: { name: path.source, nth: path.nth } } : { attribute, value }
  })
}

/**
 * The frame's part of it, inside the helper's closure after the kit: the
 * sources are read through `data`, the lists drawn through `rows`.
 */
export const BIND_SCRIPT = String.raw`
  (function () {
  var BIND_STEP = new RegExp(${JSON.stringify(STEP)}, 'g'), BIND_SOURCE = new RegExp(${JSON.stringify(SOURCE)}), BIND_VAR = new RegExp(${JSON.stringify(VAR_NAME.source)});
  var BIND_ATTR = new RegExp('^data-viz-(' + ${JSON.stringify(BINDING_ATTRIBUTES.join('|'))} + ')$');
  var latest = [], bindSeen = false, bindQueued = false, bindRoot = document.documentElement;
  function steps(tail) {
    var keys = [], at = 0, m;
    BIND_STEP.lastIndex = 0;
    while ((m = BIND_STEP.exec(tail)) !== null) {
      if (m.index !== at) return null;
      at += m[0].length;
      keys.push(m[1] !== undefined ? m[1] : Number(m[2]));
    }
    return at === tail.length ? keys : null;
  }
  function parsePath(text) {
    if (text === '#') return { row: true };
    var keys;
    if (text.charAt(0) === '.' || text.charAt(0) === '[') {
      keys = steps(text === '.' ? '' : text);
      return keys === null ? null : { rel: true, keys: keys };
    }
    var head = BIND_SOURCE.exec(text);
    if (head === null) return null;
    keys = steps(text.slice(head[0].length));
    return keys === null ? null : { source: head[1], nth: head[2] ? Number(head[2]) : 1, keys: keys };
  }
  function useAt(name, nth) {
    for (var i = 0, seen = 0; i < USES.length; i++) if (USES[i].source === name && ++seen === nth) return i;
    return -1;
  }
  function step(value, keys) {
    for (var i = 0; i < keys.length; i++) {
      var key = keys[i];
      if (value === null || typeof value !== 'object') return undefined;
      if (Array.isArray(value) ? (typeof key === 'number' ? key >= value.length : key !== 'length') : (typeof key === 'number' || !own(value, key))) return undefined;
      value = value[key];
    }
    return value;
  }
  function figure(text, scope) {
    var path = parsePath(text);
    if (path === null) return undefined;
    if (path.row) return scope ? scope.index + 1 : undefined;
    if (path.rel) return scope ? step(scope.item, path.keys) : undefined;
    var i = useAt(path.source, path.nth);
    return i === -1 || !latest[i] || !latest[i].data ? undefined : step(latest[i].data, path.keys);
  }
  function reading(text) {
    var head = BIND_SOURCE.exec(text), i = head === null ? -1 : useAt(head[1], head[2] ? Number(head[2]) : 1);
    return i === -1 ? null : latest[i] || null;
  }
  function scalar(value) { return value === undefined || value === null || typeof value === 'object' ? undefined : value; }
  function truthy(value) { return value !== undefined && value !== null && value !== false && value !== 0 && value !== '' && value !== 'false'; }
  function two(n) { return (n < 10 ? '0' : '') + n; }
  function stamp(value, as) {
    var ms = typeof value === 'number' ? value : Date.parse(value), d = new Date(ms);
    if (ms !== ms) return '';
    var day = two(d.getMonth() + 1) + '-' + two(d.getDate()), time = two(d.getHours()) + ':' + two(d.getMinutes());
    return as === 'time' ? time : as === 'date' ? day : day + ' ' + time;
  }
  function mark(el, missing) {
    if (missing) el.setAttribute('data-viz-nodata', ''); else el.removeAttribute('data-viz-nodata');
  }
  function put(el, kind, raw, scope) {
    var value, shown;
    if (kind === 'at' || kind === 'failure') {
      var seen = reading(raw), failure = seen && seen.info && seen.info.failure;
      if (kind === 'failure') { el.textContent = failure ? String(failure).slice(0, 300) : ''; el.hidden = !failure; return; }
      var when = seen && seen.info ? new Date(seen.info.at) : null;
      el.textContent = when ? two(when.getHours()) + ':' + two(when.getMinutes()) + ':' + two(when.getSeconds()) : '';
      return;
    }
    if (kind === 'var') {
      var colon = raw.indexOf(':'), name = raw.slice(0, colon), n = figure(raw.slice(colon + 1), scope);
      if (!BIND_VAR.test(name)) return;
      if (typeof n === 'number' && isFinite(n)) el.style.setProperty('--viz-' + name, String(n)); else el.style.removeProperty('--viz-' + name);
      return;
    }
    value = scalar(figure(raw, scope));
    if (kind === 'text') {
      shown = value === undefined ? '' : String(value).slice(0, 2000);
      var as = el.getAttribute('data-viz-as');
      el.textContent = value !== undefined && as ? stamp(value, as) : shown;
      mark(el, value === undefined);
    } else if (kind === 'value' || kind === 'max') {
      if (value === undefined) el.removeAttribute(kind); else el.setAttribute(kind, String(value));
      mark(el, value === undefined);
    } else if (kind === 'done') {
      if (truthy(value)) el.setAttribute('done', ''); else el.removeAttribute('done');
    } else if (kind === 'show') {
      el.hidden = !truthy(value);
    } else if (kind === 'state') {
      if (value === undefined) el.removeAttribute('data-state'); else el.setAttribute('data-state', String(value).toLowerCase().replace(/[^a-z0-9_-]/g, '-').slice(0, 40));
    } else if (kind === 'ref') {
      var named = parsePath(raw), from = named && named.source ? named.source : scope && scope.source;
      if (from) el.setAttribute('source', from);
      if (typeof value === 'string' && value !== '' && value.length <= 200) el.setAttribute('ref', value); else el.removeAttribute('ref');
      mark(el, value === undefined);
    }
  }
  function drawList(list, scope) {
    var path = parsePath(list.getAttribute('data-viz-each'));
    if (path === null) return;
    if (!list.vizTemplate) {
      var first = list.firstElementChild;
      if (!first) return;
      list.vizTemplate = first.cloneNode(true);
      while (list.firstChild) list.removeChild(list.firstChild);
    }
    var found = figure(list.getAttribute('data-viz-each'), scope), items = Array.isArray(found) ? found.slice(0, 200) : [];
    mark(list, !Array.isArray(found));
    var key = list.getAttribute('data-viz-key'), done = list.getAttribute('data-viz-row-done'), template = list.vizTemplate;
    var from = path.source ? path.source : scope && scope.source;
    rows(list, items, {
      tag: template.localName,
      key: key ? function (item, index) { var k = figure(key, { item: item, index: index }); return k === undefined || k === null ? index : k; } : null,
      done: done ? function (item, index) { return truthy(figure(done, { item: item, index: index })); } : null,
      render: function (item, el, index) {
        if (!el.vizBuilt) {
          [].forEach.call(template.attributes, function (a) { if (a.name !== 'id') el.setAttribute(a.name, a.value); });
          [].slice.call(template.cloneNode(true).childNodes).forEach(function (node) { el.appendChild(node); });
          el.vizBuilt = true;
        }
        draw(el, { item: item, index: index, source: from });
      },
    });
  }
  function draw(el, scope) {
    // The text of a style is CSS, and a figure is never that.
    if (el.localName === 'style' || el.localName === 'script') return;
    [].slice.call(el.attributes).forEach(function (a) {
      var m = BIND_ATTR.exec(a.name);
      if (m && m[1] !== 'each' && m[1] !== 'key' && m[1] !== 'row-done' && m[1] !== 'as' && m[1] !== 'param') put(el, m[1], a.value, scope);
    });
    if (el.hasAttribute('data-viz-each')) { drawList(el, scope); return; }
    for (var c = el.firstElementChild; c; c = c.nextElementSibling) draw(c, scope);
  }
  function redraw() { bindQueued = false; draw(bindRoot, null); }
  function queue() { if (bindSeen && !bindQueued) { bindQueued = true; Promise.resolve().then(redraw); } }
  // A link out is a navigation, and a navigation takes the whole card away; a press on one makes a browser
  // connect to its host before any handler runs. Only a link to a place in the card may stay.
  function unlink() {
    [].slice.call(document.querySelectorAll('a, area')).forEach(function (a) {
      ['href', 'xlink:href'].forEach(function (name) {
        var value = a.getAttribute(name);
        if (value !== null && value.charAt(0) !== '#') a.removeAttribute(name);
      });
    });
    // An animation can point a link, and anything else, somewhere else.
    [].slice.call(document.querySelectorAll('set, animate, animateTransform, animateMotion')).forEach(function (a) {
      if (/href/i.test(a.getAttribute('attributeName') || '')) a.remove();
    });
  }
  if (USES.length > 0) {
    var here = document.URL.split('#')[0];
    var inCard = function (a) {
      var url = String(typeof a.href === 'string' ? a.href : a.href && a.href.animVal || '');
      var hash = url.indexOf('#');
      return hash === 0 || (hash > 0 && url.slice(0, hash) === here);
    };
    var follow = function (event) {
      var path = event.composedPath(), link = null;
      for (var i = 0; i < path.length && link === null; i++) if (path[i].localName === 'a' || path[i].localName === 'area') link = path[i];
      if (link && !inCard(link)) { event.preventDefault(); event.stopImmediatePropagation(); }
    };
    ['click', 'auxclick'].forEach(function (type) { document.addEventListener(type, follow, true); });
    // A link dragged out of the card, or one dropped in, navigates as well.
    ['dragstart', 'dragover', 'drop'].forEach(function (type) { document.addEventListener(type, function (event) { event.preventDefault(); }, true); });
  }
  // The sources are followed from the helper's own script, before any markup of the card exists.
  // Each declaration is followed with its own parameters plus what the card's controls set.
  var unfollow = [], pressedParams = [], paramTimers = [], BIND_PARAM = new RegExp(${JSON.stringify(PARAM)});
  function followUse(i, extra) {
    if (unfollow[i]) unfollow[i]();
    var use = USES[i], params = {}, k;
    for (k in extra) if (own(extra, k)) params[k] = extra[k];
    for (k in use.params) if (own(use.params, k)) params[k] = use.params[k];
    unfollow[i] = data(use.source, params, function (value, info) { latest[i] = { data: value, info: info }; queue(); });
  }
  function paramOf(el) {
    var m = BIND_PARAM.exec(el.getAttribute('data-viz-param') || '');
    return m === null ? null : { i: useAt(m[1], m[2] ? Number(m[2]) : 1), name: m[3] };
  }
  function controlValue(el) {
    var type = String(el.type || '').toLowerCase();
    if (type === 'checkbox') return el.checked;
    if ((type === 'number' || type === 'range') && el.value !== '' && isFinite(Number(el.value))) return Number(el.value);
    return typeof el.value === 'string' && el.value !== '' && el.value.length <= 200 ? el.value : undefined;
  }
  function refollow(i) {
    var extra = {}, pressed = pressedParams[i] || {}, k;
    [].slice.call(document.querySelectorAll('[data-viz-param]')).forEach(function (el) {
      var p = paramOf(el);
      if (p === null || p.i !== i || el.localName === 'button') return;
      var v = controlValue(el);
      if (v !== undefined) extra[p.name] = v;
    });
    for (k in pressed) if (own(pressed, k)) extra[k] = pressed[k];
    followUse(i, extra);
  }
  function onParam(event) {
    var el = event.target && event.target.closest ? event.target.closest('[data-viz-param]') : null, p = el ? paramOf(el) : null;
    if (p === null || p.i === -1) return;
    if (event.type === 'click') {
      if (el.localName !== 'button') return;
      event.preventDefault();
      var pressed = pressedParams[p.i] || (pressedParams[p.i] = {});
      if (el.value === '') delete pressed[p.name]; else pressed[p.name] = String(el.value).slice(0, 200);
      refollow(p.i);
      return;
    }
    if (el.localName === 'button') return;
    // Another filter starts from the first page.
    pressedParams[p.i] = {};
    clearTimeout(paramTimers[p.i]);
    paramTimers[p.i] = setTimeout(function () { refollow(p.i); }, event.type === 'change' ? 0 : 400);
  }
  if (USES.length > 0) ['click', 'input', 'change'].forEach(function (type) { document.addEventListener(type, onParam, true); });
  USES.forEach(function (use, i) { followUse(i, {}); });
  document.addEventListener('DOMContentLoaded', function () { if (USES.length > 0) unlink(); bindSeen = true; redraw(); });
  })();
`
