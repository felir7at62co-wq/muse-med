/** Several task skills stay in effect together, and tool calls can require some before they run. */
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { agentCarrier, emitAgentEvent, type Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import BasicCompaction from '@deepseek-ai/dsh-compaction-basic'
import LocalFs from '@deepseek-ai/dsh-fs-local'
import Llm, { createUserMessage } from '@deepseek-ai/dsh-llm'
import { createScope } from '@deepseek-ai/dsh-scope'
import Sessions, { SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session'
import * as Jsonl from '@deepseek-ai/dsh-session-persistence-jsonl'
import Projections from '@deepseek-ai/dsh-session-projection'
import Skills from '@deepseek-ai/dsh-skill'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import * as NativeExecutor from '@deepseek-ai/dsh-tool-executor-native'
import * as ToolSkill from '@deepseek-ai/dsh-tool-skill'
import Tools, { defineTool } from '@deepseek-ai/dsh-tools'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import { MockAdapter, textResponse, toolCallResponse } from '../../../packages/core/agent-loop/tests/mock-adapter.ts'

const agentOptions = { provider: 'mock', model: 'editing' }
const rules = { 'craft-a': 'Rule A: keep every original line.', 'craft-b': 'Rule B: write against the scene image.', 'craft-c': 'Rule C: lock before generating.' }

async function setup(home: string, adapter: MockAdapter, config: ToolSkill.Config): Promise<Context> {
  const ctx = new Context()
  try {
    await ctx.plugin(Llm)
    await ctx.plugin(Projections)
    await ctx.plugin(Jsonl, { root: join(home, 'sessions'), compression: 'none' })
    await ctx.plugin(Sessions)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(Tools)
    await ctx.plugin(NativeExecutor)
    await ctx.plugin(LocalFs, { cwd: home })
    await ctx.plugin(WorkingDirectory, { defaultDirectory: home })
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(AgentLoop, { agents: [] })
    await ctx.plugin(TokenMeter)
    await ctx.plugin(BasicCompaction, { auto: false, summarizationProvider: 'summary', summarizationModel: 'summary' })
    await ctx.plugin(Skills)
    for (const [name, content] of Object.entries(rules)) ctx.skills.register({ name, source: 'runtime', description: `Use for ${name}.`, content })
    ctx.tools.register(defineTool({ name: 'studio_run', description: 'Run one studio operation.',
      parameters: { step: { type: 'string', description: 'The operation to run.' } },
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      async execute() { return 'studio ran' } }))
    ctx.tools.register(defineTool({ name: 'lookup', description: 'Look something up.', parameters: {},
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      async execute() { return 'looked up' } }))
    await ctx.plugin(ToolSkill, config).await()
    ctx.llm.registerAdapter(['mock'], adapter)
    ctx.llm.registerAdapter(['summary'], new MockAdapter(Array.from({ length: 6 }, () => textResponse('Progress saved.'))))
    return ctx
  } catch (error) {
    await ctx.fiber.dispose()
    throw error
  }
}

async function turn(agent: Agent, text: string): Promise<void> {
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
  await agent.whenIdle()
  expect(agent.session.snapshotEvents().at(-1)).toMatchObject({ type: 'turn/end', data: { reason: { kind: 'completed' } } })
}

function requestText(adapter: MockAdapter): string {
  const request = adapter.requests.at(-1)
  if (!request) throw new Error('Expected an actual model request')
  return request.messages.flatMap(message => message.content).filter(block => block.type === 'text').map(block => block.text).join('\n')
}

function results(agent: Agent): { error: boolean; text: string }[] {
  return agent.session.snapshotEvents().flatMap(event => event.type === 'tool/result'
    ? [{ error: event.data.message.isError === true,
      text: event.data.message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n') }]
    : [])
}

async function compact(ctx: Context, agent: Agent): Promise<void> {
  expect(await ctx.compaction.compactNow(agent, new AbortController().signal)).not.toBeNull()
}

function boundary(ctx: Context, agent: Agent) {
  return ctx.bail(agentCarrier(agent), 'skills/task-boundary', { scope: agent, id: agent.id })
}

it('lets the Muse agent reach each operation once without requiring a craft method first', async () => {
  const yaml = await readFile(new URL('../presets/short-drama-v2/agent.cordis.yml', import.meta.url), 'utf8')
  const rows = parseYaml(yaml, {
    customTags: [{ tag: 'tag:yaml.org,2002:js', resolve: (value: string) => value }],
  }) as { id: string; config: ToolSkill.Config }[]
  const loader = rows.find(row => row.id === 'tool-skill')
  if (!loader) throw new Error('Missing Muse skill loader')
  // The operations are inert probes. Their own authorization and receipts are covered by each tool's tests.
  const operations = ['video_settings', 'video_generate', 'image_generate', 'subtitle_erase', 'image_contact_sheet',
    'drama_shot', 'drama_character_reference_list', 'episode_subtitles', 'screenplay_export_docx', 'muse_media_data']
  const adapter = new MockAdapter([...operations.map(name => toolCallResponse(name, name, {})), textResponse('Done.')])
  const home = await mkdtemp(join(tmpdir(), 'muse-optional-methods-'))
  const ctx = await setup(home, adapter, loader.config)
  try {
    const seen: string[] = []
    for (const name of operations) {
      ctx.tools.register(defineTool({ name, description: 'Report which operation reached the test double.', parameters: {},
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
        async execute() { seen.push(name); return name } }))
    }
    const handle = await ctx.agentLoop.createAgent(ctx, { sessionId: SessionId('optional-methods'), agentOptions, meta: { cwd: home } })
    await turn(handle.agent, 'Check the local tool probes.')
    expect(seen).toEqual(operations)
    expect(results(handle.agent)).toEqual(operations.map(text => ({ text, error: false })))
    expect(boundary(ctx, handle.agent)).toEqual({ start: 0, active: false })
    await handle.dispose()
  } finally {
    await ctx.fiber.dispose()
    await rm(home, { recursive: true, force: true })
  }
})

it('advances the task only on the last active release after eviction and restores the offset on reopen', async () => {
  const home = await mkdtemp(join(tmpdir(), 'muse-task-skill-boundary-'))
  const config = { taskSkills: ['*'], taskSkillLimit: 2 }
  const adapter = new MockAdapter([textResponse('Loaded.'),
    toolCallResponse('stale', 'end_task_skill', { name: 'craft-a' }), textResponse('Already gone.'),
    toolCallResponse('b', 'end_task_skill', { name: 'craft-b' }), textResponse('One left.'),
    toolCallResponse('c', 'end_task_skill', { name: 'craft-c' }), textResponse('Done.')])
  let ctx = await setup(home, adapter, config)
  try {
    const handle = await ctx.agentLoop.createAgent(ctx, { sessionId: SessionId('bounded'), agentOptions, meta: { cwd: home } })
    const { agent } = handle
    expect(boundary(ctx, agent)).toEqual({ start: 0, active: false })
    await turn(agent, '/craft-a /craft-b /craft-c')
    await turn(agent, 'Release A.')
    expect(results(agent).at(-1)?.error).toBe(true)
    expect(boundary(ctx, agent)).toEqual({ start: 0, active: true })
    await turn(agent, 'Release B.')
    expect(boundary(ctx, agent)).toEqual({ start: 0, active: true })
    const { session } = agent
    const before = ctx.sessionProjections.checkpoint(session)
    await turn(agent, 'Release C.')
    const events = session.snapshotEvents()
    const end = events.findLast(event => event.type === 'tool/result')
    if (!end) throw new Error('Missing final release')
    const expected = { start: end.seq + 1, active: false }
    expect(boundary(ctx, agent)).toEqual(expected)
    const floor = ctx.sessionProjections.restoreFloor(before)
    if (floor === undefined || floor === 0) throw new Error('Missing checkpoint suffix')
    const project = (rows: typeof before, offset = SessionLogOffset(0)) => ctx.sessionProjections.restore(
      rows, events.slice(offset), offset, session.header, session.inheritedEventCount,
    ).checkpoint
    const key = Object.keys(before).find(name => name.startsWith('taskSkillPhase'))
    if (!key || !before[key]) throw new Error('Missing task projection')
    const fresh = project({})[key]
    expect(fresh).toMatchObject({ ver: 4, val: { start: expected.start, active: [] } })
    expect(project(before, floor)[key]).toEqual(fresh)
    const old = { ...before, [key]: { ...before[key], ver: 3, val: { start: 0, active: [] } } }
    expect(ctx.sessionProjections.restoreFloor(old)).toBe(0)
    expect(project(old)[key]).toEqual(fresh)
    await handle.dispose()
    await ctx.fiber.dispose()
    ctx = await setup(home, new MockAdapter([textResponse('New task.')]), config)
    const reopened = await ctx.agentLoop.resume(ctx, { resumeSessionId: agent.id, agentOptions })
    expect(boundary(ctx, agent)).toBeUndefined()
    expect(boundary(ctx, reopened.agent)).toEqual(expected)
    await turn(reopened.agent, '/craft-a')
    expect(boundary(ctx, reopened.agent)).toEqual({ ...expected, active: true })
    const seed = reopened.agent.session.snapshotEvents()
    const fork = await ctx.agents.create({
      sessionId: SessionId('fork'), agentOptions, seed, inheritedEventCount: SessionLogOffset(seed.length),
      meta: { isSeeded: true, cwd: home },
    })
    expect(boundary(ctx, fork.agent)).toEqual({ start: seed.length, active: false })
    ctx.emit('task-skill/carry', { from: reopened.agent, to: fork.agent })
    await reopened.dispose()
    expect(boundary(ctx, fork.agent)).toEqual({ start: seed.length, active: false, from: { id: agent.id, start: expected.start, providers: ['runtime'] } })
    await fork.dispose()
  } finally {
    await ctx.fiber.dispose()
    await rm(home, { recursive: true, force: true })
  }
})

it('answers only for the live Agent and its visible loader with that loader’s own limit', async () => {
  const home = await mkdtemp(join(tmpdir(), 'muse-task-skill-scope-'))
  const ctx = await setup(home, new MockAdapter([textResponse('Loaded.'),
    toolCallResponse('b', 'end_task_skill', { name: 'craft-b' }), textResponse('A remains.')]), { taskSkills: ['*'] })
  try {
    const global = await ctx.agentLoop.create(SessionId('global'), agentOptions, { cwd: home })
    const other = await ctx.agentLoop.create(SessionId('scoped'), agentOptions, { cwd: home })
    const scope = createScope(ctx, other)
    await scope.ctx.plugin(ToolSkill, { taskSkills: ['*'], taskSkillLimit: 2 }).await()
    expect(ctx.bail(agentCarrier(other), 'skills/task-boundary', { scope: other, id: global.id })).toBeUndefined()
    expect(ctx.bail(agentCarrier(other), 'skills/task-boundary', { scope: {}, id: other.id })).toBeUndefined()
    await turn(other, '/craft-a /craft-b')
    await turn(other, 'Release B.')
    expect(boundary(ctx, other)).toEqual({ start: 0, active: true })
    ctx.emit('task-skill/carry', { from: other, to: global })
    expect(boundary(ctx, global)).toEqual({ start: 0, active: false })
    await scope.dispose()
    expect(boundary(ctx, other)).toMatchObject({ active: false })
  } finally {
    await ctx.fiber.dispose()
    await rm(home, { recursive: true, force: true })
  }
})

it('shows the source during provider discovery and body reads only for an unconsumed continuation', async () => {
  const home = await mkdtemp(join(tmpdir(), 'muse-task-skill-provider-'))
  const adapter = new MockAdapter([textResponse('Loaded.'), textResponse('Continued.'), textResponse('Selected.')])
  const ctx = await setup(home, adapter, { taskSkills: ['*'] })
  try {
    const first = await ctx.agentLoop.create(SessionId('source-task'), agentOptions, { cwd: home })
    const calls: { op: string; from: string | undefined }[] = []
    const edition = (op: string) => {
      const agent = ctx.agents.requireInitiator()
      const from = boundary(ctx, agent)?.from?.id
      calls.push({ op, from })
      return (from ?? agent.id) === first.id ? 'Original instructions.' : 'Current instructions.'
    }
    ctx.skills.registerProvider(() => ({
      name: 'editions',
      async list() {
        edition('list')
        return [{ name: 'edition', source: 'runtime', provider: 'editions', rank: 200, locator: 'edition',
          description: 'Use the task edition.', invocation: { modelInvocable: true, userInvocable: true } }]
      },
      async get(candidate) { return { ...candidate, content: edition('get') } },
    }))
    await turn(first, '/edition')
    const from = { id: first.id, start: 0, providers: ['editions'] }
    for (const explicit of [false, true]) {
      const next = await ctx.agentLoop.create(SessionId(explicit ? 'manual' : 'continued'), agentOptions, { cwd: home })
      expect(boundary(ctx, next)).toEqual({ start: 0, active: false })
      ctx.emit('task-skill/carry', { from: first, to: next })
      expect(boundary(ctx, next)).toEqual({ start: 0, active: false, from })
      calls.length = 0
      await turn(next, explicit ? '/edition' : 'Continue.')
      const origin = explicit ? undefined : first.id
      expect(calls).toEqual([{ op: 'list', from: origin }, { op: 'get', from: origin }])
      expect(boundary(ctx, next)).toEqual({ start: 0, active: true })
      expect(requestText(adapter)).toContain(explicit ? 'Current instructions.' : 'Original instructions.')
      expect(requestText(adapter)).not.toContain(first.id)
    }
  } finally {
    await ctx.fiber.dispose()
    await rm(home, { recursive: true, force: true })
  }
})

it('keeps several task skills in effect, restores each after compaction and releases the oldest beyond the limit', async () => {
  const home = await mkdtemp(join(tmpdir(), 'muse-task-skills-'))
  const adapter = new MockAdapter([
    toolCallResponse('a', 'skill', { name: 'craft-a' }), toolCallResponse('b', 'skill', { name: 'craft-b' }), textResponse('Loaded two.'),
    textResponse('Continuing with both.'),
    toolCallResponse('c', 'skill', { name: 'craft-c' }), textResponse('Loaded a third.'),
    toolCallResponse('end-a', 'end_task_skill', { name: 'craft-a' }), textResponse('A was already released.'),
    textResponse('Continuing with two.'),
  ])
  const ctx = await setup(home, adapter, { taskSkills: ['*'], taskSkillLimit: 2, taskSkillMaxChars: 2048 })
  try {
    const agent = await ctx.agentLoop.create(SessionId('several'), agentOptions, { cwd: home })
    await turn(agent, 'Load the two skills for this task.')
    await compact(ctx, agent)
    await turn(agent, 'Continue.')
    expect(requestText(adapter).split(rules['craft-a'])).toHaveLength(2)
    expect(requestText(adapter).split(rules['craft-b'])).toHaveLength(2)
    expect(adapter.requests.at(-1)?.tools?.find(tool => tool.name === 'end_task_skill')?.description).toContain('Up to 2 task skills stay in effect together')

    await turn(agent, 'Now load the third.')
    await turn(agent, 'Release A.')
    expect(results(agent).at(-1)).toMatchObject({ error: true })
    expect(results(agent).at(-1)?.text).toContain('The named task skill is not active.')
    await compact(ctx, agent)
    await turn(agent, 'Continue.')
    expect(requestText(adapter)).not.toContain(rules['craft-a'])
    expect(requestText(adapter).split(rules['craft-b'])).toHaveLength(2)
    expect(requestText(adapter).split(rules['craft-c'])).toHaveLength(2)
  } finally {
    await ctx.fiber.dispose()
    await rm(home, { recursive: true, force: true })
  }
})

it('moves the task skills in effect to a continuation Session, where they survive compaction', async () => {
  const home = await mkdtemp(join(tmpdir(), 'muse-task-skill-carry-'))
  const adapter = new MockAdapter([
    toolCallResponse('a', 'skill', { name: 'craft-a' }), toolCallResponse('b', 'skill', { name: 'craft-b' }), textResponse('Loaded two.'),
    textResponse('Picked up in the next part.'), textResponse('Still going.'), textResponse('A fresh start.'), textResponse('Nothing came along.'),
  ])
  const ctx = await setup(home, adapter, { taskSkills: ['*'], taskSkillLimit: 2, taskSkillMaxChars: 2048 })
  try {
    const first = await ctx.agentLoop.create(SessionId('part-1'), agentOptions, { cwd: home })
    await turn(first, 'Load the two skills for this task.')
    const second = await ctx.agentLoop.create(SessionId('part-2'), agentOptions, { cwd: home })
    ctx.emit('task-skill/carry', { from: first, to: second })
    await turn(second, 'Here is where the earlier part stopped.')
    const opening = requestText(adapter)
    expect(opening.split(rules['craft-a'])).toHaveLength(2)
    expect(opening.split(rules['craft-b'])).toHaveLength(2)
    expect(opening.indexOf('Here is where the earlier part stopped.')).toBeLessThan(opening.indexOf(rules['craft-a']))
    expect(second.session.snapshotEvents().flatMap(event => event.type === 'user/message' && event.data.source.kind === 'skill-invocation'
      ? [event.data.source.name] : [])).toEqual(['craft-a', 'craft-b'])
    await compact(ctx, second)
    await turn(second, 'Continue.')
    expect(requestText(adapter).split(rules['craft-a'])).toHaveLength(2)
    expect(requestText(adapter).split(rules['craft-b'])).toHaveLength(2)

    const unrelated = await ctx.agentLoop.create(SessionId('unrelated'), agentOptions, { cwd: home })
    await turn(unrelated, 'Hello.')
    expect(requestText(adapter)).not.toContain(rules['craft-a'])
    const empty = await ctx.agentLoop.create(SessionId('after-unrelated'), agentOptions, { cwd: home })
    ctx.emit('task-skill/carry', { from: unrelated, to: empty })
    await turn(empty, 'Hello again.')
    expect(requestText(adapter)).not.toContain(rules['craft-a'])
  } finally {
    await ctx.fiber.dispose()
    await rm(home, { recursive: true, force: true })
  }
})

it('leaves behind a task skill that is gone when the continuation takes its first step', async () => {
  const home = await mkdtemp(join(tmpdir(), 'muse-task-skill-carry-gone-'))
  const adapter = new MockAdapter([toolCallResponse('t', 'skill', { name: 'craft-temp' }), textResponse('Loaded.'), textResponse('Going on without it.')])
  const ctx = await setup(home, adapter, { taskSkills: ['*'], taskSkillLimit: 2, taskSkillMaxChars: 2048 })
  try {
    const release = ctx.skills.register({ name: 'craft-temp', source: 'runtime', description: 'Use for a short while.', content: 'Rule T: only for today.' })
    const first = await ctx.agentLoop.create(SessionId('part-1'), agentOptions, { cwd: home })
    await turn(first, 'Load the temporary skill.')
    const second = await ctx.agentLoop.create(SessionId('part-2'), agentOptions, { cwd: home })
    ctx.emit('task-skill/carry', { from: first, to: second })
    release()
    await turn(second, 'Carry on.')
    expect(requestText(adapter)).not.toContain('Rule T: only for today.')
    expect(requestText(adapter)).toContain('The previously loaded version of "craft-temp" is unavailable.')
    expect(second.session.snapshotEvents().some(event => event.type === 'user/message' && event.data.source.kind === 'skill-invocation')).toBe(false)
  } finally {
    await ctx.fiber.dispose()
    await rm(home, { recursive: true, force: true })
  }
})

function invoked(agent: Agent): string[] {
  return agent.session.snapshotEvents().flatMap(event => event.type === 'user/message' && event.data.source.kind === 'skill-invocation'
    ? [event.data.source.name] : [])
}

const original = { name: 'craft-versioned', source: 'runtime', provider: 'editorial', description: 'Use for editing.',
  content: 'Follow the saved instructions.', resourceBase: { kind: 'opaque', description: 'Page A, release 1, attachment A.' } } as const

it.each([
  ['provider', { ...original, provider: 'another-provider' }],
  ['instructions', { ...original, content: 'New instructions.' }],
  ['release', { ...original, resourceBase: { kind: 'opaque', description: 'Page A, release 2, attachment A.' } }],
  ['attachment', { ...original, resourceBase: { kind: 'opaque', description: 'Page A, release 1, attachment B.' } }],
] as const)('reports a changed %s after compaction and on carry without activating the replacement', async (_what, replacement) => {
  const home = await mkdtemp(join(tmpdir(), 'muse-task-skill-version-'))
  const adapter = new MockAdapter([toolCallResponse('load', 'skill', { name: original.name }), textResponse('Loaded.'),
    textResponse('Continuing.'), textResponse('Unavailable.'), textResponse('Unavailable.'), textResponse('Selected.')])
  const ctx = await setup(home, adapter, { taskSkills: ['*'], taskSkillLimit: 2 })
  try {
    const unregister = ctx.skills.register(original)
    const first = await ctx.agentLoop.create(SessionId('original'), agentOptions, { cwd: home })
    await turn(first, 'Load the skill.')
    const same = await ctx.agentLoop.create(SessionId('same'), agentOptions, { cwd: home })
    ctx.emit('task-skill/carry', { from: first, to: same })
    await turn(same, 'Carry on.')
    expect(invoked(same)).toEqual([original.name])
    expect(requestText(adapter).split(original.resourceBase.description)).toHaveLength(2)
    await compact(ctx, same)

    const changed = await ctx.agentLoop.create(SessionId('changed'), agentOptions, { cwd: home })
    ctx.emit('task-skill/carry', { from: first, to: changed })
    unregister()
    ctx.skills.register(replacement)
    for (const agent of [same, changed]) {
      await turn(agent, 'Continue.')
      expect(requestText(adapter)).toContain('The previously loaded version of "craft-versioned" is unavailable.')
      expect(requestText(adapter)).not.toContain(replacement.content)
      expect(requestText(adapter)).not.toContain(replacement.resourceBase.description)
    }
    expect(invoked(changed)).toEqual([])

    const direct = await ctx.agentLoop.create(SessionId('explicit'), agentOptions, { cwd: home })
    ctx.emit('task-skill/carry', { from: first, to: direct })
    await turn(direct, '/craft-versioned')
    expect(invoked(direct)).toEqual([original.name])
    expect(requestText(adapter).split(replacement.content)).toHaveLength(2)
    expect(requestText(adapter)).toContain(replacement.resourceBase.description)
    expect(requestText(adapter)).not.toContain('previously loaded version')
  } finally {
    await ctx.fiber.dispose()
    await rm(home, { recursive: true, force: true })
  }
})

it('keeps required tools from selecting a replacement during continuation and permits a fresh selection', async () => {
  const home = await mkdtemp(join(tmpdir(), 'muse-task-skill-required-version-'))
  const adapter = new MockAdapter([textResponse('Loaded.'), toolCallResponse('blocked', 'studio_run', {}), textResponse('Waiting.'),
    toolCallResponse('new', 'studio_run', {}), toolCallResponse('new-ready', 'studio_run', {}), textResponse('Done.'),
    toolCallResponse('chosen', 'studio_run', {}), textResponse('Continued.')])
  const ctx = await setup(home, adapter, { taskSkills: ['*'], toolSkills: [{ tools: ['studio_run'], skill: original.name }] })
  try {
    const unregister = ctx.skills.register(original)
    const first = await ctx.agentLoop.create(SessionId('original'), agentOptions, { cwd: home })
    await turn(first, '/craft-versioned')
    const second = await ctx.agentLoop.create(SessionId('continuation'), agentOptions, { cwd: home })
    ctx.emit('task-skill/carry', { from: first, to: second })
    unregister()
    const content = 'Replacement editing instructions.'
    ctx.skills.register({ ...original, content })
    await turn(second, 'Continue the studio work.')
    expect(results(second)).toEqual([{ error: true, text: 'Error: studio_run has not run. The previously loaded version of "craft-versioned" is unavailable. '
      + 'Select an available skill for the current task before relying on it.' }])
    expect(requestText(adapter)).not.toContain(content)
    expect(invoked(second)).toEqual([])

    const other = await ctx.agentLoop.create(SessionId('fresh'), agentOptions, { cwd: home })
    await turn(other, 'Run the studio operation.')
    expect(invoked(other)).toEqual([original.name])
    expect(results(other).at(-1)).toEqual({ error: false, text: 'studio ran' })
    await turn(second, '/craft-versioned run the studio operation.')
    expect(invoked(second)).toEqual([original.name])
    expect(requestText(adapter).split(content)).toHaveLength(2)
    expect(results(second).at(-1)).toEqual({ error: false, text: 'studio ran' })
  } finally {
    await ctx.fiber.dispose()
    await rm(home, { recursive: true, force: true })
  }
})

it('restores a local task skill after its directory moves and carries it once with an explicit selection', async () => {
  const home = await mkdtemp(join(tmpdir(), 'muse-task-skill-move-'))
  const adapter = new MockAdapter([textResponse('Loaded.'), textResponse('Restored.'), textResponse('Continuing.'), textResponse('Selected.')])
  const ctx = await setup(home, adapter, { taskSkills: ['*'] })
  try {
    const local = (path: string) => ctx.skills.register({ ...original, resourceBase: { kind: 'directory', path } })
    const unregister = local(join(home, 'old'))
    const first = await ctx.agentLoop.create(SessionId('local'), agentOptions, { cwd: home })
    await turn(first, '/craft-versioned')
    await compact(ctx, first)
    unregister()
    const path = join(home, 'new')
    local(path)
    const second = await ctx.agentLoop.create(SessionId('moved'), agentOptions, { cwd: home })
    ctx.emit('task-skill/carry', { from: first, to: second })
    for (const agent of [first, second]) {
      await turn(agent, 'Continue.')
      expect(requestText(adapter)).toContain(`Base directory for this skill: ${path}`)
      expect(requestText(adapter).split(original.content)).toHaveLength(2)
      expect(invoked(agent)).toEqual([original.name])
    }
    const direct = await ctx.agentLoop.create(SessionId('direct'), agentOptions, { cwd: home })
    ctx.emit('task-skill/carry', { from: first, to: direct })
    await turn(direct, '/craft-versioned')
    expect(invoked(direct)).toEqual([original.name])
    expect(requestText(adapter).split(original.content)).toHaveLength(2)
  } finally {
    await ctx.fiber.dispose()
    await rm(home, { recursive: true, force: true })
  }
})

it('refuses a tool until its task skill is in effect, adds that skill to the conversation, and does so again after it is released', async () => {
  const home = await mkdtemp(join(tmpdir(), 'muse-tool-skills-'))
  const adapter = new MockAdapter([
    toolCallResponse('early', 'studio_run', {}), toolCallResponse('free', 'lookup', {}), toolCallResponse('ready', 'studio_run', {}),
    toolCallResponse('end', 'end_task_skill', { name: 'craft-a' }), toolCallResponse('late', 'studio_run', {}),
    toolCallResponse('again', 'studio_run', {}), textResponse('Done.'),
  ])
  const ctx = await setup(home, adapter, { taskSkills: ['craft-a', 'craft-b'], taskSkillLimit: 2,
    toolSkills: [{ tools: ['studio_*'], skill: 'craft-a' }] })
  try {
    const agent = await ctx.agentLoop.create(SessionId('required'), agentOptions, { cwd: home })
    await turn(agent, 'Run the studio operation.')
    const [early, free, ready, end, late, again] = results(agent)
    expect(early).toEqual({ error: true,
      text: 'Error: studio_run has not run: its working method is in the "craft-a" skill, now added to this conversation. Read it, then repeat this same call with the same arguments. The skill text arrives with your next step, so calls sent together with this one are refused the same way; send them again after reading.' })
    expect(free).toEqual({ error: false, text: 'looked up' })
    expect(ready).toEqual({ error: false, text: 'studio ran' })
    expect(end).toMatchObject({ error: false })
    expect(late).toMatchObject({ error: true })
    expect(late?.text).toContain('the "craft-a" skill, now added to this conversation')
    expect(again).toEqual({ error: false, text: 'studio ran' })
    expect(invoked(agent)).toEqual(['craft-a', 'craft-a'])
    // The skill reaches the model in the request that follows the refusal.
    const afterRefusal = adapter.requests[1]?.messages.flatMap(message => message.content).flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
    expect(afterRefusal?.split(rules['craft-a'])).toHaveLength(2)
  } finally {
    await ctx.fiber.dispose()
    await rm(home, { recursive: true, force: true })
  }
})

it('requires every skill whose rule matches a call, and a rule that names arguments only for those calls', async () => {
  const home = await mkdtemp(join(tmpdir(), 'muse-tool-skills-several-'))
  const adapter = new MockAdapter([
    toolCallResponse('plain', 'studio_run', { step: 'subtitles' }), toolCallResponse('plain-again', 'studio_run', { step: 'subtitles' }),
    toolCallResponse('unnamed', 'studio_run', {}),
    toolCallResponse('video', 'studio_run', { step: 'video' }), toolCallResponse('video-again', 'studio_run', { step: 'video' }),
    textResponse('Done.'), textResponse('Still there.'),
  ])
  const ctx = await setup(home, adapter, { taskSkills: ['*'], taskSkillLimit: 3, taskSkillMaxChars: 2048, toolSkills: [
    { tools: ['studio_*'], skill: 'craft-a' },
    { tools: ['studio_run'], arguments: { step: ['video', 'film'] }, skill: 'craft-b' },
    { tools: ['studio_run'], arguments: { step: ['video'] }, skill: 'craft-c' },
    { tools: ['studio_run'], arguments: { step: ['video'] }, skill: 'craft-b' },
  ] })
  try {
    const agent = await ctx.agentLoop.create(SessionId('several'), agentOptions, { cwd: home })
    await turn(agent, 'Do the subtitles, then the video.')
    const [plain, plainAgain, unnamed, video, videoAgain] = results(agent)
    expect(plain?.text).toContain('its working method is in the "craft-a" skill, now added to this conversation. Read it,')
    expect(plainAgain).toEqual({ error: false, text: 'studio ran' })
    expect(unnamed).toEqual({ error: false, text: 'studio ran' })
    expect(video).toEqual({ error: true,
      text: 'Error: studio_run has not run: its working method is in the "craft-b" and "craft-c" skills, now added to this conversation. Read them, then repeat this same call with the same arguments. The skill text arrives with your next step, so calls sent together with this one are refused the same way; send them again after reading.' })
    expect(videoAgain).toEqual({ error: false, text: 'studio ran' })
    expect(invoked(agent)).toEqual(['craft-a', 'craft-b', 'craft-c'])
    // Skills the Host added are restored after compaction like the ones the model loads.
    await compact(ctx, agent)
    await turn(agent, 'Continue.')
    for (const rule of Object.values(rules)) expect(requestText(adapter).split(rule)).toHaveLength(2)
  } finally {
    await ctx.fiber.dispose()
    await rm(home, { recursive: true, force: true })
  }
})

it('loads again a required skill that adding the others would release', async () => {
  const home = await mkdtemp(join(tmpdir(), 'muse-tool-skills-limit-'))
  const adapter = new MockAdapter([
    toolCallResponse('a', 'skill', { name: 'craft-a' }), toolCallResponse('c', 'skill', { name: 'craft-c' }),
    toolCallResponse('early', 'studio_run', {}), toolCallResponse('ready', 'studio_run', {}), textResponse('Done.'),
  ])
  const ctx = await setup(home, adapter, { taskSkills: ['*'], taskSkillLimit: 2, toolSkills: [
    { tools: ['studio_run'], skill: 'craft-a' }, { tools: ['studio_run'], skill: 'craft-b' },
  ] })
  try {
    const agent = await ctx.agentLoop.create(SessionId('limit'), agentOptions, { cwd: home })
    await turn(agent, 'Load two skills, then run the studio operation.')
    const [, , early, ready] = results(agent)
    expect(early?.text).toContain('its working method is in the "craft-b" and "craft-a" skills, now added to this conversation. Read them,')
    expect(ready).toEqual({ error: false, text: 'studio ran' })
    expect(invoked(agent)).toEqual(['craft-b', 'craft-a'])
  } finally {
    await ctx.fiber.dispose()
    await rm(home, { recursive: true, force: true })
  }
})

it('keeps the skills a refused call needs until a step is admitted', async () => {
  const home = await mkdtemp(join(tmpdir(), 'muse-tool-skills-rejected-'))
  const adapter = new MockAdapter([toolCallResponse('early', 'studio_run', {}), toolCallResponse('ready', 'studio_run', {}), textResponse('Done.')])
  const ctx = await setup(home, adapter, { taskSkills: ['*'], toolSkills: [{ tools: ['studio_run'], skill: 'craft-a' }] })
  try {
    const agent = await ctx.agentLoop.create(SessionId('rejected'), agentOptions, { cwd: home })
    let proposals = 0
    ctx.on('agent/pre-step', async (_payload, next) => {
      proposals += 1
      return proposals === 2 ? { kind: 'reject' } : next()
    })
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Run the studio operation.' }] }))
    await agent.whenIdle()
    expect(agent.session.snapshotEvents().at(-1)).toMatchObject({ type: 'turn/end', data: { reason: { kind: 'blocked' } } })
    expect(invoked(agent)).toEqual([])

    await turn(agent, 'Go on.')
    expect(invoked(agent)).toEqual(['craft-a'])
    expect(results(agent)).toEqual([expect.objectContaining({ error: true }), { error: false, text: 'studio ran' }])
  } finally {
    await ctx.fiber.dispose()
    await rm(home, { recursive: true, force: true })
  }
})

it('leaves a skill it cannot add to the model, and adds it once it can', async () => {
  const home = await mkdtemp(join(tmpdir(), 'muse-tool-skills-gone-'))
  const adapter = new MockAdapter([
    toolCallResponse('first', 'studio_run', {}), toolCallResponse('second', 'studio_run', {}), textResponse('The studio operation cannot run.'),
    toolCallResponse('third', 'studio_run', {}), toolCallResponse('fourth', 'studio_run', {}), textResponse('Done.'),
    toolCallResponse('model-only', 'lookup', {}), toolCallResponse('model-only-again', 'lookup', {}),
    toolCallResponse('load', 'skill', { name: 'craft-model' }), toolCallResponse('model-only-ready', 'lookup', {}), textResponse('Looked up.'),
  ])
  const ctx = await setup(home, adapter, { taskSkills: ['*'], taskSkillLimit: 4, toolSkills: [
    { tools: ['studio_run'], skill: 'craft-later' }, { tools: ['studio_run'], skill: 'craft-user' }, { tools: ['lookup'], skill: 'craft-model' },
  ] })
  try {
    const userOnly = ctx.skills.register({ name: 'craft-user', source: 'runtime', description: 'Only the user starts it.', content: 'Rule U: started by the user.',
      invocation: { modelInvocable: false, userInvocable: true } })
    ctx.skills.register({ name: 'craft-model', source: 'runtime', description: 'Only the model loads it.', content: 'Rule M: loaded by the model.',
      invocation: { modelInvocable: true, userInvocable: false } })
    const agent = await ctx.agentLoop.create(SessionId('gone'), agentOptions, { cwd: home })
    await turn(agent, 'Run the studio operation.')
    const [first, second] = results(agent)
    expect(first?.text).toContain('the "craft-later" and "craft-user" skills, now added to this conversation. Read them,')
    expect(second).toEqual({ error: true, text: 'Error: studio_run has not run: its working method is in the "craft-later" and "craft-user" skills, '
      + 'which could not be added to this conversation. Load them with the skill tool (name "craft-later" and name "craft-user") if the skill catalog lists them, '
      + 'then repeat this same call with the same arguments; otherwise tell the user that studio_run cannot run.' })
    expect(invoked(agent)).toEqual([])

    ctx.skills.register({ name: 'craft-later', source: 'runtime', description: 'Arrives later.', content: 'Rule L: arrived later.' })
    userOnly()
    ctx.skills.register({ name: 'craft-user', source: 'runtime', description: 'Now for the model too.', content: 'Rule U: started by either.' })
    await turn(agent, 'Try again.')
    const [third, fourth] = results(agent).slice(-2)
    expect(third?.text).toContain('the "craft-later" and "craft-user" skills, now added to this conversation. Read them,')
    expect(fourth).toEqual({ error: false, text: 'studio ran' })
    expect(invoked(agent)).toEqual(['craft-later', 'craft-user'])

    await turn(agent, 'Look something up.')
    const [modelOnly, modelOnlyAgain, , modelOnlyReady] = results(agent).slice(-4)
    expect(modelOnly?.text).toContain('the "craft-model" skill, now added to this conversation. Read it,')
    expect(modelOnlyAgain?.text).toContain('the "craft-model" skill, which could not be added to this conversation. Load it with the skill tool (name "craft-model") if the skill catalog lists it,')
    expect(modelOnlyReady).toEqual({ error: false, text: 'looked up' })
    expect(invoked(agent)).toEqual(['craft-later', 'craft-user'])
  } finally {
    await ctx.fiber.dispose()
    await rm(home, { recursive: true, force: true })
  }
})

it.each([
  ['a tool rule naming a skill outside the task skills', { taskSkills: ['craft-b'], toolSkills: [{ tools: ['studio_run'], skill: 'craft-a' }] }],
  ['tool rules without any task skill', { toolSkills: [{ tools: ['studio_run'], skill: 'craft-a' }] }],
  ['a rule without tools', { taskSkills: ['*'], toolSkills: [{ tools: [], skill: 'craft-a' }] }],
  ['a rule matching every tool', { taskSkills: ['*'], toolSkills: [{ tools: ['*'], skill: 'craft-a' }] }],
  ['an argument without a name', { taskSkills: ['*'], toolSkills: [{ tools: ['studio_run'], arguments: { '': ['video'] }, skill: 'craft-a' }] }],
  ['an argument without values', { taskSkills: ['*'], toolSkills: [{ tools: ['studio_run'], arguments: { step: [] }, skill: 'craft-a' }] }],
  ['an argument with an empty value', { taskSkills: ['*'], toolSkills: [{ tools: ['studio_run'], arguments: { step: ['video', ''] }, skill: 'craft-a' }] }],
  ['rules that require more skills for one tool than stay in effect', { taskSkills: ['*'], taskSkillLimit: 2, toolSkills: [
    { tools: ['studio_*'], skill: 'craft-a' }, { tools: ['studio_run'], skill: 'craft-b' },
    { tools: ['studio_run'], arguments: { step: ['video'] }, skill: 'craft-c' },
  ] }],
  ['a limit of zero', { taskSkills: ['*'], taskSkillLimit: 0 }],
  ['a limit above sixteen', { taskSkills: ['*'], taskSkillLimit: 17 }],
] satisfies [string, ToolSkill.Config][])('rejects %s when the plugin loads', async (_label, config) => {
  const home = await mkdtemp(join(tmpdir(), 'muse-tool-skills-config-'))
  try {
    await expect(setup(home, new MockAdapter([]), config)).rejects.toThrow()
  } finally { await rm(home, { recursive: true, force: true }) }
})

it('switches independent projects using the same skill, keeping each version through compression and a cold reopen', async () => {
  const home = await mkdtemp(join(tmpdir(), 'muse-task-projects-'))
  const config = { taskSkills: ['*'], taskSkillLimit: 2 }
  const adapter = new MockAdapter([
    toolCallResponse('a', 'skill', { name: 'edition' }), textResponse('A started.'),
    toolCallResponse('b', 'select_skill_task', { action: 'new', task: 'B', previous: 'A' }),
    toolCallResponse('b-read', 'skill', { name: 'edition' }), textResponse('B started.'),
    toolCallResponse('a-back', 'select_skill_task', { action: 'resume', task: 'A' }), textResponse('A again.'),
    textResponse('A only.'),
  ])
  let ctx = await setup(home, adapter, config)
  const mount = () => ctx.skills.registerProvider(() => ({
    name: 'editions',
    async list() {
      return [{ name: 'edition', source: 'runtime', provider: 'editions', rank: 200, locator: 'edition',
        description: 'Use this project’s edition.', invocation: { modelInvocable: true, userInvocable: true } }]
    },
    async get(candidate) {
      const marker = boundary(ctx, ctx.agents.requireInitiator())
      return { ...candidate, content: 'Editorial method.', resourceBase: { kind: 'opaque', description: marker?.start === 0 ? 'Version A' : 'Version B' } }
    },
  }))
  try {
    mount()
    const handle = await ctx.agentLoop.createAgent(ctx, { sessionId: SessionId('two-projects'), agentOptions, meta: { cwd: home } })
    const { agent } = handle
    await turn(agent, 'Work on the first project.')
    await turn(agent, 'Keep A and start B.')
    const second = boundary(ctx, agent)
    expect(second?.start).toBeGreaterThan(0)
    expect(second?.active).toBe(true)
    expect(results(agent).at(-1)?.text).toContain('Version B')
    const checkpoint = ctx.sessionProjections.checkpoint(agent.session)
    await turn(agent, 'Resume A.')
    expect(boundary(ctx, agent)).toEqual({ start: 0, active: true })
    await compact(ctx, agent)
    await turn(agent, 'Check A.')
    expect(requestText(adapter).split('Version A')).toHaveLength(2)
    expect(requestText(adapter)).not.toContain('Version B')
    const log = agent.session.snapshotEvents()
    const floor = ctx.sessionProjections.restoreFloor(checkpoint)
    if (!floor) throw new Error('Missing task checkpoint')
    const project = (rows: typeof checkpoint, offset = SessionLogOffset(0)) => ctx.sessionProjections.restore(
      rows, log.slice(offset), offset, agent.session.header, agent.session.inheritedEventCount,
    ).checkpoint
    const key = Object.keys(checkpoint).find(name => name.startsWith('taskSkillPhase'))
    if (!key) throw new Error('Missing task projection')
    expect(project(checkpoint, floor)[key]).toEqual(project({})[key])
    await handle.dispose()
    await ctx.fiber.dispose()
    const resumed = new MockAdapter([
      toolCallResponse('tasks', 'select_skill_task', { action: 'list' }), textResponse('Listed.'),
      toolCallResponse('back', 'select_skill_task', { action: 'resume', task: 'B' }), textResponse('B again.'),
      textResponse('Check B.'),
      toolCallResponse('close', 'end_task_skill', { name: 'edition' }), textResponse('B complete.'),
      toolCallResponse('back-a', 'select_skill_task', { action: 'resume', task: 'A' }), textResponse('A resumes.'),
    ])
    ctx = await setup(home, resumed, config)
    mount()
    const restored = await ctx.agentLoop.resume(ctx, { resumeSessionId: agent.id, agentOptions })
    await turn(restored.agent, 'Which tasks are available?')
    expect(results(restored.agent).at(-1)?.text).toContain('"paused":[{"task":"B","skills":["edition"]}]')
    await turn(restored.agent, 'Back to B.')
    expect(boundary(ctx, restored.agent)).toEqual(second)
    await compact(ctx, restored.agent)
    await turn(restored.agent, 'Check B.')
    expect(requestText(resumed).split('Version B')).toHaveLength(2)
    expect(requestText(resumed)).not.toContain('Version A')
    await turn(restored.agent, 'Finish B.')
    expect(boundary(ctx, restored.agent)?.active).toBe(false)
    await turn(restored.agent, 'Return to A.')
    expect(boundary(ctx, restored.agent)).toEqual({ start: 0, active: true })
    await restored.dispose()
  } finally {
    await ctx.fiber.dispose()
    await rm(home, { recursive: true, force: true })
  }
})

it('restores other compacted instructions alongside direct invocations and publishes only complete originals', async () => {
  const home = await mkdtemp(join(tmpdir(), 'muse-task-history-'))
  const adapter = new MockAdapter([textResponse('A.'), textResponse('B.'), textResponse('C.')])
  const ctx = await setup(home, adapter, { taskSkills: ['*'], taskSkillLimit: 2 })
  try {
    const agent = await ctx.agentLoop.create(SessionId('several'), agentOptions, { cwd: home })
    const proof: { names: string[]; recovery: string }[] = []
    ctx.on('skills/task-history', ({ active, recovery }) => { proof.push({ names: active.map(s => s.name), recovery }) })
    await turn(agent, '/craft-a')
    await compact(ctx, agent)
    await turn(agent, '/craft-b')
    expect(requestText(adapter)).toContain(rules['craft-a'])
    expect(requestText(adapter)).toContain(rules['craft-b'])
    expect(proof.at(-1)?.recovery).toContain(rules['craft-a'])
    await turn(agent, '/craft-c')
    expect(proof.at(-1)).toEqual({ names: ['craft-b'], recovery: '' })
  } finally {
    await ctx.fiber.dispose()
    await rm(home, { recursive: true, force: true })
  }
})

it('uses only the selected fork prefix, including when its parent has moved on and closed', async () => {
  const home = await mkdtemp(join(tmpdir(), 'muse-task-prefix-'))
  const adapter = new MockAdapter([textResponse('Old.'), textResponse('Later.'), textResponse('Forked.'), textResponse('Recovered.')])
  const ctx = await setup(home, adapter, { taskSkills: ['*'] })
  try {
    const parent = await ctx.agentLoop.createAgent(ctx, { sessionId: SessionId('parent'), agentOptions, meta: { cwd: home } })
    await turn(parent.agent, '/craft-a')
    const seed = parent.agent.session.snapshotEvents()
    const from = parent.agent.id
    await turn(parent.agent, '/craft-b')
    await parent.dispose()
    const child = await ctx.agents.create({ sessionId: SessionId('child'), agentOptions,
      seed, inheritedEventCount: SessionLogOffset(seed.length), meta: { isSeeded: true, cwd: home } })
    emitAgentEvent(ctx, child.agent, 'session/fork-created', { from, inherited: SessionLogOffset(0), seed })
    expect(boundary(ctx, child.agent)?.from).toEqual({ id: from, start: 0, providers: ['runtime'] })
    await turn(child.agent, 'Continue at this point.')
    expect(boundary(ctx, child.agent)).toEqual({ start: seed.length, active: true })
    await compact(ctx, child.agent)
    await turn(child.agent, 'Continue again.')
    expect(requestText(adapter).split(rules['craft-a'])).toHaveLength(2)
    expect(requestText(adapter)).not.toContain(rules['craft-b'])
    await child.dispose()
  } finally {
    await ctx.fiber.dispose()
    await rm(home, { recursive: true, force: true })
  }
})

it.each(['allowed', 'revoked', 'changed', 'moved', 'replaced', 'missing', 'corrupt'] as const)(
  'rechecks workspace references before adopting a task (%s)', async (outcome) => {
    const home = await mkdtemp(join(tmpdir(), 'muse-task-source-'))
    let reference = ''
    const adapter = new MockAdapter([
      textResponse('Source.'), textResponse('Private.'),
      toolCallResponse('list', 'select_skill_task', { action: 'sources' }), textResponse('Offered.'),
      ...(outcome === 'changed' ? [textResponse('Edited.')] : []),
      () => toolCallResponse('resume', 'select_skill_task', { action: 'continue', task: reference }),
      textResponse('Checked.'),
    ])
    const ctx = await setup(home, adapter, { taskSkills: ['*'] })
    try {
      const first = await ctx.agentLoop.create(SessionId('source-never-share-this-id'), agentOptions, { cwd: home })
      const hidden = await ctx.agentLoop.create(SessionId('private-never-share-this-id'), agentOptions, { cwd: home })
      const target = await ctx.agentLoop.create(SessionId('recipient'), agentOptions, { cwd: home })
      const checks: string[] = []
      let phase: 'listing' | 'selection' = 'listing'
      ctx.on('session/workspace-sources', ({ agent }) => {
        if (agent !== target) return undefined
        return {
          ids: phase === 'selection' && outcome === 'moved' ? [] : [first.id, hidden.id],
          async inspect(id, read) {
            if (phase === 'selection' && outcome === 'corrupt') throw new Error('Untrusted storage error ' + first.id)
            if (phase === 'selection' && outcome === 'missing') return undefined
            return read(id === first.id ? first.session : hidden.session)
          },
        }
      })
      ctx.on('skills/task-access', ({ scope }) => scope === target ? async (from) => {
        checks.push(from.id)
        return from.id === first.id && (phase === 'listing' || outcome !== 'revoked')
      } : undefined)
      await turn(first, '/craft-a')
      await turn(hidden, '/craft-c')
      await turn(target, 'Find my project from another conversation.')
      const page = results(target).at(-1)?.text ?? ''
      expect(page).toContain('"skills":["craft-a"]')
      expect(page).not.toContain('craft-c')
      expect(page).not.toContain(first.id)
      expect(page).not.toContain(hidden.id)
      expect(page).not.toContain(rules['craft-a'])
      reference = page.match(/"task":"([a-f0-9]{24})"/u)?.[1] ?? ''
      expect(reference).toHaveLength(24)
      phase = 'selection'
      if (outcome === 'changed') await turn(first, '/craft-b')
      if (outcome === 'replaced') reference = first.id
      await turn(target, 'Continue the selected project.')
      expect(checks.slice(0, 2)).toEqual([first.id, hidden.id])
      if (outcome === 'allowed') {
        expect(checks.at(-1)).toBe(first.id)
        expect(invoked(target)).toEqual(['craft-a'])
        expect(requestText(adapter).split(rules['craft-a'])).toHaveLength(2)
        expect(boundary(ctx, target)).toEqual({ start: 0, active: true })
      } else {
        expect(results(target).at(-1)?.error).toBe(true)
        expect(results(target).at(-1)?.text).not.toContain(first.id)
        expect(invoked(target)).toEqual([])
        expect(boundary(ctx, target)).toEqual({ start: 0, active: false })
      }
    } finally {
      await ctx.fiber.dispose()
      await rm(home, { recursive: true, force: true })
    }
  },
)

it('only scans a bounded page of eligible conversations and validates its cursor', async () => {
  const home = await mkdtemp(join(tmpdir(), 'muse-source-limit-'))
  let cursor = ''
  const adapter = new MockAdapter([
    textResponse('Source.'),
    toolCallResponse('list', 'select_skill_task', { action: 'sources' }), textResponse('Next.'),
    () => toolCallResponse('page', 'select_skill_task', { action: 'sources', cursor }), textResponse('Done.'),
    () => toolCallResponse('stale', 'select_skill_task', { action: 'sources', cursor }), textResponse('Expired.'),
  ])
  const ctx = await setup(home, adapter, { taskSkills: ['*'] })
  try {
    const source = await ctx.agentLoop.create(SessionId('original'), agentOptions, { cwd: home })
    const target = await ctx.agentLoop.create(SessionId('target'), agentOptions, { cwd: home })
    await turn(source, '/craft-a')
    let reads = 0
    ctx.on('session/workspace-sources', () => ({
      ids: [...Array.from({ length: 5 }, (_, i) => SessionId(`absent-${i}`)), source.id],
      async inspect(id, read) { reads++; return id === source.id ? read(source.session) : undefined },
    }))
    ctx.on('skills/task-access', () => async () => true)
    await turn(target, 'Find the source.')
    expect(reads).toBe(5)
    cursor = results(target).at(-1)?.text.match(/"nextCursor":"([a-f0-9]{24})"/u)?.[1] ?? ''
    expect(cursor).toHaveLength(24)
    await turn(target, 'Next page.')
    expect(reads).toBe(6)
    expect(results(target).at(-1)?.text).toContain('craft-a')
    await turn(target, 'Repeat a stale page.')
    expect(reads).toBe(6)
    expect(results(target).at(-1)?.error).toBe(true)
  } finally {
    await ctx.fiber.dispose()
    await rm(home, { recursive: true, force: true })
  }
})

it('does not guess from raw ids or silently create a missing task, and exposes the provider load diagnostic', async () => {
  const home = await mkdtemp(join(tmpdir(), 'muse-task-invalid-'))
  const adapter = new MockAdapter([
    toolCallResponse('begin', 'select_skill_task', { action: 'sources' }),
    toolCallResponse('unknown', 'select_skill_task', { action: 'resume', task: 'missing' }),
    toolCallResponse('invalid', 'select_skill_task', { action: 'new', task: '' }),
    toolCallResponse('unavailable', 'skill', { name: 'missing-skill' }),
    textResponse('No replacement.'),
  ])
  const ctx = await setup(home, adapter, { taskSkills: ['*'] })
  try {
    const target = await ctx.agentLoop.create(SessionId('unknown'), agentOptions, { cwd: home })
    ctx.on('skills/load-problem', ({ scope, name }) => scope === target && name === 'missing-skill'
      ? 'The requested edition is inaccessible. Check your access.' : undefined)
    await turn(target, 'Check the project.')
    expect(results(target).map(r => r.error)).toEqual([true, true, true, true])
    expect(results(target).at(-1)?.text).toContain('The requested edition is inaccessible.')
    const errors = target.session.snapshotEvents().flatMap(e => e.type === 'tool/result' ? [e.data.error?.code] : [])
    expect(errors).toEqual(['TASK_SOURCE_UNAVAILABLE', 'INVALID_ARGS', 'INVALID_ARGS', 'SKILL_UNAVAILABLE'])
    expect(boundary(ctx, target)).toEqual({ start: 0, active: false })
  } finally {
    await ctx.fiber.dispose()
    await rm(home, { recursive: true, force: true })
  }
})

it('keeps an older invocation without a provider field usable only with its matching digest', async () => {
  const home = await mkdtemp(join(tmpdir(), 'muse-task-historic-'))
  const adapter = new MockAdapter([textResponse('Loaded.'), textResponse('Continued.'), textResponse('No replacement.')])
  const ctx = await setup(home, adapter, { taskSkills: ['*'] })
  try {
    const unregister = ctx.skills.register(original)
    const parent = await ctx.agentLoop.create(SessionId('old-source'), agentOptions, { cwd: home })
    await turn(parent, '/craft-versioned')
    const seed = parent.session.snapshotEvents().map((event) => {
      if (event.type !== 'user/message' || event.data.source.kind !== 'skill-invocation') return event
      const { taskProvider: _provider, ...source } = event.data.source
      return { ...event, data: { ...event.data, source } }
    })
    for (const available of [true, false]) {
      const fork = await ctx.agents.create({ sessionId: SessionId(available ? 'original' : 'different'), agentOptions,
        seed, inheritedEventCount: SessionLogOffset(seed.length), meta: { isSeeded: true, cwd: home } })
      if (!available) {
        unregister()
        ctx.skills.register({ ...original, provider: 'different-provider' })
      }
      emitAgentEvent(ctx, fork.agent, 'session/fork-created', { from: parent.id, inherited: SessionLogOffset(0), seed })
      expect(boundary(ctx, fork.agent)?.from).toEqual({ id: parent.id, start: 0 })
      await turn(fork.agent, 'Resume.')
      expect(boundary(ctx, fork.agent)?.active).toBe(available)
      if (!available) expect(requestText(adapter)).toContain('The previously loaded version of "craft-versioned" is unavailable.')
      await fork.dispose()
    }
  } finally {
    await ctx.fiber.dispose()
    await rm(home, { recursive: true, force: true })
  }
})
