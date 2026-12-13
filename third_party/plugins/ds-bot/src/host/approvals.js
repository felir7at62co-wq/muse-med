// Approvals. A member's group Session is hidden, so DSH's approval card never shows
// there and the turn would wait forever: DS Bot answers those requests itself, from
// the group chat. A Bot's own chat keeps DSH's card, but DS Bot can answer those too
// (IM chats, the phone app): the request is raced — whichever side answers first wins,
// and the other card withdraws.
// Muse: a request that spends money (approval.requestMoney, `money: true`) is asked only in a Bot's own chat
// (spend.js). It is raced the same way, but only the owner's own Muse answers it: DSH's card, or the api/bot route
// that serves the owner's Muse page and the Muse app through the gateway (`answerApproval(…, { owner: true })`).
// Chat apps and paired devices never get it.
import { randomUUID } from 'node:crypto'
import { OWNER_ONLY_TOOLS } from './constants.js'

const OUTCOMES = { allow: 'allowed-once', reject: 'rejected' }

export function install(rt) {
  const { ctx } = rt
  /** @type {Map<string, {id:string, sessionId:string, botId:string, roomId?:string, tool:string, reason:string, detail:{text?:string, code?:string}, money?:true, amount?:{fen:number|null}, at:number, answer?:(outcome:string)=>void}>} */
  const pending = new Map()
  // Muse: what a money card costs, in fen, by the asking call (spend.js sets it while it asks; null when the studio
  // did not price it). The card carries it as `amount`, so the phone shows the sum on its own line.
  /** @type {Map<string, number|null>} */
  const moneyCosts = new Map()
  const approvalListeners = new Set()
  const onApproval = (listener) => {
    approvalListeners.add(listener)
    return () => approvalListeners.delete(listener)
  }
  const emit = (kind, data) => {
    for (const listener of approvalListeners) {
      try { listener(kind, data) } catch (error) { rt.warn('ds-bot: approval listener failed: %s', error) }
    }
  }

  // Ahead of DSH's own answerer, which would hold a hidden Session's request unseen.
  ctx.on('approval/request', (request, next) => {
    if (OWNER_ONLY_TOOLS.has(request.toolName)) return next()
    const sessionId = request.agent?.session?.id ?? request.agent?.id
    const owner = sessionId === undefined ? undefined : rt.groupOwners.get(sessionId)
    const botId = owner?.botId ?? (sessionId === undefined ? undefined : rt.chatOwners.get(sessionId))
    if (botId === undefined) return next()
    const money = request.money === true
    const cost = money && typeof request.callId === 'string' ? moneyCosts.get(request.callId) : undefined
    // A group's money card would be answered from the group chat, where others are; it stays on DSH's card.
    if (money && owner !== undefined) return next()
    // The login can end while the approval service is queuing this request.
    if (money && request.signal?.aborted) return 'cancelled'
    const id = randomUUID()
    const reason = String(request.reason ?? '')
    const entry = {
      id,
      sessionId,
      botId,
      ...(owner ? { roomId: owner.roomId } : {}),
      tool: String(request.toolName ?? ''),
      reason: money ? reason : reason.slice(0, 500),
      detail: rt.callDetail?.(sessionId, request.callId, request.toolName) ?? {},
      ...(money ? { money: true, ...(cost !== undefined ? { amount: { fen: cost } } : {}) } : {}),
      at: Date.now(),
    }
    pending.set(id, entry)
    rt.noteApproval?.(sessionId, { tool: entry.tool, reason: entry.reason.slice(0, 200) })
    // Paired devices are notified of what they can answer, which a money card is not.
    if (!money) rt.approvalWaiting?.(entry)
    // Announced once it can be answered, so the Inbox lists it as it is told.
    const announce = () => emit('open', { ...entry, answerable: true })
    const settle = (outcome) => {
      if (!pending.has(id)) return false
      pending.delete(id)
      rt.noteApproval?.(sessionId, undefined)
      emit('settled', { id, outcome })
      return true
    }
    if (owner === undefined) {
      // An own-chat approval races DSH's card. The card sees `linked`, our own
      // AbortSignal: answering here resolves the request, then withdraws the card;
      // an answer there settles `next()` first and is adopted. An abort of the
      // original signal cancels either way.
      const original = request.signal
      const linked = new AbortController()
      request.signal = linked.signal
      return new Promise((resolve, reject) => {
        const cancel = () => complete('cancelled')
        const withdraw = () => {
          original?.removeEventListener('abort', cancel)
          linked.abort()
          if (request.signal === linked.signal) request.signal = original
        }
        const complete = (outcome) => {
          if (!settle(outcome)) return
          resolve(outcome)
          withdraw()
        }
        entry.answer = complete
        announce()
        if (original?.aborted) cancel()
        else if (pending.has(id)) original?.addEventListener('abort', cancel, { once: true })
        if (money && !pending.has(id)) return
        Promise.resolve(next()).then(
          (outcome) => {
            if (!pending.has(id)) return
            complete(outcome)
          },
          // DSH's answerer threw: close the entry and give the caller the error
          // the way the pre-race code did, instead of hanging forever.
          (error) => {
            if (!settle('cancelled')) return
            reject(error)
            withdraw()
          },
        )
      })
    }
    rt.yieldRoomTurn?.(sessionId)
    return new Promise((resolve) => {
      entry.answer = (outcome) => {
        if (!settle(outcome)) return
        resolve(outcome)
      }
      announce()
      if (request.signal?.aborted) entry.answer('cancelled')
      request.signal?.addEventListener('abort', () => entry.answer('cancelled'), { once: true })
    })
  }, { prepend: true })

  const approvalsView = () => [...pending.values()].map(({ answer, ...entry }) => ({ ...entry, answerable: answer !== undefined }))
  const waitsForApproval = sessionId => [...pending.values()].some(entry => entry.sessionId === sessionId)

  /**
   * Answer one open approval.
   * @param options.owner the answer comes from the owner's own Muse (the api/bot route), not a chat app or a paired
   *   device; only such an answer settles a money card.
   */
  function answerApproval(id, choice, { owner = false } = {}) {
    const entry = pending.get(String(id ?? ''))
    if (entry?.answer === undefined) throw Object.assign(new Error('This approval is no longer open'), { code: 'bot/stale' })
    if (entry.money === true && owner !== true) {
      throw Object.assign(new Error('This approval spends money: answer it in Muse on the computer or in the Muse app'), { code: 'bot/refused' })
    }
    const outcome = OUTCOMES[choice]
    if (outcome === undefined) throw Object.assign(new Error('Choose allow or reject'), { code: 'bot/invalid' })
    entry.answer(outcome)
  }

  // A settlement listener can open a new card under the new login.
  const cancelMoneyApprovals = () => {
    moneyCosts.clear()
    const previous = [...pending.values()].filter(entry => entry.money)
    for (const entry of previous) entry.answer?.('cancelled')
  }

  // A group Session that leaves its group has no card left to answer from.
  const cancelApprovals = (sessionId) => {
    for (const entry of pending.values()) {
      if (entry.sessionId === sessionId) entry.answer?.('cancelled')
    }
  }

  /**
   * Muse: ask for one DS Bot action that needs the user's go-ahead: a browser post, upload, download or deletion, what a
   * private Bot sends out, a folder grant, an action a local agent wants to take. Under the full-permission policy
   * (`never`) DSH rejects every ask without showing it, which stopped work the owner had opened up (12-07: everything
   * except a browser deletion). Under `never` such an ask is allowed once here. A browser deletion is asked through
   * `approval.requestAsk` instead, so the user sees a card even there (browser-plugins.js names the browser tools to
   * `approval.allowAsks`). Under any other policy the ask goes to `approval.request`.
   * @param request - what `approval.request` takes.
   * @param meta - what is asked: `{ kind: 'browser', action }` for the browser, where `action.kind` names the click.
   * @returns the outcome, `'allowed-once'` being the only grant.
   */
  const requestActionApproval = async (request, meta) => {
    const approval = ctx.get?.('approval')
    const session = request.agent?.session
    const policy = session === undefined ? undefined : approval?.overrideOf?.(session) ?? approval?.config?.policy
    if (policy !== 'never') return approval.request(request)
    const deletion = meta?.kind === 'browser' && meta.action?.kind === 'delete'
    if (!deletion) return 'allowed-once'
    return typeof approval.requestAsk === 'function' ? approval.requestAsk(request) : approval.request(request)
  }

  Object.assign(rt, { approvalsView, waitsForApproval, answerApproval, cancelApprovals, cancelMoneyApprovals, onApproval, moneyCosts, requestActionApproval })
}
