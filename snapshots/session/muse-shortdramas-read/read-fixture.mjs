/** Synthetic source responses exercise read-only tool output through the shipped profile. */
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { importSnapshotPackage } from '../muse-fixture-import.mjs'
import * as plugin from '../../../third_party/plugins/muse-shortdramas/src/index.js'

const owner = new URL('../../../apps/desktop-host/package.json', import.meta.url)
const { LlmAdapter, ToolCallId } = await importSnapshotPackage('@deepseek-ai/dsh-llm', owner)
const provider = 'shortdramas-read-fixture'
const steps = [
  { id: 'ip-search', args: { action: 'ip_list', query: '测试小说' } },
  { id: 'account-denied', args: { action: 'my_ip' } },
]
const fakeSecret = 'fixture_secret_do_not_show'

function verify(message, step) {
  assert.equal(message.toolCallId, step.id)
  const text = message.content.filter(block => block.type === 'text').map(block => block.text).join('\n')
  assert.ok(!text.includes(fakeSecret))
  if (step.id === 'account-denied') {
    assert.equal(message.isError, true)
    assert.match(text, /尚未为此用户启用/u)
  } else {
    assert.equal(message.isError, false)
    const value = JSON.parse(text)
    assert.equal(value.query, '测试小说')
    assert.equal(value.items[0].ipId, '7494176698989036057')
    assert.equal(value.items[0].bookId, '7418062783700290585')
    assert.equal(value.items[0].selectedCount, 2)
    assert.equal(value.items[0].testCount, null)
    assert.equal(value.observedAt, '2026-12-08T12:00:00.000Z')
  }
}
function* response(step) {
  if (!step) {
    const text = '已读取测试小说的来源数据；账号记录尚未授权。'
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'finish', reason: { kind: 'stop' } }
    return
  }
  const args = JSON.stringify(step.args)
  yield { type: 'block-start', index: 0, blockType: 'tool-call' }
  yield { type: 'tool-call-delta', index: 0, id: ToolCallId(step.id), name: 'shortdramas_read', argumentsDelta: args }
  yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: ToolCallId(step.id), name: 'shortdramas_read', arguments: args } }
  yield { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } }
  yield { type: 'finish', reason: { kind: 'tool-calls' } }
}
class Adapter extends LlmAdapter {
  constructor(state) { super(); this.state = state }
  async *stream() { yield* response(steps[this.state.results.length]) }
}
export const name = 'snapshot-shortdramas-read'
export const inject = ['llm', 'tools']
/** Install synthetic network and credentials for one isolated session.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Isolated profile services.
 * @returns {Promise<void>} Fixture readiness.
 */
export async function apply(ctx) {
  const state = { results: [], requests: 0 }
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'shortdramas-snapshot-')))
  const cookieFile = join(dir, 'cookie')
  writeFileSync(cookieFile, `session=${fakeSecret}`, { mode: 0o600 })
  ctx.effect(() => {
    const priorFetch = globalThis.fetch, PriorDate = globalThis.Date
    globalThis.fetch = async (input, options) => {
      const url = new URL(input)
      assert.equal(url.origin, 'https://www.shortdramas.com')
      assert.equal(url.pathname, '/api/origin/cp/playlet/ip/list/v:version/')
      assert.equal(url.searchParams.get('book_name'), '测试小说')
      assert.equal(options.method, 'GET')
      state.requests++
      return new Response('{"code":0,"data":{"ip_list":[{"ip_id":7494176698989036057,"ip_book_id":7418062783700290585,"ip_name":"测试小说","ip_selected_count":2}],"total":1,"has_more":false}}')
    }
    globalThis.Date = class extends PriorDate {
      constructor(...args) { super(...(args.length ? args : ['2026-12-08T12:00:00Z'])) }
    }
    return () => { globalThis.fetch = priorFetch; globalThis.Date = PriorDate; rmSync(dir, { recursive: true, force: true }) }
  })
  await ctx.plugin(plugin, { cookieFile })
  ctx.on('llm/stream', async function* (options, next) {
    if (options.provider !== provider || options.purpose !== undefined) { yield* next(); return }
    assert.ok(options.tools.some(tool => tool.name === 'shortdramas_read'))
    const result = options.messages.findLast(message => message.role === 'tool')
    if (result && result.toolCallId !== state.results.at(-1)) {
      const step = steps[state.results.length]
      assert.ok(step)
      verify(result, step)
      state.results.push(result.toolCallId)
    }
    yield* next()
  })
  ctx.on('agent/turn-stopping', ({ agent }) => {
    assert.equal(state.requests, 1)
    assert.deepEqual(state.results, steps.map(step => step.id))
    const results = agent.session.snapshotEvents().filter(event => event.type === 'tool/result')
    assert.equal(results.length, steps.length)
    results.forEach((event, index) => verify(event.data.message, steps[index]))
  })
  if (!process.env.DSH_SNAPSHOT || process.env.DSH_SNAPSHOT === 'record') {
    ctx.effect(() => ctx.llm.registerAdapter([provider], new Adapter(state)))
  }
}
