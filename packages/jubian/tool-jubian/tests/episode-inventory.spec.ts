
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { JubianLedger } from '@deepseek-ai/dsh-jubian'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import Tools from '@deepseek-ai/dsh-tools'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { configurationFixture } from '../../../settings/settings/tests/configuration-fixture.ts'
import * as Jubian from '../src/index.ts'

const scriptId = 17
const baseUrl = 'https://inventory.invalid'
const episodes = [
  { id: 44, scriptId, episodeCount: 4 },
  { id: 45, scriptId, episodeCount: 5 },
  { id: 46, scriptId, episodeCount: 6 },
] as const
const boards = [
  { id: 701, scriptId, episodeId: 45, storyboardName: 'Not a numbered title' },
  { id: 702, scriptId, episodeId: 44, storyboardName: 'EP05-P2' },
  { id: 703, scriptId, episodeId: 45, storyboardName: 'EP05-P3' },
  { id: 704, scriptId, episodeId: null, storyboardName: 'An unbound card' },
] as const
type Page = { rows: Record<string, unknown>[]; total: number; hasMore?: boolean }
type Request = { kind: 'episode' | 'storyboard'; page: number; size: number; read: number; reply: Page }
type ReadPage = (request: Request) => Page | Promise<Page>

async function fixture(readPage?: ReadPage, pageLimit = 8) {
  const root = await mkdtemp(join(tmpdir(), 'jubian-episode-inventory-'))
  const ledgerRoot = join(root, 'ledger')
  const ledger = new JubianLedger({ root: ledgerRoot })
  const reads: Request[] = []
  const methodCalls: string[] = []
  let active = 0
  let maximum = 0
  const network = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    methodCalls.push(init?.method ?? 'GET')
    expect(init?.method).toBe('GET')
    expect(url.origin).toBe(baseUrl)
    expect(url.searchParams.get('scriptId')).toBe(String(scriptId))
    if (url.pathname !== '/aigc/episode/list' && url.pathname !== '/aigc/storyboard/list') throw new Error('Unexpected route')
    const kind = url.pathname === '/aigc/episode/list' ? 'episode' : 'storyboard'
    const all = kind === 'episode' ? episodes : boards
    const page = Number(url.searchParams.get('pageNum')), size = Number(url.searchParams.get('pageSize'))
    const reply = { rows: all.slice((page - 1) * size, page * size), total: all.length, hasMore: page * size < all.length }
    const request: Request = { kind, page, size, read: reads.filter(item => item.kind === kind).length + 1, reply }
    reads.push(request)
    maximum = Math.max(maximum, ++active)
    try {
      const data = readPage ? await readPage(request) : reply
      return Response.json({ code: 200, data })
    } finally { active-- }
  })
  const { ctx } = await configurationFixture({ hmr: false, rows: [
    { id: 'prompt', name: 'cordis:prompt' }, { id: 'tools', name: 'cordis:tools' }, { id: 'executor', name: 'cordis:executor' },
    { id: 'credentials', name: 'cordis:credentials', config: { JUBIANAI_ADMIN_TOKEN: 'offline' } },
    { id: 'jubian', name: 'cordis:jubian', config: { baseUrl, ledgerRoot, workspaceSecrets: false, generationWatch: false,
      projectSharePageSize: 2, projectSharePageLimit: pageLimit } },
  ], builtins: { prompt: SystemPrompt, tools: Tools, executor: NativeExecutor, credentials: MemoryCredentials, jubian: Jubian } })
  onTestFinished(async () => {
    try {
      expect(methodCalls.every(method => method === 'GET')).toBe(true)
      expect(await ledger.records()).toEqual([])
    } finally {
      network.mockRestore()
      await ctx.fiber.dispose()
      await rm(root, { recursive: true, force: true })
    }
  })
  let call = 0
  const invoke = (arguments_: Record<string, unknown>, signal = new AbortController().signal) =>
    executeToolFixture(ctx, { callId: ToolCallId('episode-inventory-' + String(++call)), name: 'jubian_storyboard',
      arguments: { method: 'list', script_id: scriptId, ...arguments_ }, signal })
  return { invoke, reads, maximum: () => maximum }
}

it('returns only requested complete episodes from the native multi-page inventory', async () => {
  const test = await fixture()
  const scoped = await test.invoke({ episode_ids: [45, 46] })
  expect(scoped.isError).toBe(false)
  expect(scoped.value).toEqual({ script_id: scriptId, complete: true, paid_requests: 0, episodes: [
    { episode_id: 45, total: 2, storyboards: [
      { storyboard_id: 701, script_id: scriptId, episode_id: 45, name: 'Not a numbered title' },
      { storyboard_id: 703, script_id: scriptId, episode_id: 45, name: 'EP05-P3' },
    ] },
    { episode_id: 46, total: 0, storyboards: [] },
  ] })
  expect(test.reads).toHaveLength(8)
  expect(test.maximum()).toBe(1)
  const plain = await test.invoke({ page_num: 1, page_size: 2 })
  expect(plain.value).toMatchObject({ storyboards: { total: 4, rows: [{ storyboard_id: 701 }, { storyboard_id: 702 }] } })
  expect(plain.value).not.toHaveProperty('complete')
  expect(test.reads).toHaveLength(9)
})

it.each([{ ids: [45, 45] }, { ids: [] }, { ids: [0] }, { ids: [4.5] }, { ids: Array.from({ length: 21 }, (_, index) => index + 1) }])(
  'rejects invalid or duplicate episode identities before any fetch: $ids', async ({ ids }) => {
    const test = await fixture()
    const result = await test.invoke({ episode_ids: ids })
    expect(result.isError).toBe(true)
    expect(test.reads).toHaveLength(0)
  })

it('rejects pagination or another method combined with the episode selector before making a request', async () => {
  const test = await fixture()
  expect((await test.invoke({ episode_ids: [45], page_num: 1 })).isError).toBe(true)
  expect((await test.invoke({ episode_ids: [45], method: 'get', storyboard_id: 701 })).isError).toBe(true)
  expect(test.reads).toHaveLength(0)
})

it.each(['display number', 'foreign row', 'foreign card', 'ambiguous number', 'changed number', 'missing card episode', 'foreign card episode',
  'duplicate page', 'totals change', 'contradictory catalogue page', 'contradictory page', 'incomplete page', 'added card', 'removed card',
  'same total replaced card', 'same total changed episode', 'network interruption', 'page limit'] as const)(
  'does not issue a complete inventory when evidence fails: %s', async (scenario) => {
    const test = await fixture((request) => {
      const { read, page, kind, reply } = request
      if (kind === 'episode') {
        if (scenario === 'foreign row' && page === 1) return { ...reply, rows: [{ ...episodes[0], scriptId: 70 }, episodes[1]] }
        if (scenario === 'contradictory catalogue page' && page === 1) return { ...reply, hasMore: false }
        if (scenario === 'ambiguous number' && page === 2) return { ...reply, rows: [{ ...episodes[2], episodeCount: 5 }] }
        if (scenario === 'changed number' && read === 3) return { ...reply, rows: [episodes[0], { ...episodes[1], episodeCount: 8 }] }
        return reply
      }
      if (scenario === 'network interruption' && read >= 2) throw new TypeError('Synthetic disconnected transport')
      if (scenario === 'foreign card' && read === 1) return { ...reply, rows: [{ ...boards[0], scriptId: 70 }, boards[1]] }
      if (scenario === 'foreign card episode' && read === 1) return { ...reply, rows: [{ ...boards[0], episodeId: 500 }, boards[1]] }
      if (scenario === 'missing card episode' && read === 1) {
        const { episodeId: _episode, ...unverified } = boards[0]
        return { ...reply, rows: [unverified, boards[1]] }
      }
      if (scenario === 'duplicate page' && page === 2) return { ...reply, rows: boards.slice(0, 2) }
      if (scenario === 'totals change' && read === 2) return { ...reply, total: 5 }
      if (scenario === 'contradictory page' && read === 1) return { ...reply, hasMore: false }
      if (scenario === 'incomplete page' && read === 2) return { ...reply, rows: [] }
      if (scenario === 'added card' && read >= 3) {
        return { rows: page === 3 ? [{ ...boards[0], id: 800 }] : reply.rows, total: 5, hasMore: page < 3 }
      }
      if (scenario === 'removed card' && read >= 3) return { ...reply, rows: page === 2 ? [boards[2]] : reply.rows, total: 3 }
      if (scenario === 'same total replaced card' && read === 3) return { ...reply, rows: [{ ...boards[0], id: 800 }, boards[1]] }
      if (scenario === 'same total changed episode' && read === 3) return { ...reply, rows: [{ ...boards[0], episodeId: 44 }, boards[1]] }
      return reply
    }, scenario === 'page limit' ? 1 : 8)
    const bad = await test.invoke({ episode_ids: [scenario === 'display number' ? 5 : 45] })
    expect(bad.isError).toBe(true)
    expect(bad.value ?? {}).not.toHaveProperty('complete')
    expect(test.maximum()).toBeLessThanOrEqual(1)
  })

it('rejects a parallel scan without queueing it and releases the slot after cancellation', async () => {
  const reached = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  const test = await fixture(async (request) => {
    if (request.kind === 'storyboard' && request.read === 1) {
      reached.resolve(undefined)
      await release.promise
    }
    return request.reply
  })
  const cancellation = new AbortController()
  const first = test.invoke({ episode_ids: [45] }, cancellation.signal)
  try {
    await Promise.race([reached.promise, first.then(() => { throw new Error('The scan ended before reading the storyboard page') })])
    const recordedReads = test.reads.length
    const parallel = await test.invoke({ episode_ids: [44] })
    expect(parallel.isError).toBe(true)
    expect(test.reads).toHaveLength(recordedReads)
    cancellation.abort(new Error('Synthetic user stop'))
  } finally {
    release.resolve(undefined)
    await first.catch(() => undefined)
  }
  const stopped = await first.catch(() => undefined)
  expect(stopped?.value ?? {}).not.toHaveProperty('complete')
  const later = await test.invoke({ episode_ids: [44] })
  expect(later.value).toMatchObject({ complete: true, episodes: [{ episode_id: 44 }] })
  expect(test.maximum()).toBe(1)
})
