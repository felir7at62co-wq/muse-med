// Cards in a Bot's chat (the edit card, the asset card) put what the person points at into the message box with this: a short label
// stays in the composer, and the full text, which says exactly what was cited, goes to the Bot as a quote when the message is sent.

/**
 * Put a card's citation into the composer of a conversation.
 * @param {{ quote: (sessionId: string, text: string, options?: { summary?: object }) => unknown }} actions - DS Bot's actions.
 * @param {string} sessionId - The conversation the card is in.
 * @param {{ label: string, title: string, detail?: string, body?: string, text: string }} citation - `label`, `title`, `detail` and `body` are
 *   what the composer shows; `text` is what the Bot reads.
 * @returns {unknown} What the quote action returns.
 */
export function quoteToComposer(actions, sessionId, citation) {
  const { label, title, detail, body = '', text } = citation
  return actions.quote(sessionId, text, { summary: { label, title, ...(detail === undefined ? {} : { detail }), body } })
}

/**
 * Insert a card's complete citation into the existing session composer.
 * @param {{ insertQuote?: (text: string, summary: object) => boolean } | undefined} input - Session composer actions.
 * @param {{ label: string, title: string, detail?: string, body?: string, text: string }} citation - Card citation.
 * @returns {boolean} Whether the composer accepted the citation.
 */
export function quoteToInput(input, citation) {
  if (typeof input?.insertQuote !== 'function') return false
  const { label, title, detail, body = '', text } = citation
  return input.insertQuote(text, { label, title, ...(detail === undefined ? {} : { detail }), body }) === true
}
