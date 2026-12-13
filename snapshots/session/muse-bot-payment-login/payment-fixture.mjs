/** Replay a login change while the Bot and desktop are both waiting on a payment. */
import assert from 'node:assert/strict'
import { install as installApprovals } from '../../../third_party/plugins/ds-bot/src/host/approvals.js'
import { install as installMoney } from '../../../third_party/plugins/ds-bot/src/host/money.js'
import { output } from '../../../third_party/plugins/ds-bot/src/host/tools.js'

/** Loader name for the payment recording. */
export const name = 'snapshot-bot-payment-login'
/** The shipped approval service and tool registry. */
export const inject = ['approval', 'tools']

const tool = 'pending_payment'

/**
 * Ask once from the active Session and deliver an old desktop answer after the login changes.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Headless profile context.
 */
export function apply(ctx) {
  const rt = { ctx, chatOwners: new Map(), groupOwners: new Map(), companyTools: [], load: async () => {} }
  let card
  let desktop
  ctx.on('approval/request', (request, next) => {
    if (request.toolName !== tool) return next()
    card = rt.approvalsView()[0]
    desktop = request.signal
    ctx.emit('muse-account/session-changed')
    return Promise.resolve('allowed-once')
  }, { prepend: true })
  installApprovals(rt)
  installMoney(rt)
  ctx.effect(() => ctx.approval.allowMoneyAsks(tool))
  ctx.effect(() => ctx.tools.register({
    name: tool,
    description: 'Ask the owner about a pending payment in this Bot chat.',
    parameters: { type: 'object', properties: {} },
    output,
    async execute(_input, { agent, callId, signal }) {
      rt.chatOwners.set(agent.session.id, 'main')
      rt.moneyCosts.set(callId, 100_000)
      const outcome = await ctx.approval.requestMoney({
        agent, callId, signal, toolName: tool, reason: 'Pending video payment, total ¥1,000.',
      })
      rt.chatOwners.delete(agent.session.id)
      assert.equal(card.amount.fen, 100_000)
      assert.equal(outcome, 'cancelled')
      assert.equal(desktop.aborted, true)
      assert.deepEqual(rt.approvalsView(), [])
      assert.equal(rt.moneyCosts.size, 0)
      assert.throws(() => rt.answerApproval(card.id, 'allow', { owner: true }), { code: 'bot/stale' })
      return JSON.stringify({ outcome })
    },
  }))
}
