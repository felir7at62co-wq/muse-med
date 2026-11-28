// Muse: a question that appears in place (Delete on a Bot, Remove protection) takes no
// click this soon after it appears, nor the second click of a double-click: a double
// click on the first label would otherwise answer its own question.
export const CONFIRM_DELAY_MS = 350
/**
 * Whether a click answers a question that appeared at `askedAt`.
 * @param {number} askedAt - when the question appeared (ms)
 * @param {number} now - when the click came (ms)
 * @param {number} clicks - the click's count in a row (`event.detail`)
 * @returns {boolean}
 */
export const answersQuestion = (askedAt, now, clicks = 1) => clicks < 2 && now - askedAt >= CONFIRM_DELAY_MS
