/** Verify the lean preset's loaded craft instructions reach the model. */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { importSnapshotModule, importSnapshotPackage } from '../muse-fixture-import.mjs'

const host = new URL('../../../apps/desktop-host/package.json', import.meta.url)
const { parse } = createRequire(host)('yaml')
const [Craft, ToolSkill] = await Promise.all([
  importSnapshotModule(new URL('../../../apps/desktop-host/src/craft.ts', import.meta.url),
    new URL('../../../apps/desktop-host/lib/craft.js', import.meta.url)),
  importSnapshotPackage('@deepseek-ai/dsh-tool-skill', host),
])

/** Fixture plugin name in the Headless profile. */
export const name = 'snapshot-muse-lean-craft-skills'
/** Services for checking model requests and mounting the scoped skill tool. */
export const inject = ['llm', 'tools']

/**
 * Mount the product's craft and scoped skill contributions without unrelated Desktop services.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Headless scenario context.
 * @returns {Promise<void>} Fixture listeners installed.
 */
export async function apply(ctx) {
  const rows = parse(await readFile(new URL('../../../apps/desktop-host/presets/short-drama-v2/agent.cordis.yml', import.meta.url), 'utf8'), {
    customTags: [{ tag: 'tag:yaml.org,2002:js', resolve: value => value }],
  })
  const craft = rows.find(row => row.id === 'muse-craft')
  const skill = rows.find(row => row.id === 'tool-skill')
  assert.equal(craft?.name, '@deepseek-ai/dsh-desktop-host/craft')
  assert.equal(skill?.config?.scopedCatalogOwner, true)
  ctx.on('agent/created', async ({ agent }) => {
    await agent.ctx.plugin(Craft, craft.config).await()
    await agent.ctx.plugin(ToolSkill, skill.config).await()
    agent.ctx.effect(() => agent.ctx.tools.restrict({ futureAllow: ['skill'] }))
  })

  const visible = new Set()
  ctx.on('llm/stream', async function* (options, next) {
    for (const message of options.messages) {
      if (message.role !== 'tool') continue
      const body = message.content.filter(block => block.type === 'text').map(block => block.text).join('\n')
      if (message.toolCallId === 'call_craft_refine') {
        assert.match(body, /保留完整原稿作 current，在不同路径保存精修稿作 candidate/u)
        assert.match(body, /改过候选稿就按对应范围重新核对/u)
        visible.add('refine')
      } else if (message.toolCallId === 'call_craft_retrope') {
        assert.match(body, /只选「我要改」、改法还不明确或没有收到答复，保留方案，等用户说明后再写分集/u)
        visible.add('retrope')
      }
    }
    yield* next()
  })
  ctx.on('agent/turn-stopping', () => {
    assert.deepEqual([...visible], ['refine', 'retrope'], 'both loaded skill results must reach a model request')
  })
}
