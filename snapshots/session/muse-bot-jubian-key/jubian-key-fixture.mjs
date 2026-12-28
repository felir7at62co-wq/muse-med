/** Exercise the Bot's Jubian settings shortcut with an empty, isolated store. */
import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { install } from '../../../third_party/plugins/ds-bot/src/host/secrets.js'

/** Loader name for the Jubian settings recording. */
export const name = 'snapshot-bot-jubian-key'
/** The shipped registry runs the real request_secret tool. */
export const inject = ['tools']

/**
 * Treat the headless session as the Bot's own chat. Only local key status is available.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Headless profile context.
 * @returns {Promise<void>} Completion after the tool and card checks are registered.
 */
export async function apply(ctx) {
  const home = await mkdtemp(join(tmpdir(), 'muse-bot-jubian-key-'))
  ctx.effect(() => () => rm(home, { recursive: true, force: true }))
  const owner = 'snapshot-login'
  let checks = 0
  ctx.provide('jubianToken', {
    async officialStatus() {
      checks++
      return { state: 'missing', owner }
    },
  })

  const chatOwners = new Map()
  const state = {}
  const bot = { id: 'main' }
  const saves = []
  const runtime = {
    ctx, home, state, chatOwners, groupOwners: new Map(), teamTools: [],
    load: async () => {},
    save: async () => { saves.push(structuredClone(state)) },
    readOnly: () => undefined,
    selfOf: id => chatOwners.get(id),
    botOf: id => id === bot.id ? bot : undefined,
  }
  install(runtime)
  const request = runtime.teamTools.find(tool => tool.name === 'request_secret')
  assert.ok(request)
  ctx.effect(() => ctx.tools.register(request))
  ctx.on('tools/execute', async (exec, next) => {
    if (exec.name !== request.name) return next()
    chatOwners.set(exec.agent.id, bot.id)
    const result = await next()
    assert.equal(checks, 1)
    assert.equal(saves.length, 1)
    const cards = saves[0].secretRequests[bot.id]
    assert.equal(cards.length, 1)
    const { id, loginBinding, askedAt, ...card } = cards[0]
    assert.ok(id && loginBinding && askedAt)
    assert.deepEqual(card, {
      callId: exec.callId, sessionId: exec.agent.id, kind: 'connection', status: 'pending',
      connection: 'jubian', name: 'connection:jubian', purpose: exec.arguments.purpose,
    })
    assert.deepEqual(runtime.secretsView(), [])
    assert.deepEqual(await readdir(home), [])
    assert.ok(!JSON.stringify([saves, result]).includes(owner))
    return result
  })
}
