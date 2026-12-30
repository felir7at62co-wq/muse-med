/** Native provider behavior with a typed console wire fixture; real Markdown parsing is covered by the console lane. */
import { Context } from '@deepseek-ai/cordis'
import SkillRegistry, { renderSkillContent } from '@deepseek-ai/dsh-skill'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as SkillFilesystem from '@deepseek-ai/dsh-skill-filesystem'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { agentCarrier, agentEvents } from '@deepseek-ai/dsh-agent'
import { SessionId } from '@deepseek-ai/dsh-session'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createScope } from '@deepseek-ai/dsh-scope'
import { expect, it, onTestFinished, vi } from 'vitest'
import { MuseConsoleClient, MuseConsoleError } from '../src/console.ts'
import type { MuseCallLabels } from '../src/call-labels.ts'
import { KnowledgeSkillsConfig, mountMuseKnowledgeSkills } from '../src/knowledge-skills.ts'
import { desktopKnowledge, taskId } from '../src/knowledge-desktop.ts'
import { KNOWLEDGE_TOOL, mountMuseKnowledgeTool } from '../src/knowledge-tool.ts'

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

async function setup(overrides: Partial<KnowledgeSkillsConfig> = {}) {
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

it('does not apply desktop priority to a Bot or a console directory', async () => {
  const { ctx, client, get } = await setup({ preferredMethods: [method.skill] })
  ctx.skills.register({ name: method.skill, description: 'Personal.', source: 'user-muse', content: 'Personal instructions.' })
  expect((await get())?.content).toBe('Personal instructions.')
  expect(client.calls.filter(row => row.name === 'knowledge.read')).toEqual([])
})

it('accepts exact preferred method names only and preserves ordinary ranks by default', () => {
  expect(KnowledgeSkillsConfig({ desktopMcp: true }).preferredMethods).toEqual([])
  for (const invalid of ['', '*', 'draft-*', 'Draft', 'draft--a', 'a'.repeat(201)]) {
    expect(() => KnowledgeSkillsConfig({ desktopMcp: true, preferredMethods: [invalid] })).toThrow()
  }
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

const release = 'e'.repeat(64)
const desktopMethod = { ...method, source: 'company-methods', path: 'methods/adaptation/SKILL.md' }
const reference = { source: desktopMethod.source, id: 'doc-writing-guide', target: 'references/guide.md',
  path: 'methods/adaptation/references/guide.md', sha256: 'b'.repeat(64) }
const digest = (text: string) => createHash('sha256').update(text).digest('hex')

/** Only the sign-in and MCP transport are synthetic. Inherited ability calls record any legacy fallback. */
class DesktopConsole extends ConsoleFixture {
  sessionPresent = true
  probes = 0
  searches: Record<string, unknown>[] = []
  reads: Record<string, unknown>[] = []
  readChanges: Record<string, unknown> = {}
  secondPage?: Record<string, unknown>
  searchPage?: Record<string, unknown>
  membership: boolean | MuseConsoleError = true
  validations = 0
  pageSize?: number
  corrupt: Record<string, unknown> = {}

  override async forDesktop(signal: AbortSignal): Promise<MuseConsoleClient> {
    signal.throwIfAborted()
    if (!this.sessionPresent) throw new MuseConsoleError('sign-in-required')
    return this
  }

  override sameLogin(other: MuseConsoleClient): boolean { return this === other }

  override async revalidateKnowledgeMember(): Promise<boolean> {
    this.validations++
    if (this.membership instanceof MuseConsoleError) throw this.membership
    return this.membership
  }

  override async hasDesktopKnowledge(): Promise<boolean> {
    this.probes++
    return true
  }

  override async knowledgeMcp(
    name: Parameters<MuseConsoleClient['knowledgeMcp']>[0], args: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    if (name === 'company_knowledge_search') {
      this.searches.push(args)
      if (this.searchPage && args.source === desktopMethod.source) return this.searchPage
      const first = args.doc_from === 0
      return {
        ...directory(first ? [{ ...desktopMethod, summary: this.summary }] : [], first && this.secondPage ? 1 : null).result,
        skillRelease: release, taskBound: this.reads.length > 0, ...first ? {} : this.secondPage,
      }
    }
    this.reads.push(args)
    const result = {
      audience: 'company', readOnly: true, more: null, skillRelease: release, taskBound: true,
      ...args.page === reference.id ? { ...reference, body: 'Linked writing guide.', linkedDocs: [] }
        : { ...desktopMethod, body: this.body, linkedDocs: [reference] },
      ...this.readChanges,
    }
    const start = Number(args.from ?? 0)
    const part = result.body.slice(start, this.pageSize ? start + this.pageSize : undefined)
    const end = start + part.length
    const more = end < result.body.length ? end : result.more
    const refs = result.linkedDocs.map(item => [item.target, item.id, item.source, item.path, item.sha256])
    return {
      ...result, body: part, more, bodyChars: result.body.length, bodySha256: digest(result.body),
      segmentSha256: digest(JSON.stringify([result.id, result.sha256, result.skillRelease, start, more, part, refs])),
      ...this.corrupt,
    }
  }
}

/** A direct desktop Session has no Bot label. Keep its real projection, provider and knowledge tool together. */
async function desktopSetup(overrides: Partial<typeof settings> = {}) {
  const ctx = new Context()
  const client = new DesktopConsole()
  onTestFinished(async () => { await ctx.fiber.dispose(); client.dispose() })
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(SkillRegistry)
  const desktop = desktopKnowledge(ctx, client)
  mountMuseKnowledgeSkills(ctx, client, KnowledgeSkillsConfig({ ...settings, ...overrides, desktopMcp: true }), desktop)
  mountMuseKnowledgeTool(ctx, client, desktop)
  const harness = await mountAgentLoopTestHarness(ctx)
  const agent = await harness.create(SessionId('desktop-writer'))
  const boundary: {
    start: number
    active: boolean
    from?: { id: string; start: number; providers?: string[] }
  } = { start: 0, active: false }
  ctx.on('skills/task-boundary', ({ scope, id }) => scope === agent && id === agent.id ? boundary : undefined)
  const run = <T>(action: () => Promise<T>) => ctx.agents.withInitiator(agent, action)
  const signal = new AbortController().signal
  const prepare = (step: number) => run(async () => agentEvents(ctx, agent).waterfall('agent/pre-step', {
    modelSelection: { provider: 'fixture', model: 'fixture' }, messages: [], turn: 1, step, signal,
  }, async () => ({ kind: 'enter' as const, messages: [] })))
  const list = () => run(() => ctx.skills.list({ scope: agent, signal }))
  const get = () => run(() => ctx.skills.get(method.skill, { scope: agent, signal }))
  const read = (page: string) => executeToolFixture(ctx, { agent, name: KNOWLEDGE_TOOL,
    callId: ToolCallId('read-reference'), signal, arguments: { do: 'read', page } })
  const problem = () => ctx.bail(agentCarrier(agent), 'skills/load-problem', { scope: agent, name: method.skill })
  const access = () => ctx.bail(agentCarrier(agent), 'skills/task-access', { scope: agent })
  return { ctx, agent, client, desktop, signal, prepare, list, get, read, boundary, problem, access }
}

it('reuses the desktop directory within a turn but reads every body and linked page against the same task', async () => {
  const { client, prepare, list, get, read } = await desktopSetup()
  await prepare(1)
  expect(await list()).toMatchObject([{ name: method.skill, source: 'company' }])
  expect(client.reads).toHaveLength(0)
  const skill = await get()
  if (!skill) throw new Error('Missing desktop instructions')
  const rendered = renderSkillContent(skill)
  expect(rendered).toContain(client.body)
  expect(rendered).toContain(`Release ${release}.`)
  expect(rendered).toContain(`${reference.target} → muse_kb(do="read", page="${reference.id}")`)
  await prepare(2)
  expect((await get())?.content).toBe(client.body)
  const page = rendered.match(/muse_kb\(do="read", page="([^"]+)"\)/u)?.[1]
  if (!page) throw new Error('Missing model-visible attachment')
  expect((await read(page)).value).toMatchObject({ state: 'done', result: { result: { body: 'Linked writing guide.' } } })
  expect(client.searches).toHaveLength(1)
  const task = client.searches[0]?.task_ref
  expect(task).toMatch(/^[a-f0-9]{64}$/u)
  const pinned = { task_ref: task, expected_release: release, from: 0 }
  const instructions = { ...pinned, page: method.id, expected_skill: method.skill, expected_sha256: method.sha256 }
  expect(client.reads).toEqual([instructions, instructions, { ...pinned, page, expected_sha256: reference.sha256 }])
  expect(client.calls).toHaveLength(0)
})

for (const field of ['skillRelease', 'docsSha256', 'catalogEpoch']) {
  it(`discards the first desktop directory page if the next page changes ${field}`, async () => {
    const { client, list } = await desktopSetup()
    client.secondPage = { [field]: 'c'.repeat(64) }
    expect(await list()).toEqual([])
    expect(client.searches).toHaveLength(2)
    expect(client.searches[1]).toMatchObject({ doc_from: 1, task_ref: client.searches[0]?.task_ref,
      expected_release: release, expected_docs_sha256: directory([]).result.docsSha256 })
    expect(client.reads).toHaveLength(0)
    expect(client.calls).toHaveLength(0)
  })
}

for (const [field, value] of [['skillRelease', 'c'.repeat(64)], ['sha256', 'd'.repeat(64)], ['taskBound', false]] as const) {
  it(`withholds a desktop skill with a mismatched ${field} and publishes no attachment`, async () => {
    const { client, desktop, agent, signal, get } = await desktopSetup()
    client.readChanges = { [field]: value }
    expect(await get()).toBeUndefined()
    expect(await desktop.reference(agent, reference.id, 0, signal)).toBeUndefined()
    expect(client.reads).toHaveLength(1)
    expect(client.calls).toHaveLength(0)
  })

  it(`refuses a linked page with a mismatched ${field} without retrying the legacy read`, async () => {
    const { client, get, read } = await desktopSetup()
    expect((await get())?.content).toBe(client.body)
    client.readChanges = { [field]: value }
    const result = await read(reference.id)
    expect(result.value).toMatchObject({ state: 'failed', code: field === 'sha256' ? 'invalid-response' : 'conflict' })
    expect(JSON.stringify(result.content)).not.toContain('Linked writing guide.')
    expect(client.reads).toHaveLength(2)
    expect(client.calls).toHaveLength(0)
  })
}

it('clears the desktop directory, transport and attachment grants on sign-out before another preparation', async () => {
  const { ctx, client, desktop, agent, signal, prepare, list, get } = await desktopSetup()
  await prepare(1)
  expect((await get())?.content).toBe(client.body)
  expect(client.probes).toBe(1)
  client.sessionPresent = false
  ctx.emit('muse-account/session-changed')
  expect(await desktop.reference(agent, reference.id, 0, signal)).toBeUndefined()
  expect(await list()).toEqual([])
  expect(await get()).toBeUndefined()
  client.sessionPresent = true
  client.summary = 'New sign-in method.'
  ctx.emit('muse-account/session-changed')
  await prepare(2)
  expect((await list())[0]?.description).toContain(client.summary)
  expect(client.probes).toBe(2)
  expect(client.reads).toHaveLength(1)
  expect(client.calls).toHaveLength(0)
})

it('uses the loader boundary and rejects stale references when the final active skill ends', async () => {
  const { boundary, client, get, prepare, read } = await desktopSetup()
  await prepare(1)
  expect((await get())?.content).toBe(client.body)
  boundary.active = true
  await prepare(2)
  expect(client.searches).toHaveLength(1)
  expect((await read(reference.id)).value).toMatchObject({ state: 'done' })
  boundary.active = false
  boundary.start = 18
  await prepare(3)
  expect(client.searches).toHaveLength(2)
  expect(client.searches[1]?.task_ref).not.toBe(client.searches[0]?.task_ref)
  expect((await read(reference.id)).value).toMatchObject({ state: 'failed', code: 'conflict' })
  expect(client.reads).toHaveLength(2)
  expect(client.calls).toHaveLength(0)
})

const retainedPage = {
  ...reference, id: 'doc-' + Buffer.from(reference.source + ':' + reference.path).toString('base64url'),
}
const previousRelease = 'a'.repeat(64)
const referenceSearch = { audience: 'company', sources: [{ unavailable: false }], docsNext: null,
  docs: [retainedPage], taskBound: true, skillRelease: previousRelease }

it('reconstructs a missing reference after restart with the retained task digest, even for nested pages', async () => {
  const { boundary, client, read } = await desktopSetup()
  boundary.active = true
  client.searchPage = referenceSearch
  client.readChanges = { ...retainedPage, skillRelease: previousRelease, body: 'Original version.', linkedDocs: [] }
  expect((await read(retainedPage.id)).value).toMatchObject({ state: 'done' })
  expect(client.searches).toHaveLength(1)
  const task = client.searches[0]?.task_ref
  expect(task).toMatch(/^[0-9a-f]{64}$/u)
  expect(client.searches[0]).toMatchObject({ q: retainedPage.path, source: retainedPage.source })
  expect(client.reads[0]).toMatchObject({ page: retainedPage.id, task_ref: task,
    expected_sha256: retainedPage.sha256, expected_release: previousRelease })
  expect((await read(retainedPage.id)).value).toMatchObject({ state: 'done' })
  expect(client.searches).toHaveLength(1)
  expect(client.reads).toHaveLength(2)
  expect(client.calls).toHaveLength(0)
})

for (const [reason, change] of [
  ['task missing', { taskBound: false }], ['no such file', { docs: [] }], ['changed path', { docs: [{ ...retainedPage, path: 'other' }] }],
  ['missing source', { sources: [{ unavailable: true }] }], ['repeating cursor', { docs: [], docsNext: 0 }],
] as const) {
  it('rejects a stale company attachment without an unversioned fallback: ' + reason, async () => {
    const { boundary, client, read } = await desktopSetup()
    boundary.active = true
    client.searchPage = { ...referenceSearch, ...change }
    expect((await read(retainedPage.id)).value).toMatchObject({ state: 'failed' })
    expect(client.reads).toHaveLength(0)
    expect(client.calls).toHaveLength(0)
  })
}

it('carries the original task only while an explicit continuation is pending and its account binding is confirmed', async () => {
  const { boundary, client, get, prepare } = await desktopSetup()
  boundary.from = { id: 'earlier-session', start: 7 }
  client.searchPage = { ...referenceSearch, skillRelease: release }
  await prepare(1)
  expect((await get())?.content).toBe(client.body)
  const source = client.searches[0]?.task_ref
  const task = client.searches[1]?.task_ref
  expect(source).toMatch(/^[0-9a-f]{64}$/u)
  expect(task).toMatch(/^[0-9a-f]{64}$/u)
  expect(task).not.toBe(source)
  expect(client.searches[1]).toMatchObject({ resume_from_task: source, task_ref: task })
  expect(client.reads[0]).toMatchObject({ resume_from_task: source, task_ref: task, expected_release: release })
  delete boundary.from
  boundary.active = true
  await prepare(2)
  expect((await get())?.content).toBe(client.body)
  expect(client.reads[1]?.task_ref).toBe(task)
  expect(client.reads[1]).not.toHaveProperty('resume_from_task')
  expect(client.calls).toHaveLength(0)
})

it('does not try to transfer a local-only task that lacks a prior company release', async () => {
  const { boundary, client, get, prepare } = await desktopSetup()
  boundary.from = { id: 'local-only-session', start: 0 }
  client.searchPage = { ...referenceSearch, skillRelease: release, taskBound: false }
  await prepare(1)
  expect((await get())?.content).toBe(client.body)
  expect(client.searches[1]).not.toHaveProperty('resume_from_task')
  expect(client.reads[0]).not.toHaveProperty('resume_from_task')
})

it('rechecks a warm directory before returning it again and drops it on revocation without a fresh search', async () => {
  const { client, prepare, list, get, problem } = await desktopSetup({ retryMs: 60_000 })
  await prepare(1)
  expect(await list()).toHaveLength(1)
  const before = client.validations
  client.membership = new MuseConsoleError('forbidden', 'untrusted upstream text')
  expect(await list()).toEqual([])
  expect(client.validations).toBeGreaterThan(before)
  expect(await get()).toBeUndefined()
  await prepare(2)
  expect(await list()).toEqual([])
  expect(client.searches).toHaveLength(1)
  expect(client.reads).toHaveLength(0)
  expect(problem()).toContain('权限')
  expect(problem()).not.toContain('upstream')
})

it('discards summaries from an older gateway that has no live member probe', async () => {
  const { client, list } = await desktopSetup()
  expect(await list()).toHaveLength(1)
  client.membership = false
  client.summary = 'Updated method'
  expect((await list())[0]?.description).toContain(client.summary)
  expect(client.searches).toHaveLength(2)
})

it('authorizes source choices with the original task and makes a logout invalidate the running choice', async () => {
  const { client, access, ctx, prepare, signal } = await desktopSetup()
  await prepare(1)
  const validate = access()
  if (!validate) throw new Error('Missing access hook')
  const from = { id: 'old', start: 28 }
  const before = client.searches.length
  expect(await validate({ ...from, providers: ['personal'] }, signal)).toBe(false)
  expect(client.searches).toHaveLength(before)
  client.searchPage = { ...referenceSearch, skillCatalog: true, taskBound: false }
  expect(await validate(from, signal)).toBe(false)
  client.searchPage = { ...referenceSearch, skillCatalog: true }
  expect(await validate(from, signal)).toBe(true)
  expect(await validate({ ...from, providers: ['company-knowledge'] }, signal)).toBe(true)
  expect(client.searches.at(-1)).toMatchObject({ task_ref: taskId(from.id, from.start), source: desktopMethod.source })
  ctx.emit('muse-account/session-changed')
  await expect(validate(from, signal)).rejects.toMatchObject({ code: 'sign-in-required' })
  expect(client.reads).toHaveLength(0)
})

it('never promotes an unbound transfer with a required previous company skill to the latest release', async () => {
  const { client, get, boundary, problem } = await desktopSetup()
  boundary.from = { id: 'origin', start: 2, providers: ['company-knowledge'] }
  client.searchPage = { ...referenceSearch, taskBound: false }
  expect(await get()).toBeUndefined()
  expect(problem()).toContain('原任务')
  expect(client.searches).toHaveLength(1)
  expect(client.reads).toHaveLength(0)
})

it('verifies every page and the full desktop body before publishing a single attachment', async () => {
  const { client, get, read, problem } = await desktopSetup()
  client.pageSize = 12
  client.body = '一段正文接续到下一页，先核实完整的文字和全部附件。'
  expect((await get())?.content).toBe(client.body)
  expect(client.reads.map(call => call.from)).toEqual([0, 12, 24])
  delete client.pageSize
  expect((await read(reference.id)).value).toMatchObject({ state: 'done' })
  expect(problem()).toBeUndefined()
})

for (const [field, value] of [
  ['body', 'changed'], ['linkedDocs', []], ['bodyChars', 0],
  ['segmentSha256', '0'.repeat(64)], ['bodySha256', 'a'.repeat(64)],
] as const) {
  it('rejects a wire substitution in ' + field + ' and gives a safe explanation', async () => {
    const { client, get, problem, desktop, agent, signal } = await desktopSetup()
    client.corrupt = { [field]: value }
    expect(await get()).toBeUndefined()
    expect(problem()).toContain('校验')
    expect(await desktop.reference(agent, reference.id, 0, signal)).toBeUndefined()
    client.corrupt = {}
    expect((await get())?.content).toBe(client.body)
    expect(problem()).toBeUndefined()
  })
}

it('reports the text and page ceilings separately without loading a prefix', async () => {
  const { client, get, problem } = await desktopSetup({ maxChars: 512, maxPages: 1 })
  client.body = '字'.repeat(513)
  expect(await get()).toBeUndefined()
  expect(problem()).toContain('长度')
  client.body = '分页'.repeat(100)
  client.pageSize = 128
  expect(await get()).toBeUndefined()
  expect(problem()).toContain('分页')
})
