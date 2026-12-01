// Muse's Bot row sets DS Bot's check line to Muse's one compaction line for every model,
// 470K tokens. DS Bot switches compaction-basic's automatic compaction off for Bot
// Sessions, so this line alone decides when a Bot part is condensed or moved on.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRuntime } from '../index.js'
import { fakeContext } from './fake-ctx.js'

const ROW_CHECK_TOKENS = Number(/^ {8}checkTokens: (\d+)$/mu.exec(readFileSync(join(import.meta.dirname, '../cordis.patch.yml'), 'utf8'))?.[1])

const TEAM = {
  version: 1,
  mainBotIds: ['m1'],
  revision: 1,
  whaleStored: true,
  bots: {
    m1: { id: 'm1', sessionId: 'm1', name: 'Chief', role: 'Chief of Staff', model: 'cloud/flash', instructions: '', createdAt: 1 },
    b2: { id: 'b2', sessionId: 'b2', name: 'Transcriber', role: 'Transcription', model: 'cloud/flash', instructions: '', createdAt: 2 },
  },
  rooms: {},
  exchanges: [],
  exchangeTurns: {},
  questions: {},
}

// The route Muse's cloud Bots run on: a 1M window and a 393,216-token reply reservation.
function start(config) {
  const home = mkdtempSync(join(tmpdir(), 'ds-bot-muse-check-line-'))
  writeFileSync(join(home, 'state.json'), JSON.stringify(TEAM))
  const bench = { tokens: 0, condensed: 0, requests: [] }
  const compaction = {
    summarize() {},
    async compactIfNeeded() { return null },
    async compactNow() {
      bench.condensed += 1
      bench.tokens = 40_000
      return {}
    },
    async compactRegion() {},
  }
  const ctx = fakeContext({ services: { compaction, tokenMeter: { measure: () => ({ totalTokens: bench.tokens }) } } })
  async function* route(options) {
    bench.requests.push(options)
    yield { type: 'text-delta', index: 0, text: String(options.system ?? '').includes('context steward') ? '{"action":"compact","reason":"still working"}' : '' }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  Object.assign(ctx, {
    llm: {
      listProviders: () => [{ id: 'cloud', name: 'Cloud' }],
      listModels: async () => [{ id: 'flash' }],
      resolveModelInfo: async () => ({ inputModalities: ['text'], context: { contextWindow: 1_000_000 }, defaultMaxTokens: 393_216 }),
      stream(options) {
        const chain = ctx.listeners.get('llm/stream') ?? []
        const run = index => (index < chain.length ? chain[index](options, () => run(index + 1)) : route(options))
        return run(0)
      },
    },
    sessionController: {
      resolveAgent: async sessionId => ({ agent: { id: sessionId, session: { id: sessionId, seq: 2 }, ctx: { tools: { register: () => () => {} } } } }),
      selectModel: async () => {},
      page: async () => ({
        records: [
          { event: { seq: 0, time: 1, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'Transcribe the next episode' }] } } },
          { event: { seq: 1, time: 2, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'Working on it.' }] } } } },
        ],
        hasMore: false,
      }),
    },
    sessions: { messageProjections: [] },
    workspaceRegistry: { archiveSession: async () => {} },
  })
  const rt = createRuntime(ctx, { home, ...config })
  const session = {
    id: 'b2',
    seq: 2,
    requestHeader: () => ({ config: { provider: 'cloud', model: 'flash', maxTokens: 393_216 } }),
    deriveMessages: () => [],
    toolHistory: () => [],
    eventAt: () => undefined,
  }
  const agent = { id: 'b2', session, status: 'idle' }
  const stop = async () => {
    await ctx.dispose()
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  }
  // A turn ends: DS Bot checks the part once the agent is idle.
  const endTurn = async (tokens) => {
    await rt.load()
    bench.tokens = tokens
    for (const listener of ctx.listeners.get('agent/created') ?? []) await listener({ agent })
    for (const listener of ctx.listeners.get('agent/status') ?? []) await listener({ agent, status: 'idle' })
    for (let tries = 0; tries < 100 && bench.condensed === 0; tries += 1) await new Promise(resolve => setTimeout(resolve, 10))
  }
  const stewardAsked = () => bench.requests.filter(request => String(request.system ?? '').includes('context steward')).length
  return { bench, endTurn, stewardAsked, stop }
}

test('Muse\'s Bot row puts the check line at 470K', () => {
  assert.equal(ROW_CHECK_TOKENS, 470_000)
})

test('past 470K at the end of a turn, the steward decides and the part is condensed', async (t) => {
  const { bench, endTurn, stewardAsked, stop } = start({ checkTokens: ROW_CHECK_TOKENS })
  t.after(stop)
  await endTurn(480_000)
  assert.equal(stewardAsked(), 1)
  assert.equal(bench.condensed, 1)
})

for (const tokens of [250_000, 400_000, 460_000]) {
  test(`below 470K (${tokens}) the part is left alone`, async (t) => {
    const { bench, endTurn, stewardAsked, stop } = start({ checkTokens: ROW_CHECK_TOKENS })
    t.after(stop)
    await endTurn(tokens)
    assert.equal(stewardAsked(), 0)
    assert.equal(bench.condensed, 0)
  })
}

test('without Muse\'s line, DS Bot\'s 380K default would already condense a 400K part', async (t) => {
  const { bench, endTurn, stewardAsked, stop } = start({})
  t.after(stop)
  await endTurn(400_000)
  assert.equal(stewardAsked(), 1)
  assert.equal(bench.condensed, 1)
})
