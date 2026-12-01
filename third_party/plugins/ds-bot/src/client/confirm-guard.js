// Muse: a question that appears in place (Delete on a Bot, Remove protection) answers only a
// press of its own. It takes no press this soon after it appears, nor the second click of a
// double click, nor the auto-repeat of a key held down: a held Enter keeps pressing the
// button it asked from, and would otherwise answer its own question.
export const CONFIRM_DELAY_MS = 350
/**
 * Whether a press answers a question that appeared at `askedAt`.
 * @param {number} askedAt - when the question appeared (ms)
 * @param {number} now - when the press came (ms)
 * @param {number} clicks - the click's count in a row (`event.detail`); 0 for a key press
 * @param {boolean} held - whether the key that pressed has been down since an earlier press;
 *   only a key press (`clicks` 0) reads it
 * @returns {boolean}
 */
export const answersQuestion = (askedAt, now, clicks = 1, held = false) => !(clicks === 0 && held) && clicks < 2 && now - askedAt >= CONFIRM_DELAY_MS

/**
 * Key handlers for a button that asks and answers in place. A keydown that repeats marks the
 * key as held and cancels the press an Enter would make; a fresh keydown or the key's release
 * clears the mark, so only a key pressed again answers. The mark holds back key presses
 * only: a release the button did not see cannot keep a mouse click from answering.
 * @returns {{ onKeyDown: (event: KeyboardEvent) => void, onKeyUp: () => void, held: () => boolean }}
 */
export function heldKeys() {
  let held = false
  return {
    onKeyDown: (event) => {
      held = event.repeat === true
      if (held && event.key === 'Enter') event.preventDefault()
    },
    onKeyUp: () => { held = false },
    held: () => held,
  }
}
