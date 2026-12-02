/** Exercise native Main Bot identity and roster output through the Headless Session runner. */
import { install as installPrivacy } from '../../../third_party/plugins/ds-bot/src/host/privacy.js'
import { install as installPrompt } from '../../../third_party/plugins/ds-bot/src/host/prompt.js'
import { install as installTools } from '../../../third_party/plugins/ds-bot/src/host/tools.js'
import { install as installMemory } from '../../../third_party/plugins/ds-bot/src/host/memory.js'
import { install as installStore } from '../../../third_party/plugins/ds-bot/src/host/store.js'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** The fixture registers roster and memory without starting the browser-only Bot Host. */
export const name = 'snapshot-muse-bot-roster'
/** The shipped Headless profile provides the actual tool registry and prompt service. */
export const inject = ['tools', 'systemPrompt']

/**
 * Install native identity and list_bots with cold Session metadata in an isolated roster.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Snapshot process context.
 * @returns {Promise<void>}
 */
export async function apply(ctx) {
  const mainBot = { id: 'muse-main', name: 'Muse Bot', role: '主理人', instructions: '', model: 'deepseek-official/deepseek-v4-flash' }
  const previousModel = 'muse-cloud-yunying/gemini-3.1-pro'
  const legacyBot = { id: 'legacy-session', sessionId: 'legacy-session', name: 'Legacy session', role: '', instructions: '',
    model: mainBot.model, effort: 'low', segments: [{ sessionId: 'legacy-part' }] }
  const independentBot = { id: 'independent-editor', name: 'Independent editor', role: '', instructions: '',
    model: previousModel, appliedModel: previousModel, effort: 'high', appliedEffort: 'high' }
  const memoryHome = mkdtempSync(join(tmpdir(), 'muse-bot-memory-snapshot-'))
  const statePath = join(memoryHome, 'state.json')
  writeFileSync(statePath, JSON.stringify({ version: 1, mainBotIds: [mainBot.id],
    bots: { [mainBot.id]: mainBot, [legacyBot.id]: legacyBot, [independentBot.id]: independentBot },
    rooms: {}, agents: {}, capabilities: { items: {} }, revision: 0 }))
  const ownMemory = join(memoryHome, 'memory', 'bots', mainBot.id)
  mkdirSync(ownMemory, { recursive: true })
  writeFileSync(join(ownMemory, 'MEMORY.md'), '# Memory\n\n- 用户偏好克制表演，避免夸张运镜。 [source: part 1 #1; added: 2026-10-01]\n\n## Index\n')
  ctx.effect(() => () => rmSync(memoryHome, { recursive: true }), 'Muse Bot snapshot: private memory files')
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
    config: { memoryReview: false },
    home: memoryHome,
    dshHome: memoryHome,
    statePath,
    teamTools: [],
    statusOf: () => 'idle',
    warn: (...args) => { throw new Error(args.map(value => value instanceof Error ? value.message : String(value)).join(' ')) },
  }
  installStore(rt)
  await rt.load()
  assert.deepEqual(rt.botOf(legacyBot.id).segments, legacyBot.segments)
  assert.equal(rt.selfOf('legacy-part'), legacyBot.id)
  assert.equal(rt.isBotSession('legacy-part'), false)
  assert.equal(rt.selfOf('episode-editor'), undefined)
  assert.equal(rt.isBotSession('episode-editor'), false)
  assert.equal(rt.botOf(independentBot.id).model, previousModel)
  const selfOf = rt.selfOf
  rt.selfOf = id => selfOf(id) ?? (id === undefined ? undefined : mainBot.id)
  installPrivacy(rt)
  installPrompt(rt)
  installTools(rt)
  installMemory(rt)
  for (const tool of rt.teamTools) {
    if (['list_bots', 'remember', 'recall', 'forget'].includes(tool.name)) ctx.effect(() => ctx.tools.register(tool))
  }
}
