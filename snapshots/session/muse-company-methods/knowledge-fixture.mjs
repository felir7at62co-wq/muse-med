/** Synthetic company responses for the native summary, skill load and reference read. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { importSnapshotModule } from '../muse-fixture-import.mjs'

const [skills, knowledge] = await Promise.all([
  importSnapshotModule(new URL('../../../packages/host/muse-account/src/knowledge-skills.ts', import.meta.url),
    new URL('../../../packages/host/muse-account/lib/types/knowledge-skills.js', import.meta.url)),
  importSnapshotModule(new URL('../../../packages/host/muse-account/src/knowledge-tool.ts', import.meta.url),
    new URL('../../../packages/host/muse-account/lib/types/knowledge-tool.js', import.meta.url)),
])

export const name = 'snapshot-company-knowledge'
export const inject = ['tools', 'skills', 'agents', 'llm']

/**
 * Serve a public example without credentials or a live console.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Shipped Headless profile with native skill services.
 */
export function apply(ctx) {
  const instructions = 'Compare each observation with the linked reference before drafting.'
  const reference = 'The synthetic observation lasted two seconds.'
  const sha = text => createHash('sha256').update(text).digest('hex')
  const method = { source: 'company', path: 'methods/general.md', title: 'General method', updated: null,
    id: 'doc-Y29tcGFueTptZXRob2RzL2dlbmVyYWwubWQ', sha256: sha(instructions),
    summary: 'Use this method to check observations.', skill: 'company-general-method' }
  const evidence = { source: 'company', path: 'evidence.md', title: 'Evidence', updated: null,
    id: 'doc-Y29tcGFueTpldmlkZW5jZS5tZA', sha256: sha(reference) }
  const client = {
    async ability(operation, args) {
      assert.equal(args.audience, 'company')
      let result
      if (operation === 'knowledge.list') {
        const listing = { docsNext: null, sources: [{ unavailable: false }] }
        if (args.skills) result = { ...listing, docs: [method], skillCatalog: true, docsSha256: sha(JSON.stringify(method)) }
        else {
          assert.equal(args.q, evidence.title)
          result = { ...listing, docs: [evidence] }
        }
      } else {
        assert.equal(operation, 'knowledge.read')
        assert.ok(args.page === method.id || args.page === evidence.id)
        const selected = args.page === method.id
        result = { ...selected ? method : evidence, more: null, readOnly: true, body: selected ? instructions : reference }
      }
      return { version: 2, at: 0, do: operation, result: { ...result, audience: 'company' } }
    },
  }
  knowledge.mountMuseKnowledgeTool(ctx, client)
  skills.mountMuseKnowledgeSkills(ctx, client, skills.KnowledgeSkillsConfig({}))
  ctx.on('llm/stream', async function* (options, next) {
    if (options.purpose === undefined) {
      const messages = JSON.stringify(options.messages)
      assert.ok(messages.includes(method.summary))
      if (!options.messages.some(message => message.role === 'tool')) {
        assert.ok(!messages.includes(instructions) && !messages.includes(reference))
      }
    }
    yield* next()
  })
}
