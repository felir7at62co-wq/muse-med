/** Install the shipped Bot tool definitions with an in-memory card store for Loader tests. */
import { install } from '../../../../third_party/plugins/ds-bot/src/host/tools.js'

export const name = 'resident-bot-questions-fixture'
export const inject = ['tools', 'agents']

export function apply(ctx) {
  const chatOwners = new Map()
  ctx.on('agent/created', ({ agent }) => { chatOwners.set(agent.id, 'fixture-bot') })
  const teamTools = []
  install({
    ctx,
    teamTools,
    state: { questions: {}, views: {}, exchangeTurns: {} },
    groupOwners: new Map(),
    chatOwners,
    live: new Map(),
    liveAgents: () => [],
    load: async () => {},
    save: async () => {},
    isBotSession: id => chatOwners.has(id),
    selfOf: id => chatOwners.get(id),
    botOf: id => id === 'fixture-bot' ? { id, interactionSource: 'bot' } : undefined,
    warn: (...args) => { throw new Error(`Unexpected Bot fixture warning: ${args.join(' ')}`) },
  })
  for (const tool of teamTools) {
    if (tool.name === 'ask_user' || tool.name === 'show_view') ctx.effect(() => ctx.tools.register(tool))
  }
}
