/**
 * The document of a card that shows live data. Its markup is written by a
 * model that has read other people's text, and the card holds figures, so no
 * script of the model's runs in it: the policy lets a script run only with the
 * nonce this document was given, which only the plugin's own scripts carry,
 * and none of them stands after the model's markup. The figures reach the
 * page through the plugin's own code alone (bind.ts).
 *
 * - The policy allows `blob:` and `data:` images, fonts and media, inline
 *   style, and nothing else: no script, request, frame, form or host. A
 *   card whose sources name outputs also loads images and media from the
 *   origins those sources were recorded with: the links to them are signed
 *   for one file each and put in by the plugin's own script, and the card
 *   can reach no other host to carry anything there.
 * - A resource hint connects to its host without asking the policy, so a
 *   `<link>`, `<meta>` or `<base>` never reaches the document, nor does any
 *   element that loads a document or a script of its own. The server's filter
 *   and the document's policy are two checks of the same rule: the first
 *   leaves the markup as plain text, the second does not run what is left.
 * - A press on a link makes a full Chromium connect to its host before any
 *   handler runs, and a click takes the whole card there. The plugin's own
 *   script therefore takes every link that leaves the card out of the document
 *   once it is parsed, and cancels a click on one that is left. Lint refuses a
 *   link out in a card with live data as well.
 *
 * DOM-free, so the node-side specs exercise it directly;
 * `apps/web/tests/visualize-live-isolation.e2e.ts` runs it in browsers.
 *
 * @module @nagi-ovo/dsh-visualize/confine
 */

const LOCAL = 'blob: data:'

/**
 * The Content-Security-Policy of a card with live data.
 * @param nonce - the nonce of this document's own scripts.
 * @param mediaHosts - origins of its sources' outputs, already checked (data-protocol's `mediaHostsFrom`).
 * @returns the policy text.
 */
export function liveCsp(nonce: string, mediaHosts: readonly string[] = []): string {
  const media = [LOCAL, ...mediaHosts].join(' ')
  return [
    "default-src 'none'",
    `script-src 'nonce-${nonce}'`,
    `style-src 'unsafe-inline' ${LOCAL}`,
    `img-src ${media}`,
    `font-src ${LOCAL}`,
    `media-src ${media}`,
    "worker-src 'none'",
    "connect-src 'none'",
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ')
}

/**
 * A nonce for one document: unguessable, and never written into markup a
 * model could read before the document is built.
 * @returns 24 base64 characters.
 */
export function newNonce(): string {
  const bytes = new Uint8Array(18)
  globalThis.crypto.getRandomValues(bytes)
  return btoa(String.fromCharCode(...bytes))
}

/**
 * Elements a live card's document never holds: scripts, resource hints and
 * loads by `<link>`, documents with their own globals, `<meta>` and `<base>`,
 * and `<template>`, whose declarative shadow tree would hold links and the
 * like where the document's own pass cannot see them.
 */
export const DENIED_ELEMENTS = ['script', 'link', 'meta', 'base', 'iframe', 'frame', 'frameset', 'object', 'embed', 'fencedframe', 'portal', 'template'] as const

/** A character that ends a tag's name in markup, and `<`, which no prefix holds. */
const NAME_END = '\\t\\n\\f\\r />'

/**
 * Markup with the denied elements taken out of it. A tag is an element by the
 * letters right after its `<`, or, in an XML document, by the name after the
 * last colon of what stands there: `<h:link xmlns:h="…xhtml">` is a `link`. A
 * blank after the `<` makes text of the tag.
 * @param markup - any markup, as the parser will read it.
 * @returns the same markup with no start tag of a denied element.
 */
export function withoutDenied(markup: string): string {
  const names = DENIED_ELEMENTS.join('|')
  return markup.replace(new RegExp(`<(?=(?:${names})(?![a-z0-9-])|[^${NAME_END}<]*:(?:${names})(?![^${NAME_END}<]))`, 'giu'), '< ')
}
