// A mark on the chat message a Bot is working on (Feishu: the OnIt reaction), put on when
// the message is admitted and taken off when the turn that answers it is over. It is not
// part of any send queue or of the reply: each provider call is bounded in time and a
// failure is only reported, so a refused or slow reaction never delays or loses an answer.
const CALL_TIMEOUT_MS = 5_000

/**
 * Start marking one message. `add` runs at once; `clear` takes the mark off after `add`
 * has settled, once however often it is called.
 * @param {object} options
 * @param {(signal: AbortSignal) => Promise<string | undefined>} options.add - Puts the mark on; resolves with the id `remove` needs.
 * @param {(markId: string, signal: AbortSignal) => Promise<void>} options.remove - Takes the mark off.
 * @param {(kind: 'add' | 'remove', error: unknown) => void} options.warn - Told about each failure.
 * @param {number} [options.timeoutMs] - Longest wait for one provider call.
 * @returns {{ clear: () => Promise<void> }} `clear` never rejects.
 */
export function beginStatusReaction({ add, remove, warn, timeoutMs = CALL_TIMEOUT_MS }) {
  let markId
  let cleared
  const bounded = async (operation) => {
    const signal = AbortSignal.timeout(timeoutMs)
    let onAbort
    const timedOut = new Promise((_, reject) => {
      onAbort = () => reject(signal.reason)
      signal.addEventListener('abort', onAbort, { once: true })
    })
    try {
      return await Promise.race([operation(signal), timedOut])
    } finally {
      signal.removeEventListener('abort', onAbort)
    }
  }
  const added = bounded(add).then(id => { markId = id }, error => { warn('add', error) })
  return {
    clear() {
      cleared ??= added.then(async () => {
        if (typeof markId !== 'string' || markId === '') return
        await bounded(signal => remove(markId, signal)).catch(error => { warn('remove', error) })
      })
      return cleared
    },
  }
}
