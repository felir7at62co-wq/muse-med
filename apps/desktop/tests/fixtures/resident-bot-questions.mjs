/** Install the shipped Bot tool definitions with an in-memory card store for Loader tests. */
import assert from 'node:assert/strict'
import { install } from '../../../../third_party/plugins/ds-bot/src/host/tools.js'
import { install as installUserWaits } from '../../../../third_party/plugins/ds-bot/src/host/user-waits.js'

export const name = 'resident-bot-questions-fixture'
export const inject = ['tools', 'agents']

// Every Agent this fixture sees is the chat of one Bot, "fixture-bot". The Bot plugin
// scopes its team tools onto each Bot Session when that Session's Agent is created.
export function apply(ctx) {
  const chatOwners = new Map()
  const onSaved = new Set()
  const state = { bots: {}, rooms: {}, sections: [], works: {}, questions: {}, views: {}, exchangeTurns: {} }
  const own = (agent) => {
    for (const id of [agent?.id, agent?.session?.id]) if (id !== undefined) chatOwners.set(id, 'fixture-bot')
  }
  ctx.on('agent/created', ({ agent }) => { own(agent) })
  const runtime = {
    ctx,
    config: {},
    state,
    teamTools: [],
    groupOwners: new Map(),
    chatOwners,
    live: new Map(),
    load: async () => {},
    save: async () => { for (const listener of onSaved) listener() },
    onSaved(listener) {
      onSaved.add(listener)
      return () => onSaved.delete(listener)
    },
    hasLoaded: () => true,
    readOnly: () => undefined,
    own: (table, id) => Object.hasOwn(table, id) ? table[id] : undefined,
    cardShown(sessionId, kind) {
      const card = (kind === 'question' ? state.questions : state.views)[sessionId]
      assert.ok(card, 'The recorded tool opens an answer card')
      assert.deepEqual(runtime.userWaitsView(), {
        'fixture-bot': [{ id: card.id, sessionId, kind, askedAt: card.askedAt, overdue: false }],
      })
    },
    isBotSession: id => chatOwners.has(id),
    selfOf: id => chatOwners.get(id),
    botOf: id => id === 'fixture-bot' ? { id, name: 'Fixture', interactionSource: 'bot' } : undefined,
    roomOf: () => undefined,
    isMain: () => false,
    warn: (...args) => { throw new Error(`Unexpected Bot fixture warning: ${args.join(' ')}`) },
  }
  install(runtime)
  installUserWaits(runtime)
}
