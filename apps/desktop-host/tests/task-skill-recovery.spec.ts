/** Exercise the short-drama phase rules through real compaction, persistence and model requests. */
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse as parseYaml } from 'yaml'
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import BasicCompaction from '@deepseek-ai/dsh-compaction-basic'
import LocalFs from '@deepseek-ai/dsh-fs-local'
import Llm, { createUserMessage } from '@deepseek-ai/dsh-llm'
import Sessions, { SessionId } from '@deepseek-ai/dsh-session'
import * as Jsonl from '@deepseek-ai/dsh-session-persistence-jsonl'
import Projections from '@deepseek-ai/dsh-session-projection'
import Skills, { renderSkillContent } from '@deepseek-ai/dsh-skill'
import * as SkillFiles from '@deepseek-ai/dsh-skill-filesystem'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import * as NativeExecutor from '@deepseek-ai/dsh-tool-executor-native'
import * as ToolOffice from '@deepseek-ai/dsh-tool-office'
import * as ToolSkill from '@deepseek-ai/dsh-tool-skill'
import Tools, { defineTool } from '@deepseek-ai/dsh-tools'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import { MockAdapter, textResponse, toolCallResponse } from '../../../packages/core/agent-loop/tests/mock-adapter.ts'
import * as Craft from '../src/craft.ts'
import * as EditingPolicy from '../src/editing-policy.ts'

const binding = 'muse-bind-existing-assets'
const rule = '逐字保留原对白、站位、动作、镜头顺序'
const wordRule = 'assigning paragraph `.text` destroys run formatting'
const agentOptions = { provider: 'mock', model: 'editing' }

async function setup(
  home: string, adapter: MockAdapter, overrides?: Pick<ToolSkill.Config, 'taskSkills' | 'taskSkillMaxChars'>,
  variant: 'short-drama' | 'short-drama-v2' = 'short-drama',
) {
  // The preset keeps every loaded skill; '*' stands for all of them, the binding skill included.
  const yaml = await readFile(new URL(`../presets/${variant}/agent.cordis.yml`, import.meta.url), 'utf8')
  const preset = parseYaml(yaml, { customTags: [{ tag: 'tag:yaml.org,2002:js', resolve: (text: string) => text }] }) as { id: string; config?: ToolSkill.Config }[]
  const selected = preset.find(row => row.id === 'tool-skill')?.config
  if (!selected?.taskSkills?.includes('*') || selected.taskSkillMaxChars === undefined || selected.taskSkillLimit === undefined) {
    throw new Error('Missing short-drama task skill configuration')
  }
  const customSkillDirs = [new URL('../skills/', import.meta.url), new URL('../../../packages/skill/skill-office/assets/', import.meta.url)].map(url => fileURLToPath(url))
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
    await ctx.plugin(SkillFiles, { includeDefaultRoots: false, watch: false, customSkillDirs })
    if (variant === 'short-drama-v2') await ctx.plugin(Craft).await()
    else await ctx.plugin(EditingPolicy).await()
    await ctx.plugin(ToolSkill, {
      scopedCatalogOwner: selected.scopedCatalogOwner ?? false,
      taskSkills: overrides?.taskSkills ?? selected.taskSkills,
      taskSkillMaxChars: overrides?.taskSkillMaxChars ?? selected.taskSkillMaxChars,
      taskSkillLimit: selected.taskSkillLimit,
    }).await()
    ctx.llm.registerAdapter(['mock'], adapter)
    ctx.llm.registerAdapter(['summary'], new MockAdapter(Array.from({ length: 6 }, () => textResponse('已保存第一集的工作进度。'))))
    return ctx
  } catch (error) {
    await ctx.fiber.dispose()
    throw error
  }
}

async function turn(agent: Agent, text: string) {
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
  await agent.whenIdle()
  expect(agent.session.snapshotEvents().at(-1)).toMatchObject({ type: 'turn/end', data: { reason: { kind: 'completed' } } })
}

function requestText(adapter: MockAdapter) {
  const request = adapter.requests.at(-1)
  if (!request) throw new Error('Expected an actual model request')
  return request.messages.flatMap(message => message.content).filter(block => block.type === 'text').map(block => block.text).join('\n')
}

async function compact(ctx: Context, agent: Agent) {
  const result = await ctx.compaction.compactNow(agent, new AbortController().signal)
  expect(result).not.toBeNull()
  expect(agent.session.deriveMessages().some(message => message.source?.kind === 'compact-checkpoint')).toBe(true)
}

describe('short-drama task skills', () => {
  it('restores the skills in effect after repeated compaction and a cold reopen, keeps them together and releases one', async () => {
    const home = await mkdtemp(join(tmpdir(), 'muse-task-skill-'))
    const id = SessionId('episode-1')
    const first = new MockAdapter([toolCallResponse('bind', 'skill', { name: binding }), textResponse('已绑定素材。'),
      textResponse('继续核对。'), toolCallResponse('support', 'skill', { name: 'office' }), textResponse('已读取辅助技能。')])
    let ctx = await setup(home, first)
    try {
      let handle = await ctx.agentLoop.createAgent(ctx, { sessionId: id, agentOptions, meta: { cwd: home } })
      await turn(handle.agent, '只给成稿绑定素材，保留对白。')
      expect(requestText(first).split(rule)).toHaveLength(2)
      await compact(ctx, handle.agent)
      await turn(handle.agent, '继续。')
      expect(requestText(first).split(rule)).toHaveLength(2)
      await turn(handle.agent, '查一下辅助技能，继续当前工作。')
      await compact(ctx, handle.agent)
      const checkpoints = handle.agent.session.snapshotEvents().filter(event => event.type === 'compaction/end')
      expect(checkpoints).toHaveLength(2)
      await handle.dispose()
      await ctx.fiber.dispose()

      const next = new MockAdapter([textResponse('独立会话。'), textResponse('已继续绑定。'), textResponse('开始导出。'), textResponse('按导出规则继续。'),
        toolCallResponse('end', 'end_task_skill', { name: 'office-docx' }), textResponse('已结束导出。'),
        textResponse('新任务。')])
      ctx = await setup(home, next)
      handle = await ctx.agentLoop.resume(ctx, { resumeSessionId: id, agentOptions })
      const other = await ctx.agentLoop.create(SessionId('separate'), agentOptions, { cwd: home })
      await turn(other, '你好。')
      expect(requestText(next)).not.toContain(rule)
      await turn(handle.agent, '从上次继续。')
      expect(requestText(next).split(rule)).toHaveLength(2)
      await turn(handle.agent, '/office-docx')
      expect(requestText(next)).toContain(wordRule)
      await compact(ctx, handle.agent)
      await turn(handle.agent, '继续导出。')
      expect(requestText(next).split(wordRule)).toHaveLength(2)
      expect(requestText(next).split(rule)).toHaveLength(2)
      await turn(handle.agent, '这次导出结束。')
      expect(requestText(next)).not.toContain(wordRule)
      expect(requestText(next).split(rule)).toHaveLength(2)
      await compact(ctx, handle.agent)
      await turn(handle.agent, '讨论片名。')
      expect(requestText(next)).not.toContain(wordRule)
      expect(requestText(next).split(rule)).toHaveLength(2)
    } finally {
      await ctx.fiber.dispose()
      await rm(home, { recursive: true, force: true })
    }
  })

  it('asks for an explicit reload when the selected body exceeds the restoration budget or has changed', async () => {
    const home = await mkdtemp(join(tmpdir(), 'muse-task-skill-limit-'))
    const adapter = new MockAdapter(Array.from({ length: 4 }, () => textResponse('继续。')))
    const ctx = await setup(home, adapter, { taskSkillMaxChars: 512, taskSkills: ['draft-phase'] })
    try {
      const body = 'Original editing instruction. '.repeat(36)
      const release = ctx.skills.register({ name: 'draft-phase', source: 'runtime', description: 'Edit a draft.', content: body })
      const agent = await ctx.agentLoop.create(SessionId('draft'), agentOptions, { cwd: home })
      await turn(agent, '/draft-phase')
      await compact(ctx, agent)
      await turn(agent, '继续。')
      expect(requestText(adapter)).toContain('exceeds the recovery budget')
      expect(requestText(adapter)).not.toContain(body)
      release()
      ctx.skills.register({ name: 'draft-phase', source: 'runtime', description: 'Edit a draft.', content: 'New unselected instruction.' })
      await turn(agent, '继续。')
      expect(requestText(adapter)).toContain('previously loaded version of "draft-phase" is unavailable')
      expect(requestText(adapter)).not.toContain('exceeds the recovery budget')
      expect(requestText(adapter)).not.toContain('New unselected instruction.')
    } finally {
      await ctx.fiber.dispose()
      await rm(home, { recursive: true, force: true })
    }
  })

  it.each([
    ['short-drama', undefined, 0, true],
    ['short-drama-v2', undefined, 0, true],
    ['short-drama-v2', 20_000, 0, false],
    ['short-drama-v2', undefined, 5_000, false],
  ] as const)('respects the complete recovery budget for %s with limit %s and %i extra resource characters', async (variant, limit, extra, fits) => {
    const home = await mkdtemp(join(tmpdir(), 'muse-task-skill-boundary-'))
    const adapter = new MockAdapter([textResponse('已加载。'), textResponse('继续。')])
    const ctx = await setup(home, adapter, limit ? { taskSkillMaxChars: limit } : undefined, variant)
    try {
      const skill = {
        name: 'edge-method', provider: 'company-knowledge', source: 'runtime', description: 'Adapt a chapter.',
        resourceBase: { kind: 'opaque' as const, description: 'read chapter.md and style.md' + 'x'.repeat(extra) },
        content: '正文😀'.repeat(5_000),
      }
      expect(skill.content).toHaveLength(20_000)
      ctx.skills.register(skill)
      const agent = await ctx.agentLoop.create(SessionId('boundary'), agentOptions, { cwd: home })
      await turn(agent, '/edge-method')
      const rendered = renderSkillContent(skill)
      expect(requestText(adapter).split(rendered)).toHaveLength(2)
      await compact(ctx, agent)
      await turn(agent, '继续。')
      const restored = requestText(adapter)
      if (fits) {
        expect(restored.split(rendered)).toHaveLength(2)
        expect(restored).not.toContain('exceeds the recovery budget')
      } else {
        expect(restored).toContain('exceeds the recovery budget')
        expect(restored).not.toContain('正文😀')
      }
    } finally {
      await ctx.fiber.dispose()
      await rm(home, { recursive: true, force: true })
    }
  })

  it('removes superseded skill bodies and notices while retaining tool pairs, original events and unrelated facts', async () => {
    const home = await mkdtemp(join(tmpdir(), 'muse-task-skill-history-'))
    const skill = { name: 'scene-method', description: 'Rewrite a scene.', content: 'Scene rule from version one.', source: 'runtime' }
    const adapter = new MockAdapter([
      toolCallResponse('first', 'skill', { name: skill.name }), toolCallResponse('again', 'skill', { name: skill.name }),
      textResponse('已读取。'), textResponse('暂不可用。'), textResponse('已恢复。'), textResponse('已更新。'), textResponse('继续。'),
      textResponse('显式恢复。'), toolCallResponse('end', 'end_task_skill', { name: skill.name }), textResponse('已结束。'),
    ])
    const ctx = await setup(home, adapter, undefined, 'short-drama-v2')
    try {
      let fact = 'unrelated fact </system-reminder>'
      ctx.systemPrompt.context({ name: 'unrelated', order: 1, text: () => fact })
      const release = ctx.skills.register(skill)
      const agent = await ctx.agentLoop.create(SessionId('history'), agentOptions, { cwd: home })
      const literal = '<skill_content name="scene-method">user quotation</skill_content>'
      await turn(agent, literal)
      expect(requestText(adapter).split(skill.content)).toHaveLength(2)
      release()
      await turn(agent, '继续。')
      const notice = 'previously loaded version of "scene-method" is unavailable'
      expect(requestText(adapter)).toContain(notice)
      expect(requestText(adapter)).not.toContain(skill.content)
      expect(requestText(adapter)).toContain(literal)
      const results = agent.session.deriveMessages().filter(message => message.role === 'tool')
      expect(results.map(result => result.toolCallId)).toEqual(['first', 'again'])
      const log = agent.session.snapshotEvents()
      const original = log.filter(event => event.type === 'tool/result' && event.surfaceOp === 'append')
      expect(original).toHaveLength(2)
      for (const event of original) {
        if (event.type !== 'tool/result') throw new Error('Expected logged tool result')
        const [body] = event.data.message.content
        expect(body?.type === 'text' && body.text).toContain(skill.content)
        const correction = log.find(item => item.type === 'compaction/prune' && item.data.shadowedSeqs.includes(event.seq))
        expect(correction?.data).toMatchObject({
          shadowedSeqs: [event.seq], shadowedTokenCount: ctx.tokenMeter.estimateMessage(event.data.message),
        })
      }
      ctx.skills.register(skill)
      await turn(agent, '恢复。')
      expect(requestText(adapter)).not.toContain(notice)
      expect(requestText(adapter).split(skill.content)).toHaveLength(2)
      fact = 'updated fact'
      await turn(agent, '工作目录变化。')
      expect(requestText(adapter)).toContain(fact)
      expect(requestText(adapter)).toContain('unrelated fact <\\/system-reminder>')
      expect(requestText(adapter).split(skill.content)).toHaveLength(2)
      const corrections = () => agent.session.snapshotEvents().filter(event => event.type === 'compaction/prune').length
      const before = corrections()
      await turn(agent, '继续。')
      expect(corrections()).toBe(before)
      await turn(agent, '/scene-method')
      expect(requestText(adapter).split(skill.content)).toHaveLength(2)
      await turn(agent, '结束该技能。')
      expect(requestText(adapter)).not.toContain(skill.content)
      expect(requestText(adapter)).toContain(literal)
      expect(requestText(adapter)).toContain(fact)
    } finally {
      await ctx.fiber.dispose()
      await rm(home, { recursive: true, force: true })
    }
  })

  it.each(['revocation', 'task switch'])('retains only verified company attachments for their task until %s', async (reason) => {
    const home = await mkdtemp(join(tmpdir(), 'muse-task-skill-attachment-'))
    const release = 'a'.repeat(64)
    const adapter = new MockAdapter([
      ...['ordinary', 'foreign', 'wrong-version', 'old', 'unrelated', 'valid']
        .map(page => toolCallResponse(page, 'muse_kb', { do: 'read', page })),
      textResponse('已读取。'), textResponse('继续同一任务。'),
      ...reason === 'task switch' ? [toolCallResponse('switch', 'select_skill_task', { action: 'new', task: 'second' })] : [],
      textResponse('已处理。'),
    ])
    const ctx = await setup(home, adapter, undefined, 'short-drama-v2')
    try {
      const revoke = ctx.skills.register({
        name: 'owner-method', provider: 'company-knowledge', source: 'company', description: 'Use references.',
        content: 'Owner instruction.', metadata: { knowledge: { release }, knowledgeRoots: ['1'.repeat(64)] },
      })
      ctx.tools.register(defineTool({
        name: 'muse_kb', description: 'Read a document.',
        parameters: { do: { type: 'string', required: true }, page: { type: 'string', required: true } },
        output: {
          schema: { type: 'string' }, render: (_args, text) => [{ type: 'text', text }], preserveBodyMeta: true,
          presentationMeta: args => args.page === 'ordinary' ? undefined : {
            kind: 'company-skill-attachment', release: args.page === 'wrong-version' ? 'b'.repeat(64) : release,
            taskStart: args.page === 'foreign' ? 42 : 0,
            ...args.page === 'old' ? {} : { roots: [args.page === 'unrelated' ? '2'.repeat(64) : '1'.repeat(64)] },
          },
        },
        async execute(args) { return `document-body-[${args.page}]` },
      }))
      const agent = await ctx.agentLoop.create(SessionId('attachment'), agentOptions, { cwd: home })
      await turn(agent, '/owner-method')
      await turn(agent, '继续。')
      expect(requestText(adapter)).toContain('document-body-[ordinary]')
      expect(requestText(adapter)).toContain('document-body-[valid]')
      expect(requestText(adapter)).not.toContain('document-body-[foreign]')
      expect(requestText(adapter)).not.toContain('document-body-[wrong-version]')
      expect(requestText(adapter)).not.toContain('document-body-[old]')
      expect(requestText(adapter)).not.toContain('document-body-[unrelated]')
      if (reason === 'revocation') revoke()
      await turn(agent, '继续检查。')
      expect(requestText(adapter)).toContain('document-body-[ordinary]')
      expect(requestText(adapter)).not.toContain('document-body-[valid]')
      expect(requestText(adapter)).not.toContain('Owner instruction.')
      const original = agent.session.snapshotEvents().filter(event => event.type === 'tool/result' && event.surfaceOp === 'append')
      expect(JSON.stringify(original)).toContain('document-body-[valid]')
    } finally {
      await ctx.fiber.dispose()
      await rm(home, { recursive: true, force: true })
    }
  })

  it('does not activate a newly mounted Office plugin when an old invocation is withdrawn', async () => {
    const home = await mkdtemp(join(tmpdir(), 'muse-task-skill-office-'))
    const adapter = new MockAdapter([
      textResponse('已加载。'), toolCallResponse('end', 'end_task_skill', { name: 'office-docx' }), textResponse('已结束。'),
      textResponse('继续。'), textResponse('已重新加载。'), textResponse('可以导出。'),
    ])
    const ctx = await setup(home, adapter)
    try {
      const agent = await ctx.agentLoop.create(SessionId('office'), agentOptions, { cwd: home })
      await turn(agent, '/office-docx')
      expect(requestText(adapter)).toContain(wordRule)
      await ctx.plugin(ToolOffice).await()
      const tools = () => adapter.requests.at(-1)?.tools?.map(tool => tool.name)
      await turn(agent, '结束这项导出工作。')
      await turn(agent, '继续。')
      expect(requestText(adapter)).not.toContain(wordRule)
      expect(tools()).not.toContain('office_render')
      await turn(agent, '/office-docx')
      await turn(agent, '导出。')
      expect(tools()).toContain('office_render')
    } finally {
      await ctx.fiber.dispose()
      await rm(home, { recursive: true, force: true })
    }
  })
})
