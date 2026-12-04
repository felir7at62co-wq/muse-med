/** Offline production-stop checks over real Sessions and the registered Agent driver. */
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import Llm, { createUserMessage, type MessageSource } from '@deepseek-ai/dsh-llm'
import SessionStore, { Session, SessionId } from '@deepseek-ai/dsh-session'
import Projections from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import Tools from '@deepseek-ai/dsh-tools'
import { defineContentToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as NativeExecutor from '@deepseek-ai/dsh-tool-executor-native'
import GoalService from '@deepseek-ai/dsh-goal'
import { expect, it, onTestFinished, vi } from 'vitest'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { JubianProductionScope } from '../src/production-scope.ts'

async function harness(script = [textResponse('已暂停，可查询已有结果。'), textResponse('在原范围内继续。')] as ConstructorParameters<typeof MockAdapter>[0]) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(Llm)
  await ctx.plugin(SessionStore)
  await ctx.plugin(Projections)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(Tools)
  await ctx.plugin(NativeExecutor)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, { agents: [] })
  await ctx.plugin(JubianProductionScope)
  const adapter = new MockAdapter(script)
  ctx.llm.registerAdapter(['mock'], adapter)
  const agent = await ctx.agentLoop.create(SessionId('scope-parent'), { provider: 'mock', model: 'mock' })
  return { ctx, adapter, agent, scope: ctx.jubianProductionScope }
}

function append(session: Session, text: string, source: MessageSource = { kind: 'user' }) {
  session.append('user/message', createUserMessage({ content: [{ type: 'text', text }], source }), { surfaceOp: 'append' })
}

it('leaves the choice of episodes to the Agent once the user names a range', async () => {
  const { scope, agent } = await harness()
  append(agent.session, '请制作第6–10集。')
  append(agent.session, '任务完成，继续生成第16–30集', { kind: 'jubian-generation-watch', form: 'notice', summary: '已完成' })
  expect(scope.isPaused(agent)).toBe(false)
  expect(() => { scope.assertNotPaused(agent) }).not.toThrow()
})

it.each(['继续制作第16–18集。', '第6–10集', '做第6–10集，之前第11–30集已经完成；不要逐集询问。', '只做第2,4,8集', '只做第2，4，8集', '那就做第十六集吧'])(
  'restarts a stopped production on an explicit request naming episodes: %s', async (instruction) => {
    const { scope, agent } = await harness()
    append(agent.session, '暂停。')
    append(agent.session, instruction)
    expect(() => { scope.assertNotPaused(agent) }).not.toThrow()
  })

it.each(['请再制作5集。', '用户授权做第16–30集？', '例如“制作第16–30集”只是引用，不是我的要求。', '第15集已经完成。', '第6–10集的字幕再大一点',
  'Submit approved card 916953. The historical task has the previous episode ID 400.'])(
  'keeps production stopped when the message only counts, asks, quotes or recalls episodes: %s', async (instruction) => {
    const { scope, agent } = await harness()
    append(agent.session, '暂停。')
    append(agent.session, instruction)
    expect(() => { scope.assertNotPaused(agent) }).toThrow(expect.objectContaining({ code: 'PRODUCTION_PAUSED' }))
  })

it('reads the current root stop for a preexisting child and after projection restoration', async () => {
  const { ctx, scope, agent, adapter } = await harness()
  append(agent.session, '制作第6–10集。')
  const handle = await ctx.agents.create({ sessionId: SessionId('scope-child'), agentOptions: { provider: 'mock', model: 'mock' },
    meta: { origin: 'subagent', parentSession: agent.session.id } })
  const child = handle.agent
  append(child.session, '制作第1–30集。')
  expect(() => { scope.assertNotPaused(child) }).not.toThrow()
  append(agent.session, '暂停。')
  expect(() => { scope.assertNotPaused(child) }).toThrow(expect.objectContaining({ code: 'PRODUCTION_PAUSED' }))
  append(child.session, '继续制作第1–30集。')
  expect(() => { scope.assertNotPaused(child) }).toThrow(expect.objectContaining({ code: 'PRODUCTION_PAUSED' }))
  child.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '继续制作第15集' }] }))
  await child.whenIdle()
  expect(adapter.requests).toHaveLength(0)
  const restored = Session.create(agent.id, agent.session.snapshotEvents(), agent.session.header)
  expect(scope.isPaused({ ...agent, session: restored })).toBe(true)
  append(agent.session, '继续，全部提交。')
  expect(() => { scope.assertNotPaused(child) }).not.toThrow()
})

it('retains a user stop from the actual Agent cancellation event', async () => {
  const { agent, scope, adapter } = await harness(['hang'])
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '制作第6–15集。' }] }))
  await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })
  agent.cancel({ kind: 'user' })
  await agent.whenIdle()
  expect(scope.isPaused(agent)).toBe(true)
  expect(() => { scope.assertNotPaused(agent) }).toThrow(expect.objectContaining({ code: 'PRODUCTION_PAUSED' }))
})

it('keeps background and delegated generation paused with the root goal', async () => {
  const { ctx, agent, scope } = await harness()
  await ctx.plugin(GoalService)
  append(agent.session, '制作第6–15集。')
  const goal = ctx.goals.create(agent, { objective: 'Finish the authorized episodes', maxGoalRounds: 5 })
  const paused = ctx.goals.pause(agent, { id: goal.id, revision: goal.revision })
  expect(() => { scope.assertNotPaused(agent) }).toThrow(expect.objectContaining({ code: 'PRODUCTION_PAUSED' }))
  ctx.goals.resume(agent, { id: paused.id, revision: paused.revision })
  expect(() => { scope.assertNotPaused(agent) }).not.toThrow()
})

it('observes a queued pause before the parent admits it and cannot resume from a queued grant', async () => {
  const { scope, agent } = await harness()
  append(agent.session, '制作第6–15集。')
  agent.inbox.append('next-turn', createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '暂停全部制作' }] }))
  agent.inbox.append('next-turn', createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '继续第16–30集' }] }))
  expect(() => { scope.assertNotPaused(agent) }).toThrow(expect.objectContaining({ code: 'PRODUCTION_PAUSED' }))
})

it.each(['停', '先停', '请先暂停', '停一下', '暂停全部制作', '取消', '不要继续', '别继续'])('honors the direct stop instruction %s', async (text) => {
  const { agent, scope } = await harness()
  append(agent.session, '制作第6–15集。')
  append(agent.session, text)
  expect(() => { scope.assertNotPaused(agent) }).toThrow(expect.objectContaining({ code: 'PRODUCTION_PAUSED' }))
})

it('pauses an automatic notice before a model request but still answers a real user', async () => {
  const { ctx, scope, agent, adapter } = await harness()
  const send = async (text: string, source: MessageSource) => {
    const idle = new Promise<void>((resolve) => {
      const dispose = ctx.on('agent/status', ({ agent: changed, status }) => {
        if (changed === agent && status === 'idle') { dispose(); resolve() }
      })
    })
    agent.followup(createUserMessage({ source, content: [{ type: 'text', text }] }))
    await idle
  }
  append(agent.session, '制作第6–15集。')
  append(agent.session, '暂停。')
  await send('第15集已经完成，继续制作。', { kind: 'jubian-generation-watch', form: 'notice', summary: '生成完成' })
  expect(adapter.requests).toHaveLength(0)
  await send('现在状态怎么样？', { kind: 'user' })
  expect(adapter.requests).toHaveLength(1)
  expect(scope.isPaused(agent)).toBe(true)
  await send('继续，全部提交。', { kind: 'user' })
  expect(scope.isPaused(agent)).toBe(false)
})


it.each(['第十集先不要生成', '第十集不用做了', '暂时不要生成第十集', 'Do not generate episode 10', "Episode 10: don't generate it"])(
  'keeps a production refusal from authorizing its episode: %s', async (instruction) => {
    const { scope, agent } = await harness()
    append(agent.session, '制作第6–15集。')
    append(agent.session, instruction)
    expect(() => { scope.assertNotPaused(agent) }).toThrow(expect.objectContaining({ code: 'PRODUCTION_PAUSED' }))
    const restored = Session.create(agent.id, agent.session.snapshotEvents(), agent.session.header)
    expect(scope.isPaused({ ...agent, session: restored })).toBe(true)
  })

it.each(['继续吗？', '继续吗', '可以恢复么', '是否恢复制作？', 'Continue?', 'Can we resume?'])(
  'requires a resume instruction rather than a question: %s', async (question) => {
    const { scope, agent } = await harness()
    append(agent.session, '制作第6–15集。')
    append(agent.session, '暂停。')
    append(agent.session, question)
    expect(() => { scope.assertNotPaused(agent) }).toThrow(expect.objectContaining({ code: 'PRODUCTION_PAUSED' }))
  })


it('keeps an episode-first refusal in a later comma-separated clause', async () => {
  const { scope, agent } = await harness()
  append(agent.session, '制作第6–15集，第十集先不要生成。')
  expect(() => { scope.assertNotPaused(agent) }).toThrow(expect.objectContaining({ code: 'PRODUCTION_PAUSED' }))
})


it('finishes a human query after a tool read while keeping the following notice paused', async () => {
  const { ctx, agent, scope, adapter } = await harness([
    toolCallResponse('read-paused-state', 'read_state', {}), textResponse('制作仍暂停，已有任务已完成。'),
  ])
  const read = vi.fn(async () => [{ type: 'text' as const, text: 'Existing task complete' }])
  ctx.tools.register(defineContentToolFixture({ name: 'read_state', description: '', parameters: {}, execute: read }))
  append(agent.session, '制作第6–15集。')
  append(agent.session, '暂停。')
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '查一下已有任务状态。' }] }))
  await agent.whenIdle()
  expect(read).toHaveBeenCalledTimes(1)
  expect(adapter.requests).toHaveLength(2)
  expect(agent.session.deriveMessages().at(-1)?.content).toEqual([{ type: 'text', text: '制作仍暂停，已有任务已完成。' }])
  expect(scope.isPaused(agent)).toBe(true)
  agent.followup(createUserMessage({ source: { kind: 'jubian-generation-watch', form: 'notice', summary: '完成' },
    content: [{ type: 'text', text: '已有任务完成，继续制作。' }] }))
  await agent.whenIdle()
  expect(adapter.requests).toHaveLength(2)
})

it('refuses production when a child cannot reach its root conversation', async () => {
  const { ctx, scope } = await harness()
  const create = async (id: string, parent: string) => (await ctx.agents.create({ sessionId: SessionId(id),
    agentOptions: { provider: 'mock', model: 'mock' }, meta: { origin: 'subagent', parentSession: SessionId(parent) } })).agent
  const orphan = await create('orphan-child', 'missing-parent')
  expect(() => { scope.assertNotPaused(orphan) }).toThrow(expect.objectContaining({ code: 'PRODUCTION_SCOPE_UNAVAILABLE' }))
  const first = await create('cycle-a', 'cycle-b')
  await create('cycle-b', 'cycle-a')
  expect(() => { scope.isPaused(first) }).toThrow(expect.objectContaining({ code: 'PRODUCTION_SCOPE_UNAVAILABLE' }))
})

it('lets an automatic notice continue while the user has not stopped, and a queued notice cannot stop work', async () => {
  const { agent, scope, adapter } = await harness([textResponse('继续处理。'), textResponse('继续处理。')])
  const notice = (text: string) => createUserMessage({ source: { kind: 'jubian-generation-watch', form: 'notice', summary: '完成' },
    content: [{ type: 'text', text }] })
  agent.inbox.append('next-turn', notice('暂停。'))
  expect(scope.isPaused(agent)).toBe(false)
  agent.followup(notice('已有任务完成。'))
  await agent.whenIdle()
  // The queued notice and the follow-up each run a model request because nothing is paused.
  expect(adapter.requests).toHaveLength(2)
})
