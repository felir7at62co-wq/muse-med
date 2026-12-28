/** Native task selection, desktop request history and compaction with synthetic login, gateway and model. */
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createUserMessage, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import Skills from '@deepseek-ai/dsh-skill'
import * as SkillFilesystem from '@deepseek-ai/dsh-skill-filesystem'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { expect, it, onTestFinished } from 'vitest'
import { installTaskSkillHistory } from '../../../../apps/desktop-host/src/task-skill-history.ts'
import BasicCompaction from '../../../compaction/compaction-basic/src/index.ts'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import TokenMeter from '../../../llm/token-meter/src/index.ts'
import * as ToolSkill from '../../../skill/tool-skill/src/index.ts'
import { MuseConsoleClient } from '../src/console.ts'
import { desktopKnowledge } from '../src/knowledge-desktop.ts'
import { KnowledgeSkillsConfig, mountMuseKnowledgeSkills } from '../src/knowledge-skills.ts'
import { mountMuseKnowledgeTool } from '../src/knowledge-tool.ts'
import { writeMuseSession } from '../src/session.ts'

const sha = (text: string) => createHash('sha256').update(text).digest('hex')
const source = 'company-methods'
const pageId = (path: string) => 'doc-' + Buffer.from(source + ':' + path).toString('base64url')
const names = ['draft-a', 'draft-b', 'draft-c']
const edition = sha('edition')
const extra = 'methods/draft-a/references/rule.md'
const link = { id: pageId(extra), source, path: extra, target: 'references/rule.md', sha256: sha('reference') }
const attachment = 'Reference for the active task.'
const fallback = 'Separate local instructions.'
const textOf = (name: string, version = edition) => 'Method ' + name + ' ' + version.slice(0, 8) + ' ' + '章'.repeat(4096)
const done = () => textResponse('Ready.')

async function setup(script: Array<StreamChunk[] | (() => StreamChunk[])>, requireSkill = true, preferredMethods: string[] = []) {
  const home = await mkdtemp(join(tmpdir(), 'knowledge-skill-task-'))
  const baseUrl = 'https://fixture.invalid'
  const sessionFile = join(home, 'session.json')
  const login = (letter: string) => writeMuseSession(sessionFile, { baseUrl, username: 'fixture', cookie: '__Host-muse=' + letter.repeat(43) })
  const ctx = new Context()
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    await rm(home, { recursive: true, force: true })
  })
  await login('A')
  const state = { member: true, method: true, reference: true, linked: false, shared: false, current: edition,
    binding: true, boundField: true, releaseField: true, stamp: true, source }
  const calls = { reads: 0, searches: 0, member: 0, bytes: 0, attachments: 0, legacy: 0, runs: 0 }
  const bound = new Map<string, string>()
  const fetcher: typeof fetch = async (url, init) => {
    const headers = { 'x-muse-desktop-knowledge': '1', ...state.stamp ? { 'x-muse-knowledge-epoch': sha(state.current) } : {} }
    if (!(url instanceof URL) || url.href !== baseUrl + '/api/muse/desktop/knowledge/mcp') {
      calls.legacy++
      return new Response(null, { status: 404 })
    }
    if (init?.method === 'HEAD') {
      if (new Headers(init.headers).has('x-muse-knowledge-revalidate')) calls.member++
      return new Response(null, { status: state.member ? 204 : 403, headers })
    }
    if (typeof init?.body !== 'string') throw new Error('Expected an MCP request')
    const { id, params } = JSON.parse(init.body) as {
      id: string
      params: { name: string; arguments: { task_ref: string; page?: string; expected_release?: string; skills?: boolean } }
    }
    const args = params.arguments
    const release = bound.get(args.task_ref) ?? state.current
    const response = (value: object) => Response.json({
      jsonrpc: '2.0', id, result: { resultType: 'complete', structuredContent: { audience: 'company', ...value } },
    }, { headers })
    if (!state.member) return new Response(null, { status: 403, headers })
    if (args.expected_release && args.expected_release !== release) return new Response(null, { status: 409, headers })
    const methods = names.filter(name => state.method || name !== 'draft-a').map((skill) => {
      const path = 'methods/' + skill + '/SKILL.md'
      return { id: pageId(path), skill, source: state.source, path, summary: 'Apply ' + skill, title: skill, updated: null, sha256: sha(skill + release) }
    })
    if (params.name === 'company_knowledge_search') {
      calls.searches++
      const docs = args.skills || !state.reference ? methods : [...methods, link]
      return response({ ...state.releaseField ? { skillRelease: release } : {},
        catalogEpoch: headers['x-muse-knowledge-epoch'], skillCatalog: args.skills,
        ...state.boundField ? { taskBound: state.binding && bound.has(args.task_ref) } : {},
        docs, docsNext: null, docsSha256: sha(JSON.stringify(docs)), sources: [{ unavailable: false }] })
    }
    const method = methods.find(item => item.id === args.page)
    const item = method ?? (args.page === link.id && state.reference ? link : undefined)
    if (args.page === link.id) calls.attachments++
    const linkedDocs = method?.skill === 'draft-a' && state.linked || method?.skill === 'draft-b' && state.shared ? [link] : []
    if (!item || linkedDocs.length && !state.reference) return new Response(null, { status: 404, headers })
    const body = method ? textOf(method.skill, release) : attachment
    if (method) {
      calls.reads++
      calls.bytes += Buffer.byteLength(body)
    }
    bound.set(args.task_ref, release)
    const links = linkedDocs.map(entry => [entry.target, entry.id, entry.source, entry.path, entry.sha256])
    const segmentSha256 = sha(JSON.stringify([item.id, item.sha256, release, 0, null, body, links]))
    return response({ ...item, readOnly: true, skillRelease: release, taskBound: true, linkedDocs, body, more: null,
      bodyChars: body.length, bodySha256: sha(body), segmentSha256 })
  }
  const client = new MuseConsoleClient({ baseUrl, sessionFile, consolePath: '/console', requestTimeoutMs: 30_000, fetcher })
  onTestFinished(() => { client.dispose() })
  await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
  const harness = await mountAgentLoopTestHarness(ctx)
  await ctx.plugin(TokenMeter)
  await ctx.plugin(BasicCompaction, { auto: false, summarizationProvider: 'summary', summarizationModel: 'summary' })
  await ctx.plugin(Skills)
  ctx.skills.register({ name: 'draft-a', source: 'bundled', description: 'Local draft guidance.', content: fallback, bundledFallback: true })
  const desktop = desktopKnowledge(ctx, client)
  mountMuseKnowledgeSkills(ctx, client, KnowledgeSkillsConfig({ desktopMcp: true, preferredMethods }), desktop)
  mountMuseKnowledgeTool(ctx, client, desktop)
  await installTaskSkillHistory(ctx)
  ctx.tools.register(defineTool({
    name: 'draft_apply', description: 'Apply draft changes.', parameters: {},
    output: { schema: { type: 'string' }, render: (_args, text) => [{ type: 'text', text }] },
    async execute() { calls.runs++; return 'Applied.' },
  }))
  await ctx.plugin(ToolSkill, { taskSkills: ['*'], taskSkillLimit: 8, taskSkillMaxChars: 24_576,
    toolSkills: requireSkill ? [{ tools: ['draft_apply'], skill: 'draft-a' }] : [] }).await()
  const adapter = new MockAdapter(script)
  ctx.llm.registerAdapter(['mock'], adapter)
  ctx.llm.registerAdapter(['summary'], new MockAdapter([done(), done()]))
  const agent = await harness.create(SessionId('draft-test'), { provider: 'mock', model: 'mock' }, { cwd: home })
  const turn = async (text = 'Continue.') => {
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await agent.whenIdle()
    expect(agent.session.snapshotEvents().at(-1)).toMatchObject({ type: 'turn/end', data: { reason: { kind: 'completed' } } })
    const request = adapter.requests.at(-1)
    if (!request) throw new Error('Missing model request')
    expect(calls.legacy).toBe(0)
    return request.messages.flatMap(message => message.content).flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
  }
  return { ctx, agent, state, calls, turn, bound, login, adapter, home }
}

it('prefers only configured desktop releases to same-name project methods in both loading paths', async () => {
  const { ctx, state, calls, turn, home } = await setup([
    toolCallResponse('load', 'skill', { name: 'draft-a' }), done(),
  ], false, ['draft-a', 'draft-b'])
  state.linked = true
  const project = join(home, '.muse/skills')
  const originals = new Map<string, string>()
  for (const name of names) {
    const folder = join(project, name)
    await mkdir(folder, { recursive: true })
    const path = join(folder, 'SKILL.md')
    const original = `---\nname: ${name}\ndescription: Project ${name}.\n---\nProject instructions for ${name}.\n`
    originals.set(path, original)
    await writeFile(path, original)
  }
  await ctx.plugin(SkillFilesystem, { includeDefaultRoots: false, includeProjectRoots: true, watch: false,
    bundledSkillDir: join(home, 'empty-bundled') }).await()
  const text = await turn('/draft-b /draft-c')
  for (const name of ['draft-a', 'draft-b']) {
    expect(text.includes(textOf(name))).toBe(true)
    expect(text.includes('Project instructions for ' + name)).toBe(false)
  }
  expect(text).toContain('Release ' + edition)
  expect(text).toContain(link.id)
  expect(text).toContain('[来源 project-muse，非公司版] Project draft-c.')
  expect(text).toContain('Project instructions for draft-c.')
  expect(text.includes(textOf('draft-c'))).toBe(false)
  expect(calls.attachments).toBe(0)
  for (const [path, original] of originals) expect(await readFile(path, 'utf8')).toBe(original)
})

it('leaves a scoped, user-only choice ahead of a preferred global method', async () => {
  const { agent, turn, calls } = await setup([done()], false, ['draft-a'])
  await agent.ctx.plugin({ inject: ['skills'], apply(ctx: Context) {
    ctx.skills.register({ name: 'draft-a', source: 'custom', description: 'Only by request.',
      content: 'Selected local method.', invocation: { modelInvocable: false, userInvocable: true } })
  } }).await()
  const text = await turn('/draft-a')
  expect(text).toContain('Selected local method.')
  expect(text).not.toContain('Only by request.')
  expect(calls.reads).toBe(0)
})

it.each(['offline', 'other source'] as const)('labels a preferred local alternative on first discovery (%s)', async (failure) => {
  const { ctx, state, calls, turn } = await setup([done()], false, ['draft-a'])
  ctx.skills.register({ name: 'other', source: 'bundled', description: 'Ordinary work.', content: 'Independent work.' })
  if (failure === 'offline') state.member = false
  else state.source = 'another-directory'
  const text = await turn('/draft-a /other')
  expect(text).toContain('[来源 bundled，非公司版] Local draft guidance.')
  expect(text).not.toContain('[来源 bundled，非公司版] Ordinary work.')
  expect(text).toContain(fallback)
  expect(text).toContain('Independent work.')
  expect(calls.reads).toBe(0)
})

it('keeps a revoked preferred method separate from an unrelated new task using the local copy', async () => {
  const { state, calls, turn } = await setup([
    done(), toolCallResponse('substitute', 'skill', { name: 'draft-a' }), done(),
    toolCallResponse('switch', 'select_skill_task', { action: 'new', task: 'B', previous: 'A' }),
    toolCallResponse('local', 'skill', { name: 'draft-a' }), done(),
  ], false, ['draft-a'])
  expect((await turn('/draft-a')).includes(textOf('draft-a'))).toBe(true)
  state.member = false
  const held = await turn('/draft-a')
  expect(held.includes(textOf('draft-a'))).toBe(false)
  expect(held).not.toContain(fallback)
  expect(held).toContain('previously loaded version')
  const fresh = await turn()
  expect(fresh).toContain('[来源 bundled，非公司版]')
  expect(fresh).toContain(fallback)
  expect(calls.reads).toBe(1)
})

it.each(['boundField', 'releaseField'] as const)('labels the local source when the first directory omits %s', async (key) => {
  const { state, turn, calls, ctx } = await setup([done()])
  ctx.skills.register({ name: 'other', source: 'bundled', description: 'Ordinary work.', content: 'Other.' })
  state[key] = false
  const text = await turn('/draft-a')
  expect(text.includes('[来源 bundled，非公司版]')).toBe(true)
  expect(text.includes('[来源 bundled，非公司版] Ordinary work.')).toBe(false)
  expect(text.includes(fallback)).toBe(true)
  expect(text.includes('公司版本 ')).toBe(false)
  expect(calls.reads).toBe(0)
})

it('refuses a different source between displaying the first catalog and the first exact load', async () => {
  const script: Array<StreamChunk[] | (() => StreamChunk[])> = []
  const { state, turn, calls } = await setup(script, false)
  script.push(() => {
    state.member = false
    return toolCallResponse('select', 'skill', { name: 'draft-a' })
  }, done())
  const text = await turn()
  expect(text.includes(fallback)).toBe(false)
  expect(text.includes('公司版本 ')).toBe(true)
  expect(text.includes('[来源 bundled，非公司版]')).toBe(true)
  expect(calls.reads).toBe(0)
})

it('allows a local source selected from a catalog that already names it', async () => {
  const { state, turn, calls } = await setup([toolCallResponse('select', 'skill', { name: 'draft-a' }), done()], false)
  state.boundField = false
  const text = await turn()
  expect(text.includes(fallback)).toBe(true)
  expect(text.includes('[来源 bundled，非公司版]')).toBe(true)
  expect(calls.reads).toBe(0)
})

it('identifies a winning personal skill and leaves unrelated local names alone', async () => {
  const { ctx, turn, calls } = await setup([done()])
  ctx.skills.register({ name: 'draft-b', source: 'user-muse', description: 'Personal method.', content: 'Personal draft.' })
  ctx.skills.register({ name: 'other', source: 'bundled', description: 'Other method.', content: 'Other draft.' })
  const text = await turn('/draft-b')
  expect(text.includes('[来源 user-muse，非公司版] Personal method.')).toBe(true)
  expect(text.includes('Personal draft.')).toBe(true)
  expect(text.includes('[来源 bundled')).toBe(false)
  expect(calls.reads).toBe(0)
})

it('reads the complete method again when the gateway does not stamp visibility', async () => {
  const { state, turn, calls } = await setup([done(), done()])
  state.stamp = false
  await turn('/draft-a')
  expect((await turn()).split(textOf('draft-a'))).toHaveLength(2)
  expect(calls.reads).toBe(2)
})

it('rechecks page visibility between model steps that share one turn and membership epoch', async () => {
  const script: Array<StreamChunk[] | (() => StreamChunk[])> = []
  const { state, turn, calls } = await setup(script)
  script.push(() => {
    state.method = false
    return toolCallResponse('lookup', 'select_skill_task', { action: 'list' })
  }, toolCallResponse('run', 'draft_apply', {}), done())
  const text = await turn('/draft-a')
  expect(text.includes(textOf('draft-a'))).toBe(false)
  expect(text.includes('draft_apply has not run')).toBe(true)
  expect(calls).toMatchObject({ searches: 3, reads: 1, runs: 0 })
})

it.each([
  { required: true, selected: true },
  { required: false, selected: true },
  { required: false, selected: false },
])('checks login between admission and execution (required=$required, selected=$selected)', async ({ required, selected }) => {
  const script: Array<StreamChunk[] | (() => StreamChunk[])> = []
  const { ctx, turn, calls, bound } = await setup(script, required)
  script.push(() => {
    bound.clear()
    ctx.emit('muse-account/session-changed')
    return toolCallResponse('run', 'draft_apply', {})
  }, done())
  const text = await turn(selected ? '/draft-a' : 'Ordinary writing.')
  expect(calls).toMatchObject({ reads: selected ? 1 : 0, runs: selected ? 0 : 1 })
  expect(text.includes('本次操作未执行')).toBe(selected)
})

it('protects a model-selected method across a same-turn account switch without a tool requirement', async () => {
  const script: Array<StreamChunk[] | (() => StreamChunk[])> = [toolCallResponse('load', 'skill', { name: 'draft-a' })]
  const { ctx, turn, calls, bound } = await setup(script, false)
  script.push(() => {
    bound.clear()
    ctx.emit('muse-account/session-changed')
    return toolCallResponse('run', 'draft_apply', {})
  }, done())
  const text = await turn()
  expect(text.includes(textOf('draft-a'))).toBe(false)
  expect(text.includes('本次操作未执行')).toBe(true)
  expect(calls).toMatchObject({ reads: 1, runs: 0 })
})

it('revalidates three selected company methods on every step without downloading the same bodies again', async () => {
  const { ctx, agent, turn, calls } = await setup([done(), done(), done(), done(), done()])
  const first = await turn('/draft-a /draft-b /draft-c')
  expect(first.includes(fallback)).toBe(false)
  expect(first.includes('公司版本 ' + edition.slice(0, 12))).toBe(true)
  for (const name of names) expect(first.split(textOf(name))).toHaveLength(2)
  const initial = { ...calls }
  for (let i = 0; i < 3; i++) {
    const before = calls.member
    const text = await turn()
    expect(calls.member).toBeGreaterThan(before)
    for (const name of names) expect(text.split(textOf(name))).toHaveLength(2)
  }
  const warm = { ...calls }
  expect(await ctx.compaction.compactNow(agent, new AbortController().signal)).not.toBeNull()
  const restored = await turn()
  for (const name of names) expect(restored.split(textOf(name))).toHaveLength(2)
  const bytes = names.reduce((total, name) => total + Buffer.byteLength(textOf(name)), 0)
  expect(initial).toMatchObject({ reads: 3, searches: 1, member: 4, bytes })
  expect(warm).toMatchObject({ reads: 3, searches: 4, member: 16, bytes })
  expect(calls).toMatchObject({ reads: 3, searches: 5, member: 20, bytes })
})

it.each(['revoked', 'missing task', 'unknown release', 'unbound', 'page withdrawn', 'switched account'] as const)(
  'withdraws an unverified task and blocks its dependent call with a same-name local fallback (%s)', async (failure) => {
    const { ctx, state, turn, calls, bound, login, adapter } = await setup([
      done(), toolCallResponse('action', 'draft_apply', {}), toolCallResponse('substitute', 'skill', { name: 'draft-a' }), done(), done(),
    ])
    expect((await turn('/draft-a')).includes(textOf('draft-a'))).toBe(true)
    if (failure === 'revoked') state.member = false
    if (failure === 'missing task') state.boundField = false
    if (failure === 'unknown release') state.releaseField = false
    if (failure === 'unbound') state.binding = false
    if (failure === 'page withdrawn') state.method = false
    if (failure === 'switched account') {
      await login('B')
      bound.clear()
      ctx.emit('muse-account/session-changed')
    }
    await turn()
    await turn('/draft-a')
    for (const request of adapter.requests.slice(1)) {
      const text = JSON.stringify(request.messages.map(message => message.content))
      expect(text.includes(textOf('draft-a'))).toBe(false)
      expect(text.includes(fallback)).toBe(false)
    }
    expect(calls.runs).toBe(0)
    expect(calls.reads).toBe(1)
  },
)

it('checks attached pages before keeping the text of a task and its references', async () => {
  const { state, turn, calls } = await setup([
    toolCallResponse('read', 'muse_kb', { do: 'read', page: link.id }), done(), done(), done(),
  ])
  state.linked = true
  expect((await turn('/draft-a /draft-b')).includes(attachment)).toBe(true)
  expect((await turn()).includes(attachment)).toBe(true)
  expect(calls.attachments).toBe(1)
  state.reference = false
  const result = await turn()
  expect(result.includes(textOf('draft-a'))).toBe(false)
  expect(result.includes(attachment)).toBe(false)
  expect(result.includes(textOf('draft-b'))).toBe(true)
})

it('does not let a remembered attachment recreate a lost task binding', async () => {
  const { bound, state, turn, calls } = await setup([
    done(), toolCallResponse('stale', 'muse_kb', { do: 'read', page: link.id }), done(),
  ], false)
  state.linked = true
  await turn('/draft-a')
  bound.clear()
  const result = await turn()
  expect(calls.attachments).toBe(0)
  expect(bound.size).toBe(0)
  expect(result.includes(attachment)).toBe(false)
})

it('does not use a remaining local skill to reopen a released company attachment', async () => {
  const { ctx, bound, state, turn, calls } = await setup([
    done(), toolCallResponse('end', 'end_task_skill', { name: 'draft-a' }), done(),
    toolCallResponse('stale', 'muse_kb', { do: 'read', page: link.id }), done(),
  ], false)
  ctx.skills.register({ name: 'local', source: 'user-muse', description: 'Local.', content: 'Independent local skill.' })
  state.linked = true
  const first = await turn('/draft-a /local')
  expect(first.includes(textOf('draft-a'))).toBe(true)
  const ended = await turn()
  expect(ended.includes('Independent local skill.')).toBe(true)
  expect(ended.includes(textOf('draft-a'))).toBe(false)
  bound.clear()
  const result = await turn()
  expect(calls.attachments).toBe(0)
  expect(bound.size).toBe(0)
  expect(result.includes(attachment)).toBe(false)
  expect(result.includes('Independent local skill.')).toBe(true)
})

it('does not let a sibling in the same release keep or reopen the ended method’s attachment', async () => {
  const { state, turn, calls } = await setup([
    toolCallResponse('read', 'muse_kb', { do: 'read', page: link.id }), done(),
    toolCallResponse('end', 'end_task_skill', { name: 'draft-a' }), done(),
    toolCallResponse('stale', 'muse_kb', { do: 'read', page: link.id }), done(),
  ], false)
  state.linked = true
  expect((await turn('/draft-a /draft-b')).includes(attachment)).toBe(true)
  const ended = await turn()
  expect(ended.includes(textOf('draft-a'))).toBe(false)
  expect(ended.includes(textOf('draft-b'))).toBe(true)
  expect(ended.includes(attachment)).toBe(false)
  state.reference = false
  const result = await turn()
  expect(calls.attachments).toBe(1)
  expect(result.includes(attachment)).toBe(false)
  expect(result.includes(textOf('draft-b'))).toBe(true)
})

it.each(['ended', 'withdrawn'])('keeps a shared attachment when another method is %s', async (outcome) => {
  const { state, turn, calls } = await setup([
    toolCallResponse('read', 'muse_kb', { do: 'read', page: link.id }), done(),
    ...outcome === 'ended' ? [toolCallResponse('end', 'end_task_skill', { name: 'draft-a' })] : [], done(),
    toolCallResponse('again', 'muse_kb', { do: 'read', page: link.id }), done(),
  ], false)
  state.linked = true
  state.shared = true
  expect((await turn('/draft-a /draft-b')).includes(attachment)).toBe(true)
  if (outcome === 'withdrawn') state.method = false
  const ended = await turn()
  expect(ended.includes(textOf('draft-a'))).toBe(false)
  expect(ended.includes(textOf('draft-b'))).toBe(true)
  expect(ended.includes(attachment)).toBe(true)
  await turn()
  expect(calls.attachments).toBe(2)
})

it('restores attachment reads only after the original method is verified again', async () => {
  const read = (id: string) => toolCallResponse(id, 'muse_kb', { do: 'read', page: link.id })
  const { state, turn, calls } = await setup([done(), read('withheld'), done(), read('verified'), done()], false)
  state.linked = true
  await turn('/draft-a /draft-b')
  state.method = false
  expect((await turn()).includes(attachment)).toBe(false)
  expect(calls.attachments).toBe(0)
  state.method = true
  expect((await turn()).includes(attachment)).toBe(true)
  expect(calls.attachments).toBe(1)
})

it('keeps the old edition while a new task uses its own release and resumes only its selected page', async () => {
  const { state, turn } = await setup([
    toolCallResponse('load-a', 'skill', { name: 'draft-a' }), done(), done(),
    toolCallResponse('new', 'select_skill_task', { action: 'new', task: 'B', previous: 'A' }),
    toolCallResponse('load-b', 'skill', { name: 'draft-a' }), done(),
    toolCallResponse('resume', 'select_skill_task', { action: 'resume', task: 'A' }), done(),
  ])
  const first = await turn()
  expect(first.includes(textOf('draft-a'))).toBe(true)
  state.current = sha('second edition')
  expect((await turn()).includes(textOf('draft-a'))).toBe(true)
  const fresh = await turn()
  expect(fresh.includes(textOf('draft-a', state.current))).toBe(true)
  expect(fresh.includes(textOf('draft-a'))).toBe(false)
  const resumed = await turn()
  expect(resumed.includes(textOf('draft-a'))).toBe(true)
  expect(resumed.includes(textOf('draft-a', state.current))).toBe(false)
})
