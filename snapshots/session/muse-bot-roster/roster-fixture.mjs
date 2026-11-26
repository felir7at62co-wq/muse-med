/** Exercise native Main Bot identity and roster output through the Headless Session runner. */
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { install as installPrivacy } from '../../../third_party/plugins/ds-bot/src/host/privacy.js'
import { install as installPrompt } from '../../../third_party/plugins/ds-bot/src/host/prompt.js'
import { install as installTools } from '../../../third_party/plugins/ds-bot/src/host/tools.js'
import { install as installMemory } from '../../../third_party/plugins/ds-bot/src/host/memory.js'
import { install as installStore } from '../../../third_party/plugins/ds-bot/src/host/store.js'

/** The fixture registers roster and memory without starting the browser-only Bot Host. */
export const name = 'snapshot-muse-bot-roster'
/** The shipped Headless profile provides the actual tool registry and prompt service. */
export const inject = ['tools', 'systemPrompt']

/**
 * Render the Main Bot identity and read its persisted roster.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Snapshot process context.
 * @returns {Promise<void>}
 */
export async function apply(ctx) {
  const mainBot = { id: 'muse-main', name: 'Muse Bot', role: '主理人', instructions: '', model: 'deepseek-official/deepseek-v4-flash' }
  const previousModel = 'muse-cloud-yunying/gemini-3.1-pro'
  const legacyBot = { id: 'legacy-session', sessionId: 'legacy-session', name: 'Legacy session', role: '', instructions: '',
    model: previousModel, appliedModel: previousModel, segments: [{ sessionId: 'legacy-part' }] }
  const independentBot = { id: 'independent-editor', name: 'Independent editor', role: '', instructions: '', model: previousModel }
  const home = mkdtempSync(join(tmpdir(), 'muse-bot-roster-snapshot-'))
  const statePath = join(home, 'state.json')
  writeFileSync(statePath, JSON.stringify({ version: 1, mainBotIds: [mainBot.id],
    bots: { [mainBot.id]: mainBot, [legacyBot.id]: legacyBot, [independentBot.id]: independentBot },
    rooms: {}, agents: {}, capabilities: { items: {} }, revision: 0 }))
  const ownMemory = join(home, 'memory', 'bots', mainBot.id)
  mkdirSync(ownMemory, { recursive: true })
  writeFileSync(join(ownMemory, 'MEMORY.md'), '# Memory\n\n- 用户偏好克制表演，避免夸张运镜。 [source: part 1 #1; added: 2026-10-01]\n\n## Index\n')
  ctx.effect(() => () => rmSync(home, { recursive: true }), 'Muse Bot snapshot: private memory files')
  ctx.effect(() => {
    const original = globalThis.fetch
    globalThis.fetch = async () => { throw new Error('Bot roster snapshot refuses network access') }
    return () => { globalThis.fetch = original }
  }, 'Muse Bot snapshot: no network')
  const rt = {
    ctx: {
      systemPrompt: ctx.systemPrompt,
      effect: (execute, label) => ctx.effect(execute, label),
      tools: { guard: () => () => {} },
      on: () => () => {},
    },
    config: { memoryReview: true, github: false, updateCheck: false },
    home, dshHome: home, statePath,
    teamTools: [],
    statusOf: () => 'idle',
    warn: (...args) => { throw new Error(args.map(value => value instanceof Error ? value.message : String(value)).join(' ')) },
  }
  installStore(rt)
  await rt.load()
  assert.equal(rt.selfOf(legacyBot.id), legacyBot.id)
  assert.equal(rt.selfOf('legacy-part'), legacyBot.id)
  assert.equal(rt.isBotSession('legacy-part'), false)
  assert.equal(rt.isBotSession('episode-editor'), false)
  assert.equal(rt.botOf(legacyBot.id).appliedModel, previousModel)
  assert.deepEqual(rt.botOf(legacyBot.id).segments, legacyBot.segments)

  // The snapshot runner creates this scenario's one Session after the patch loads.
  ctx.on('agent/created', ({ agent }) => {
    rt.chatOwners.set(agent.session.id, mainBot.id)
  })
  installPrivacy(rt)
  installPrompt(rt)
  installTools(rt)
  installMemory(rt)
  const names = new Set(['list_bots', 'remember', 'recall', 'forget'])
  for (const tool of rt.teamTools) {
    if (names.has(tool.name)) ctx.effect(() => ctx.tools.register(tool))
  }
  assert.equal(JSON.parse(readFileSync(statePath, 'utf8')).bots[legacyBot.id].appliedModel, previousModel)
}
