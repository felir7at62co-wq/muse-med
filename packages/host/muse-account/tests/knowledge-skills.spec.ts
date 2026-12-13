/** Native provider behavior with a typed console wire fixture; real Markdown parsing is covered by the console lane. */
import { Context } from '@deepseek-ai/cordis'
import SkillRegistry from '@deepseek-ai/dsh-skill'
import * as SkillFilesystem from '@deepseek-ai/dsh-skill-filesystem'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { agentEvents } from '@deepseek-ai/dsh-agent'
import { SessionId } from '@deepseek-ai/dsh-session'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createScope } from '@deepseek-ai/dsh-scope'
import { expect, it, onTestFinished, vi } from 'vitest'
import { MuseConsoleClient, MuseConsoleError } from '../src/console.ts'
import type { MuseCallLabels } from '../src/call-labels.ts'
import { KnowledgeSkillsConfig, mountMuseKnowledgeSkills } from '../src/knowledge-skills.ts'

const settings = { rank: 550, maxPages: 20, maxChars: 20_000, requestTimeoutMs: 1000, retryMs: 0 }
const method = { id: 'doc-fixture', title: 'Adaptation', source: 'company', path: 'methods/adapt.md',
  summary: 'Use when adapting an existing screenplay.', skill: 'company-screenplay-adaptation', sha256: '1'.repeat(64), updated: '2026-12-12' }
const directory = (docs: readonly object[], docsNext: number | null = null, unavailable = false, docsSha256 = 'a'.repeat(64)) => ({
  version: 2, do: 'knowledge.list', result: { audience: 'company', skillCatalog: true, docs, docsNext, docsSha256, sources: [{ unavailable }] },
})
const body = (text: string, more: number | null = null, revision = method.sha256) => ({
  version: 2, do: 'knowledge.read', result: { ...method, sha256: revision, audience: 'company', body: text, more },
})

class ConsoleFixture extends MuseConsoleClient {
  body = 'Revision one instructions.'
  hash = '1'.repeat(64)
  summary = 'Use when adapting an existing screenplay.'
  visible = true
  held = false
  fail = false
  narrowed = true
  more: number | null = null
  calls: { name: string; args: Record<string, unknown>; actor: string | undefined }[] = []
  pauseRead = false
  pauseList = false
  reply?: (name: string, args: Record<string, unknown>) => unknown
  readonly entered = Promise.withResolvers<undefined>()

  constructor() { super({ baseUrl: 'https://unused.invalid', sessionFile: '/unused', consolePath: '/console', requestTimeoutMs: 1000 }) }
  override async ability(name: string, args: Record<string, unknown>, labels: MuseCallLabels = {}, signal?: AbortSignal): Promise<unknown> {
    signal?.throwIfAborted()
    this.calls.push({ name, args, actor: labels.bot?.id })
    if (this.fail) throw new MuseConsoleError('unavailable')
    if ((this.pauseRead && name === 'knowledge.read' || this.pauseList && name === 'knowledge.list') && signal !== undefined) {
      this.entered.resolve(undefined)
      await new Promise<void>((_resolve, reject) => {
        signal.addEventListener('abort', () => {
          const reason: unknown = signal.reason
          reject(reason instanceof Error ? reason : new Error('Fixture read aborted', { cause: reason }))
        }, { once: true })
      })
    }
    if (this.reply !== undefined) return this.reply(name, args)
    const page = { ...method, summary: this.summary, sha256: this.hash }
    if (name === 'knowledge.list') return { version: 2, do: name, result: {
      ...this.narrowed ? { audience: 'company' } : {}, skillCatalog: true,
      docs: this.visible && !this.held ? [page] : [], docsNext: null, docsSha256: this.hash, sources: [{ unavailable: false }],
    } }
    if (!this.visible) throw new MuseConsoleError('not-found')
    return { version: 2, do: name, result: {
      ...page, ...this.narrowed ? { audience: 'company' } : {}, body: this.held ? null : this.body, more: this.more,
    } }
  }
}

async function setup(overrides: Partial<typeof settings> = {}) {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(SkillRegistry)
  ctx.provide('museCallLabels', { bot: (id: string) => ({ id, name: id }) })
  const client = new ConsoleFixture()
  onTestFinished(() => { client.dispose() })
  const fiber = ctx.plugin({ inject: ['skills', 'agents'], apply: (scope: Context) => {
    mountMuseKnowledgeSkills(scope, client, KnowledgeSkillsConfig({ ...settings, ...overrides }))
  } })
  await fiber.await()
  const harness = await mountAgentLoopTestHarness(ctx)
  const agent = await harness.create(SessionId('knowledge-writer'))
  const run = <T>(action: () => Promise<T>) => ctx.agents.withInitiator(agent, action)
  const list = () => run(() => ctx.skills.list({ scope: agent }))
  const get = () => run(() => ctx.skills.get('company-screenplay-adaptation', { scope: agent }))
  const prepare = () => run(async () => agentEvents(ctx, agent).waterfall('agent/pre-step', {
    modelSelection: { provider: 'fixture', model: 'fixture' }, messages: [], turn: 1, step: 1,
    signal: new AbortController().signal,
  }, async () => ({ kind: 'enter' as const, messages: [] })))
  return { ctx, client, fiber, agent, list, get, prepare, harness }
}

it('discovers summaries without reading bodies, then loads the current full body through the same console', async () => {
  const { client, list, get } = await setup()
  const entries = await list()
  expect(entries.map(row => row.name)).toEqual(['company-screenplay-adaptation'])
  expect(entries[0]?.description).toContain('adapting an existing screenplay')
  expect(client.calls.map(row => row.name)).toEqual(['knowledge.list'])
  expect((await get())?.content).toBe(client.body)
  expect((await get())?.resourceBase).toEqual({ kind: 'opaque',
    description: `Company knowledge page doc-fixture; SHA-256 ${client.hash}. Read related pages with muse_kb.` })
  for (const call of client.calls) expect(call.args.audience).toBe('company')
  expect(client.calls.at(-1)?.actor).toBe('knowledge-writer')
})

it('refreshes directory versions at preparation and reads updated bodies without a client-side body cache', async () => {
  const { client, list, get, prepare } = await setup()
  const original = (await list())[0]?.description
  client.body = 'Revision two instructions.'
  client.hash = '2'.repeat(64)
  expect((await prepare()).kind).toBe('enter')
  expect((await list())[0]?.description).not.toBe(original)
  expect((await list())[0]?.description).toContain('222222222222')
  client.summary = 'Updated professional judgment.'
  await prepare()
  expect((await list())[0]?.description).toContain('Updated professional judgment')
  expect((await get())?.content).toBe('Revision two instructions.')
  expect((await get())?.resourceBase?.kind).toBe('opaque')
})

it('withdraws unavailable methods without blocking ordinary preparation and rediscovers them after recovery', async () => {
  const { client, list, prepare } = await setup()
  await list()
  client.fail = true
  expect((await prepare()).kind).toBe('enter')
  expect(await list()).toEqual([])
  client.fail = false
  expect((await prepare()).kind).toBe('enter')
  expect(await list()).toHaveLength(1)
})

it('refuses a missing company confirmation, revoked access, held body or incomplete pagination', async () => {
  const { client, list, get, prepare } = await setup()
  await list()
  client.narrowed = false
  expect(await get()).toBeUndefined()
  expect((await prepare()).kind).toBe('enter')
  expect(await list()).toEqual([])
  client.narrowed = true
  client.visible = true
  await prepare()
  await list()
  client.held = true
  expect(await get()).toBeUndefined()
  client.held = false
  client.more = 100
  expect(await get()).toBeUndefined()
  client.more = null
  client.visible = false
  expect(await get()).toBeUndefined()
})

it('collects every directory page and assembles one complete body at a consistent version', async () => {
  const { client, list, get } = await setup()
  client.reply = (name, args) => name === 'knowledge.list'
    ? args.doc_from === 0 ? directory([], 1) : directory([method])
    : args.from === 0 ? body('First ', 6) : body('second.')
  expect(await list()).toHaveLength(1)
  expect((await get())?.content).toBe('First second.')
  expect(client.calls.filter(call => call.name === 'knowledge.list').map(call => call.args.doc_from)).toEqual([0, 1])
  expect(client.calls.filter(call => call.name === 'knowledge.read').map(call => call.args.from)).toEqual([0, 6])
})

it('discards all earlier directory summaries when a continuation belongs to another catalog version', async () => {
  const { client, list } = await setup()
  client.reply = (_name, args) => args.doc_from === 0
    ? directory([method], 1)
    : directory([{ ...method, id: 'doc-other', skill: 'company-other' }], null, false, 'b'.repeat(64))
  expect(await list()).toEqual([])
  expect(client.calls).toHaveLength(2)
  expect(client.calls.some(call => call.name === 'knowledge.read')).toBe(false)
})

it('withdraws a second writer\'s cached summaries after another writer already discarded a changed directory', async () => {
  const { ctx, client, list, prepare, harness } = await setup()
  await list()
  const changed = (_name: string, args: Record<string, unknown>) => args.doc_from === 0
    ? directory([method], 1) : directory([], null, false, 'b'.repeat(64))
  client.reply = changed
  await prepare()
  delete client.reply
  const other = await harness.create(SessionId('knowledge-other-writer'))
  const run = <T>(action: () => Promise<T>) => ctx.agents.withInitiator(other, action)
  expect(await run(() => ctx.skills.list({ scope: other }))).toHaveLength(1)
  client.reply = changed
  await run(async () => agentEvents(ctx, other).waterfall('agent/pre-step', {
    modelSelection: { provider: 'fixture', model: 'fixture' }, messages: [], turn: 1, step: 1,
    signal: new AbortController().signal,
  }, async () => ({ kind: 'enter' as const, messages: [] })))
  expect(await run(() => ctx.skills.list({ scope: other }))).toEqual([])
})

for (const at of [0, 1]) it(`omits a directory with an unversioned page at offset ${at}`, async () => {
  const { client, list } = await setup()
  client.reply = (_name, args) => {
    const response = args.doc_from === 0 ? directory([method], 1) : directory([])
    return args.doc_from === at ? { ...response, result: { ...response.result, docsSha256: undefined } } : response
  }
  expect(await list()).toEqual([])
  expect(client.calls).toHaveLength(at + 1)
})

it('omits a one-page directory with an invalid version', async () => {
  const { client, list } = await setup()
  client.reply = () => directory([method], null, false, 'invalid')
  expect(await list()).toEqual([])
})

it('does not advertise an ambiguous, unavailable or unfinished directory', async () => {
  const { client, list, prepare } = await setup({ maxPages: 1 })
  for (const result of [directory([method, method]), directory([method], null, true), directory([], 0), directory([], 1)]) {
    client.reply = () => result
    await prepare()
    expect(await list()).toEqual([])
  }
  expect(client.calls.some(call => call.name === 'knowledge.read')).toBe(false)
})

it('refuses changed identity or version, empty bodies and reads that exceed configured bounds', async () => {
  const { client, list, get } = await setup({ maxPages: 2, maxChars: 512 })
  await list()
  const changedId = body('changed')
  changedId.result.id = 'another-page'
  const changedMarker = body('changed')
  changedMarker.result.skill = 'company-novel-to-script'
  for (const result of [changedId, changedMarker, body(' '), body('x'.repeat(513)), body('', 0)]) {
    client.reply = name => name === 'knowledge.list' ? directory([method]) : result
    expect(await get()).toBeUndefined()
  }
  client.reply = (name, args) => name === 'knowledge.list' ? directory([method])
    : args.from === 0 ? body('first', 5) : body('second', null, '2'.repeat(64))
  expect(await get()).toBeUndefined()
  client.reply = (name, args) => name === 'knowledge.list' ? directory([method]) : body('x', Number(args.from) + 1)
  expect(await get()).toBeUndefined()
})

it('bounds unavailable-source retries and retries on the next preparation after the cooldown', async () => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(1000)
  onTestFinished(() => { now.mockRestore() })
  const { client, list, prepare } = await setup({ retryMs: 1000 })
  client.fail = true
  expect(await list()).toEqual([])
  client.fail = false
  await prepare()
  expect(client.calls).toHaveLength(1)
  now.mockReturnValue(2001)
  await prepare()
  expect(await list()).toHaveLength(1)
})

it('times out an optional directory without blocking preparation or returning partial instructions', async () => {
  const { client, list, get, prepare } = await setup({ requestTimeoutMs: 100 })
  client.pauseList = true
  expect((await prepare()).kind).toBe('enter')
  client.pauseList = false
  await list()
  client.pauseRead = true
  expect(await get()).toBeUndefined()
})

it('preserves caller cancellation during directory discovery', async () => {
  const { ctx, client, agent } = await setup()
  client.pauseList = true
  const controller = new AbortController(), reason = new Error('writer cancelled discovery')
  const pending = ctx.agents.withInitiator(agent, () => ctx.skills.list({ scope: agent, signal: controller.signal }))
  const rejected = expect(pending).rejects.toBe(reason)
  await client.entered.promise
  controller.abort(reason)
  await rejected
})

it('preserves an existing personal same-name contribution and never reads its company counterpart', async () => {
  const { ctx, client, list, get } = await setup()
  ctx.skills.register({ name: 'company-screenplay-adaptation', description: 'Personal approach.',
    source: 'user-muse', content: 'My own method.' })
  expect((await list())[0]?.source).toBe('user-muse')
  expect((await get())?.content).toBe('My own method.')
  expect(client.calls.filter(row => row.name === 'knowledge.read')).toEqual([])
})

it('keeps a real personal filesystem skill ahead of the company source without changing its file', async () => {
  const home = mkdtempSync(join(tmpdir(), 'knowledge-personal-'))
  onTestFinished(() => { rmSync(home, { recursive: true, force: true }) })
  const { ctx, client, list, get } = await setup()
  const directory = join(home, 'skills/company-screenplay-adaptation')
  mkdirSync(directory, { recursive: true })
  const path = join(directory, 'SKILL.md')
  const original = '---\nname: company-screenplay-adaptation\ndescription: Personal approach.\n---\nMy local method.\n'
  writeFileSync(path, original)
  await ctx.plugin(SkillFilesystem, { includeDefaultRoots: true, includeProjectRoots: false, watch: false,
    agentsHome: home, museHome: join(home, 'empty-muse'), dshHome: join(home, 'empty-dsh'),
    bundledSkillDir: join(home, 'empty-bundled') })
  expect((await list())[0]?.source).toBe('user-agents')
  expect((await get())?.content).toBe('My local method.')
  expect(readFileSync(path, 'utf8')).toBe(original)
  expect(client.calls.filter(row => row.name === 'knowledge.read')).toEqual([])
})

it('attributes independent writers separately while keeping every read company-only', async () => {
  const { ctx, client, harness, get } = await setup()
  await get()
  const child = await harness.create(SessionId('knowledge-child'))
  await ctx.agents.withInitiator(child, () => ctx.skills.get('company-screenplay-adaptation', { scope: child }))
  expect(client.calls.filter(row => row.name === 'knowledge.read').map(row => row.actor)).toEqual([
    'knowledge-writer', 'knowledge-child',
  ])
  for (const call of client.calls) expect(call.args.audience).toBe('company')
})

it('keeps browsing without an active writer company-only and does not invent a Bot identity', async () => {
  const { ctx, client } = await setup()
  expect(await ctx.skills.list()).toHaveLength(1)
  expect((await ctx.skills.get(method.skill))?.content).toBe(client.body)
  for (const call of client.calls) {
    expect(call.actor).toBeUndefined()
    expect(call.args.audience).toBe('company')
  }
})

it('unloading removes the source and cancels a pending read before it can return instructions', async () => {
  const { ctx, client, fiber, get } = await setup()
  client.pauseRead = true
  const pending = get()
  const rejected = expect(pending).rejects.toThrow('disposed')
  await client.entered.promise
  await fiber.dispose()
  await rejected
  expect(await ctx.skills.list()).toEqual([])
})

it('does not allow the company source to register in a nearer scope or take personal filesystem priority', async () => {
  const { ctx, client } = await setup()
  const scope = createScope(ctx, {})
  onTestFinished(() => scope.dispose())
  expect(() => { mountMuseKnowledgeSkills(scope.ctx, client, KnowledgeSkillsConfig(settings)) }).toThrow('global account scope')
  expect(() => KnowledgeSkillsConfig({ ...settings, rank: 500 })).toThrow()
})


it('rejects a complete body whose first version differs from the advertised native directory', async () => {
  const { client, list, get } = await setup()
  await list()
  client.reply = name => name === 'knowledge.list' ? directory([method]) : body('Unadvertised revision.', null, '2'.repeat(64))
  expect(await get()).toBeUndefined()
})
