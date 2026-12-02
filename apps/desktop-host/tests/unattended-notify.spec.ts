/** Unattended runs reach a person through a saved IM target only when the agent, or the fallback, decides it must. */
import { Context } from '@deepseek-ai/cordis'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import Tools from '@deepseek-ai/dsh-tools'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import Llm, { ToolCallId } from '@deepseek-ai/dsh-llm'
import Sessions, { SessionId } from '@deepseek-ai/dsh-session'
import Projections from '@deepseek-ai/dsh-session-projection'
import Agents from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { expect, it, onTestFinished, vi } from 'vitest'
import * as Notify from '../src/unattended-notify.ts'

type Sent = { botId: string; targetId: string; text: string; format?: string }

async function host(config: Notify.Config, coordinator?: unknown, activity?: unknown, delivered = true, notice?: object) {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(Tools)
  await ctx.plugin(NativeToolExecutor)
  const sent: Sent[] = []
  ctx.provide('dshIm' as never, {
    ...notice,
    send: async (botId: string, targetId: string, text: string, options?: { format?: string }) => {
      sent.push({ botId, targetId, text, ...(options?.format === undefined ? {} : { format: options.format }) })
      return { sent: delivered }
    },
  } as never)
  if (activity !== undefined) ctx.provide('sessionActivity' as never, activity as never)
  if (coordinator !== undefined) ctx.provide('sessionCoordinator' as never, coordinator as never)
  await ctx.plugin(Notify, config)
  return { ctx, sent }
}

function coordinatorWith(unattended: boolean, tasks: readonly Notify.CoordinationTask[]) {
  const next = Promise.withResolvers<readonly Notify.CoordinationTask[]>()
  let current = tasks
  return {
    mode: { unattended },
    list() { return current },
    update(tasks: readonly Notify.CoordinationTask[]) {
      current = tasks
      next.resolve(tasks)
    },
    async *watchMain(signal: AbortSignal) {
      yield 'main-session'
      await new Promise((resolve) => { signal.addEventListener('abort', resolve, { once: true }) })
    },
    async *watch(_main: string, signal: AbortSignal) {
      yield tasks
      const aborted = new Promise<undefined>((resolve) => {
        signal.addEventListener('abort', () => { resolve(undefined) }, { once: true })
      })
      const updated = await Promise.race([next.promise, aborted])
      if (updated !== undefined) yield updated
      await aborted
    },
  }
}

const marked = (at: number) => ({ id: 'task-21', title: '听宝第21集', owner: 'main-session', createdAt: 0,
  attempts: [{ sessionId: 'worker-1', status: 'blocked', attention: { reason: '剧变登录失效，重派后仍失败', at } }] })

it('stays inactive without a saved delivery target', async () => {
  const { ctx, sent } = await host({})
  const result = await executeModelToolFixture(ctx, { name: 'muse_notify', callId: ToolCallId('no-target'),
    arguments: { title: 't', message: 'm' }, signal: new AbortController().signal })
  expect(result.isError).toBe(true)
  expect(sent).toEqual([])
})

it('sends the agent notice as Markdown to the configured bot and target', async () => {
  const { ctx, sent } = await host({ botId: 'bot_1', targetId: 'production-alerts' })
  const result = await executeModelToolFixture(ctx, { name: 'muse_notify', callId: ToolCallId('notice'),
    arguments: { title: '第12集卡在剧变登录失效', message: '已重试 3 次；请重新登录剧变后回复「继续」。' },
    signal: new AbortController().signal })
  expect(result.isError, JSON.stringify(result.content)).toBe(false)
  expect(sent).toHaveLength(1)
  expect(sent[0]).toMatchObject({ botId: 'bot_1', targetId: 'production-alerts', format: 'markdown' })
  expect(sent[0]!.text).toContain('第12集卡在剧变登录失效')
  expect(sent[0]!.text).toContain('请重新登录剧变')
})

it.each([
  ['quoted', '引用此通知'], ['unavailable', '关联未保存'], ['one-way', '在 Muse 原会话中回复'],
  ['unknown', '暂勿重发'],
])('sends from the actual Agent Session and reports %s without resending', async (replyRouting, expected) => {
  const sendSessionNotice = vi.fn(async () => {
    if (replyRouting === 'unknown') throw Object.assign(new Error('receipt missing'), { code: 'send-result-unknown' })
    return { sent: true, replyRouting }
  })
  const { ctx, sent } = await host({ botId: 'bot_1', targetId: 'alerts' }, undefined, undefined, true, { sendSessionNotice })
  await ctx.plugin(Llm)
  await ctx.plugin(Sessions)
  await ctx.plugin(Projections)
  await ctx.plugin(Agents)
  await ctx.plugin(AgentLoop, { agents: [] }).await()
  const agent = await ctx.agentLoop.create(SessionId('origin'), { provider: 'offline', model: 'offline' })
  const signal = new AbortController().signal
  const result = await executeModelToolFixture(ctx, { name: 'muse_notify', callId: ToolCallId('checked'), agent,
    arguments: { title: '重新登录', message: '另一会话写在正文中也不能改变路由' }, signal })
  expect(JSON.stringify(result.content)).toContain(expected)
  expect(sendSessionNotice).toHaveBeenCalledExactlyOnceWith('bot_1', 'alerts', expect.any(String),
    expect.objectContaining({ sessionId: 'origin', format: 'markdown' }))
  expect(sent).toEqual([])
})

it('notifies once for an attention mark nobody was told about', async () => {
  const { sent } = await host({ botId: 'bot_1', targetId: 'alerts', fallbackMinutes: 1 },
    coordinatorWith(true, [marked(Date.now() - 2 * 60_000)]))
  await vi.waitFor(() => { expect(sent).toHaveLength(1) })
  expect(sent[0]!.text).toContain('听宝第21集')
  expect(sent[0]!.text).toContain('剧变登录失效')
  await new Promise(resolve => setTimeout(resolve, 50))
  expect(sent).toHaveLength(1)
})

it('leaves attended deployments to the people already watching', async () => {
  const { sent } = await host({ botId: 'bot_1', targetId: 'alerts', fallbackMinutes: 1 },
    coordinatorWith(false, [marked(Date.now() - 2 * 60_000)]))
  await new Promise(resolve => setTimeout(resolve, 50))
  expect(sent).toEqual([])
})

it('omits the fallback when the task starts a new revision during the grace period', async () => {
  vi.useFakeTimers()
  onTestFinished(() => { vi.useRealTimers() })
  const task = marked(Date.now())
  const coordinator = coordinatorWith(true, [task])
  const { sent } = await host({ botId: 'bot_1', targetId: 'alerts', fallbackMinutes: 1 }, coordinator)
  await vi.advanceTimersByTimeAsync(30_000)
  expect(sent).toEqual([])

  coordinator.update([{ ...task, attempts: [...task.attempts, { sessionId: 'worker-2' }] }])
  await vi.advanceTimersByTimeAsync(30_000)
  expect(sent).toEqual([])
})

it('reads attention only from the latest revision', () => {
  const task = marked(5)
  expect(Notify.attentionTasks([task as never])).toEqual([
    { key: 'task-21:5', title: '听宝第21集', sessionId: 'worker-1', reason: '剧变登录失效，重派后仍失败', at: 5 }])
  const resolved = { ...task, attempts: [...task.attempts, { sessionId: 'worker-2', status: 'running' }] }
  expect(Notify.attentionTasks([resolved as never])).toEqual([])
})

const running = { id: 'task-7', title: '裴总第3集', owner: 'main-session', createdAt: 0,
  attempts: [{ sessionId: 'worker-7', status: 'running' }] }

it.each([
  ['a status line', { describe: async () => 'Running for 21 min · last tool jubian_watch' }, '当前状态：Running for 21 min · last tool jubian_watch'],
  ['no activity service', undefined, undefined],
  ['an activity service without describe', {}, undefined],
  ['a failed status read', { describe: async () => { throw new Error('gone') } }, undefined],
])('sends one stall notice for a running task with no activity, with %s', async (_label, activity, line) => {
  vi.useFakeTimers()
  onTestFinished(() => { vi.useRealTimers() })
  const { sent } = await host({ botId: 'bot_1', targetId: 'alerts', stallMinutes: 2 }, coordinatorWith(true, [running]), activity)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(sent).toEqual([])
  await vi.advanceTimersByTimeAsync(3 * 60_000)
  expect(sent).toHaveLength(1)
  expect(sent[0]!.text).toContain('任务疑似卡住：裴总第3集')
  expect(sent[0]!.text).toContain('worker-7')
  if (line === undefined) expect(sent[0]!.text).not.toContain('当前状态')
  else expect(sent[0]!.text).toContain(line)
  await vi.advanceTimersByTimeAsync(10 * 60_000)
  expect(sent).toHaveLength(1)
})

it('stays quiet while the running Session keeps recording events', async () => {
  vi.useFakeTimers()
  onTestFinished(() => { vi.useRealTimers() })
  const { ctx, sent } = await host({ botId: 'bot_1', targetId: 'alerts', stallMinutes: 2 }, coordinatorWith(true, [running]))
  for (let minute = 0; minute < 6; minute++) {
    ctx.emit('session/event' as never, { id: 'worker-7' } as never, { type: 'tool/result' } as never)
    await vi.advanceTimersByTimeAsync(60_000)
  }
  expect(sent).toEqual([])
})

it.each([
  ['disabled', { stallMinutes: 0 }, true, true],
  ['attended', {}, false, true],
  ['undelivered', { stallMinutes: 1 }, true, false],
])('sends no stall notice when %s', async (_label, extra, unattended, delivered) => {
  vi.useFakeTimers()
  onTestFinished(() => { vi.useRealTimers() })
  const { sent } = await host({ botId: 'bot_1', targetId: 'alerts', ...extra }, coordinatorWith(unattended, [running]), undefined, delivered)
  await vi.advanceTimersByTimeAsync(60 * 60_000)
  expect(sent.length).toBe(delivered ? 0 : 1)
})

it('reads running Sessions only from the latest revision', () => {
  expect(Notify.runningTasks([running, marked(5),
    { id: 'empty', title: 'x', attempts: [] }])).toEqual([{ title: '裴总第3集', sessionId: 'worker-7' }])
})

it('leaves silent running work to automatic recovery and escalates only a later attention mark by default', async () => {
  vi.useFakeTimers()
  onTestFinished(() => { vi.useRealTimers() })
  const coordinator = coordinatorWith(true, [running])
  const { sent } = await host({ botId: 'bot_1', targetId: 'alerts' }, coordinator)
  await vi.advanceTimersByTimeAsync(90 * 60_000)
  expect(sent).toEqual([])
  coordinator.update([marked(Date.now())])
  await vi.advanceTimersByTimeAsync(15 * 60_000)
  expect(sent).toHaveLength(1)
  expect(sent[0]!.text).toContain('剧变登录失效')
})
