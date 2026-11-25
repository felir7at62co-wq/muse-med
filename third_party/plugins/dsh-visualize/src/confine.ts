/**
 * The document of a card that shows live data. Its script is written by a
 * model that has read other people's text, and the card holds figures, so the
 * document reaches no host at all: not by a load, not by a request, and not by
 * the ways a Content-Security-Policy does not cover.
 *
 * - The policy allows inline script and style, and `blob:` and `data:` alone.
 * - A frame may navigate itself, and the address can carry the figures. The
 *   model's document therefore stands in a second frame inside one of this
 *   plugin's own: the outer document allows no framed address, so the inner
 *   one can go nowhere. The outer document only passes messages on.
 * - A resource hint connects to its host without asking the policy, and so
 *   does a peer connection. The guard, which runs first in the inner document,
 *   takes both away: no script can make or parse a `<link>` there, in any
 *   namespace or under any prefix, nor a frame or a document of its own whose
 *   fresh globals would have them again. Markup a script parses goes through a
 *   Trusted Types policy no script can replace, and never into a `srcdoc`.
 * - What stays open: a frame may navigate itself, and a full Chromium looks
 *   the host up and connects once before the policy refuses the navigation,
 *   so a host name can carry figures out. No page can stop it: `location`
 *   cannot be replaced, `navigate-to` is not implemented, and the Navigation
 *   API fires no event in a document of an opaque origin. The e2e names the
 *   ways that do it, as the only ones it allows.
 *
 * A browser without Trusted Types gets no live data in its cards (see
 * {@link canConfine}). DOM-free, so the node-side specs exercise it directly;
 * `apps/web/tests/visualize-live-isolation.e2e.ts` runs it in browsers.
 *
 * @module @nagi-ovo/dsh-visualize/confine
 */

const LOCAL = 'blob: data:'

/** The policy of the outer document, which the inner one inherits and adds to. */
export const LIVE_FRAME_CSP = [
  "default-src 'none'",
  `script-src 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' ${LOCAL}`,
  `style-src 'unsafe-inline' ${LOCAL}`,
  `img-src ${LOCAL}`,
  `font-src ${LOCAL}`,
  `media-src ${LOCAL}`,
  'worker-src blob:',
  "connect-src 'none'",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ')

/** What the inner document adds: every string a script parses as markup passes the guard's policy. */
export const GUARD_CSP = "require-trusted-types-for 'script'; trusted-types default"

/**
 * Elements a live card's document never holds: resource hints and loads by
 * `<link>`, documents with their own globals, and `<meta>` and `<base>`.
 */
export const DENIED_ELEMENTS = ['link', 'meta', 'base', 'iframe', 'frame', 'frameset', 'object', 'embed', 'fencedframe', 'portal'] as const

/** A character that ends a tag's name in markup, and `<`, which no prefix holds. */
const NAME_END = '\\t\\n\\f\\r />'

/**
 * Markup with the denied elements taken out of it. A tag is an element by the
 * letters right after its `<`, or, in an XML document, by the name after the
 * last colon of what stands there: `<h:link xmlns:h="…xhtml">` is a `link`. A
 * blank after the `<` makes text of the tag, and leaves a script that compares
 * with a variable of that name as it was.
 * @param markup - any markup, as the parser will read it.
 * @returns the same markup with no start tag of a denied element.
 */
export function withoutDenied(markup: string): string {
  const names = DENIED_ELEMENTS.join('|')
  return markup.replace(new RegExp(`<(?=(?:${names})(?![a-z0-9-])|[^${NAME_END}<]*:(?:${names})(?![^${NAME_END}<]))`, 'giu'), '< ')
}

/**
 * Whether a browser can hold a live card's document to its rules.
 * @param scope - the page's global object.
 * @returns false where Trusted Types are missing.
 */
export function canConfine(scope: object = globalThis): boolean {
  return 'trustedTypes' in scope
}

/**
 * The guard, first script of the inner document. It keeps its own references:
 * the fragment's script runs later and may replace any global or prototype.
 * @returns the inline script body.
 */
export function guardScript(): string {
  return `
try { (function () {
  'use strict';
  var call = Function.prototype.bind.bind(Function.prototype.call), slice = call(String.prototype.slice);
  var define = Object.defineProperty, apply = Reflect.apply, letters = Object.create(null), denied = Object.create(null);
  for (var i = 0; i < 26; i++) letters[String.fromCharCode(65 + i)] = letters[String.fromCharCode(97 + i)] = String.fromCharCode(97 + i);
  for (var d = 0; d < 10; d++) letters[d] = '' + d;
  letters['-'] = '-';
  ${JSON.stringify(DENIED_ELEMENTS)}.forEach(function (name) { denied[name] = true; });
  function nameAt(text, at) {
    var name = '', letter;
    while (at < text.length && name.length < 12 && (letter = letters[text[at]]) !== undefined) { name += letter; at++; }
    return name;
  }
  // The name after the last colon of a tag, where the tag has a prefix: in an XML document it is the element's own.
  function prefixed(text, at) {
    var name = '', colon = false, c;
    for (; at < text.length; at++) {
      c = text[at];
      if (c === ' ' || c === '\\t' || c === '\\n' || c === '\\f' || c === '\\r' || c === '/' || c === '>' || c === '<') break;
      if (c === ':') { name = ''; colon = true; } else name += letters[c] === undefined ? c : letters[c];
    }
    return colon ? name : '';
  }
  function plain(value) {
    var text = '' + value, out = '', from = 0;
    for (var at = 0; at < text.length; at++) {
      if (text[at] !== '<' || (denied[nameAt(text, at + 1)] !== true && denied[prefixed(text, at + 1)] !== true)) continue;
      out += slice(text, from, at + 1) + ' '; from = at + 1;
    }
    return out + slice(text, from);
  }
  function local(name) {
    var colon = -1;
    for (var at = 0; at < name.length; at++) if (name[at] === ':') colon = at;
    return nameAt(name, colon + 1);
  }
  function refuse() { throw new TypeError('a card with live data cannot do this'); }
  function fix(target, name, value) {
    define(target, name, { value: value, writable: false, configurable: false, enumerable: false });
  }
  // A frame's own document would run without this guard, whatever the markup around it says.
  function html(value, type, sink) { return sink === 'HTMLIFrameElement srcdoc' ? refuse() : plain(value); }
  if (window.trustedTypes) trustedTypes.createPolicy('default', { createHTML: html, createScript: String, createScriptURL: String });
  var create = Document.prototype.createElement, createNS = Document.prototype.createElementNS, register = CustomElementRegistry.prototype.define;
  fix(Document.prototype, 'createElement', function createElement(name) {
    name = '' + name;
    return denied[local(name)] === true ? refuse() : apply(create, this, [name]);
  });
  fix(Document.prototype, 'createElementNS', function createElementNS(space, name) {
    name = '' + name;
    return denied[local(name)] === true ? refuse() : apply(createNS, this, [space, name]);
  });
  // A document made here holds its root element without asking createElement, in any namespace.
  fix(DOMImplementation.prototype, 'createDocument', refuse);
  // A customized built-in would be one of the denied elements under another name.
  fix(CustomElementRegistry.prototype, 'define', function (name, element) { return apply(register, this, [name, element]); });
  // Markup that arrives in pieces, or past the policy.
  ['write', 'writeln', 'open', 'execCommand'].forEach(function (name) { fix(Document.prototype, name, refuse); });
  [Element.prototype, ShadowRoot.prototype, Document.prototype, Document, DocumentFragment.prototype].forEach(function (target) {
    Object.getOwnPropertyNames(target).forEach(function (name) {
      if (/html/i.test(name) && !/^(innerHTML|outerHTML|insertAdjacentHTML|getHTML)$/.test(name)) fix(target, name, refuse);
    });
  });
  ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCIceGatherer', 'RTCIceTransport', 'XSLTProcessor', 'DOMParser',
    'XMLHttpRequest', 'PaymentRequest', 'PresentationRequest', 'MediaMetadata', 'SharedWorker', 'open'].forEach(function (name) { fix(window, name, undefined); });
})(); } catch (error) {
  // Without the whole guard, nothing of the card is read.
  window.stop();
  throw error;
}
`
}

/** The outer document's script: pass what the two sides say to each other. */
const RELAY = `
(function () {
  addEventListener('message', function (event) {
    var inner = frames[0];
    if (inner === undefined) return;
    if (event.source === inner) parent.postMessage(event.data, '*');
    else if (event.source === parent) inner.postMessage(event.data, '*');
  });
})();
`

/**
 * Put a model's document inside the outer one.
 * @param inner - the complete inner document, guarded.
 * @param colorScheme - the scheme both documents draw in, so the card stays transparent.
 * @returns the outer document, for the card's iframe.
 */
export function confineDoc(inner: string, colorScheme: 'light' | 'dark'): string {
  const escaped = inner.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="referrer" content="no-referrer">
<meta http-equiv="x-dns-prefetch-control" content="off">
<meta http-equiv="Content-Security-Policy" content="${LIVE_FRAME_CSP}">
<style>
:root { color-scheme: ${colorScheme}; background: transparent; }
html, body { margin: 0; height: 100%; overflow: hidden; }
iframe { display: block; width: 100%; height: 100%; border: 0; background: transparent; color-scheme: ${colorScheme}; }
</style>
<script>${RELAY}</script>
</head>
<body><iframe sandbox="allow-scripts" referrerpolicy="no-referrer" srcdoc="${escaped}"></iframe></body>
</html>
`
}
