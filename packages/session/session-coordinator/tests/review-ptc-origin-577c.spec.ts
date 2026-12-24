import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Service, type Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { expect, it, onTestFinished, vi } from 'vitest'
import { z } from 'zod'
import { toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { latest } from '../src/ledger.ts'
import * as Main from '../src/main.ts'
import { setup, textResponse } from './fixture.ts'

const previous = ToolCallId('previous-main-proposal')
const current = ToolCallId('current-main-proposal')
const proof = z.object({ prefix: z.string(), action: z.string(), range: z.string(), review: z.string() })

type Runtime = Context['ptcRuntime']

class UncalledRuntime extends Service implements Runtime {
  readonly language = 'typescript'
  readonly isolation = 'fixture'
  readonly programFormat = 'function-body'
  readonly retainsState = false
  readonly executionInstructions = ''
  readonly sandboxMode = undefined
  readonly timeout = undefined

  constructor(ctx: Context) {
    super(ctx, 'ptcRuntime')
  }

  release(): Promise<void> {
    return Promise.resolve()
  }

  resolve(): never {
    throw new Error('The Main policy must reject the program before runtime admission')
  }

  async run(): Promise<never> {
    throw new Error('The Main policy must reject the program before evaluation')
  }
}

function request(key: string, episode: number) {
  return { request_key: key, human_review_episode: episode, title: '派工', instructions: '按原任务终审', reason: '安排合成工位' }
}

function ownerRequest(text: string) {
  return createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })
}

async function projectRoot() {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'muse-review-origin-'))
  const cleanup: { dispose?: () => Promise<void> } = {}
  onTestFinished(async () => {
    try { await cleanup.dispose?.() } finally { await rm(root, { recursive: true, force: true }) }
  })
  await writeFile(join(root, 'project_config.json'), '{"jubian_script_id":42}')
  return { root, cleanup }
}

it('keeps run_code from routing nested business tools in the ordinary Main preset', async () => {
  const { root, cleanup } = await projectRoot()
  const code = 'return await tools.coordinator_dispatch(' + JSON.stringify(request('nested-proposal', 1)) + ');'
  const host = await setup(root, [
    toolCallResponse(current, 'run_code', { code, description: 'Propose an episode to a worker' }),
    textResponse('ack'),
  ], undefined, { unattended: false }, async (ctx) => { await ctx.plugin(UncalledRuntime) })
  cleanup.dispose = () => host.ctx.fiber.dispose()
  const main = await host.makeAgent('ptc-origin-main', 'main-session', root)
  main.followup(ownerRequest('请分头独立制作第1到6集，成片由我本人终审。'))
  await main.whenIdle()

  const events = main.session.snapshotEvents()
  const outcome = events.filter(event => event.type === 'tool/result').find(event => event.data.message.toolCallId === current)
  const content = outcome?.data.message.content[0]
  expect(outcome?.data.message.isError).toBe(true)
  expect(content?.type === 'text' ? content.text : undefined).toContain('Main Session only routes tasks')
  expect(events.filter(event => event.type === 'tool/ptc-dispatch' || event.type === 'tool/ptc-dispatch-start')).toEqual([])
  expect(host.service.list(main.id)).toEqual([])
})

it.each([
  { label: 'ambiguous owner routing', text: '请把第1到6集分头逐集做成视频，成片由我本人终审。', checks: 1 },
  { label: 'direct owner routing', text: '请制作第1到6集，成片由我本人终审。', checks: 0 },
])('routes the current Main proposal with $label', async ({ text, checks }) => {
  const { root, cleanup } = await projectRoot()
  const firstInput = ownerRequest('请分头独立制作第1到6集，成片由我本人终审。')
  const latestInput = ownerRequest(text)
  const ownerProofs: string[] = []
  const proposed = new Set<string>()
  const reported = new Set<string>()
  const mainScope: { agent?: Agent } = {}
  const host = await setup(root, Array.from({ length: 30 }, () => (options) => {
    if (options.purpose === 'muse-review-owner') {
      const block = options.messages[0]?.content[0]
      if (block?.type !== 'text') throw new Error('Missing review evidence')
      const evidence = proof.parse(JSON.parse(block.text))
      ownerProofs.push(evidence.action)
      return textResponse(JSON.stringify({ evidence: {
        action: evidence.action, range: evidence.range, review: evidence.review,
        parts: [{ text: evidence.prefix, role: 'timing' }],
      } }))
    }
    if (options.sessionId !== mainScope.agent?.id) {
      const assignment = options.messages.findLast(message => message.role === 'user'
        && message.source?.kind === 'muse-coordination' && message.source.purpose === 'assignment')
      if (assignment?.source?.kind !== 'muse-coordination' || reported.has(assignment.source.taskId)) return textResponse('ack')
      reported.add(assignment.source.taskId)
      return toolCallResponse('worker-report', 'coordinator_report', {
        task_id: assignment.source.taskId, revision: assignment.source.revision, outcome: 'blocked', summary: '缺合成素材',
      })
    }
    const input = options.messages.findLast(message => message.role === 'user' && message.source?.kind === 'user')
    if (!input?.id || proposed.has(input.id)) return textResponse('ack')
    proposed.add(input.id)
    if (input.id === firstInput.id) return toolCallResponse(previous, 'coordinator_dispatch', request('wrong-episode', 7))
    if (input.id === latestInput.id) return toolCallResponse(current, 'coordinator_dispatch', request('current-proposal', 1))
    return textResponse('ack')
  }), undefined, { unattended: false })
  cleanup.dispose = async () => {
    await Promise.all(host.ctx.agents.list().map(agent => agent.whenIdle()))
    await host.ctx.fiber.dispose()
  }
  const main = await host.makeAgent('native-origin-main', 'main-session', root)
  mainScope.agent = main
  let stale: { rejected: boolean; tasks: number; checks: number } | undefined
  host.ctx.on('tools/execute', async (exec, next) => {
    const agent = exec.agent
    if (checks > 0 && agent && agent === main && exec.name === 'coordinator_dispatch' && exec.callId === current) {
      const replay = await executeModelToolFixture(host.ctx, {
        callId: previous, name: 'coordinator_dispatch', arguments: request('stale-proposal', 2), agent, signal: exec.signal,
      })
      stale = { rejected: replay.isError, tasks: host.service.list(agent.id).length, checks: ownerProofs.length }
    }
    return next()
  }, { prepend: true })

  main.followup(firstInput)
  await main.whenIdle()
  const first = main.session.snapshotEvents().filter(event => event.type === 'tool/result')
    .find(event => event.data.message.toolCallId === previous)
  expect(first?.data.message.isError).toBe(true)
  expect(host.service.list(main.id)).toEqual([])
  expect(ownerProofs).toEqual([])
  main.followup(latestInput)
  await main.whenIdle()

  const events = main.session.snapshotEvents()
  const owner = events.find(event => event.type === 'user/message' && event.data.id === latestInput.id)
  const outcome = events.filter(event => event.type === 'tool/result').find(event => event.data.message.toolCallId === current)
  expect(owner).toBeDefined()
  expect(outcome?.data.message.isError).toBe(false)
  expect(stale).toEqual(checks > 0 ? { rejected: true, tasks: 0, checks: 0 } : undefined)
  expect(ownerProofs).toHaveLength(checks)
  expect(host.service.list(main.id).map(latest)).toMatchObject([{
    key: 'current-proposal', sourceSeq: owner?.seq, humanReview: { project: 42, episode: 1 },
    reviewBasis: { sourceId: latestInput.id, firstEpisode: 1, lastEpisode: 6 },
  }])
})

it.each(['unbound history', 'later pause', 'user cancellation'] as const)(
  'does not infer or dispatch a review batch with %s',
  async (scenario) => {
    const { root, cleanup } = await projectRoot()
    const owner = ownerRequest('请把第1到6集分头逐集做成视频，成片由我本人终审。')
    const stop = ownerRequest('先暂停制作，等我检查。')
    let proposalSent = false
    let auxiliary = 0
    const host = await setup(root, Array.from({ length: 24 }, () => (options) => {
      if (options.purpose === 'muse-review-owner') {
        auxiliary++
        const block = options.messages[0]?.content[0]
        if (block?.type !== 'text') throw new Error('Missing review evidence')
        const evidence = proof.parse(JSON.parse(block.text))
        return textResponse(JSON.stringify({ evidence: {
          action: evidence.action, range: evidence.range, review: evidence.review,
          parts: [{ text: evidence.prefix, role: 'timing' }],
        } }))
      }
      if (proposalSent) return textResponse('ack')
      proposalSent = true
      return toolCallResponse(current, 'coordinator_dispatch', {
        ...request('review-window', 1), ...scenario === 'unbound history' ? { cwd: root } : {},
      })
    }), undefined, { unattended: false })
    cleanup.dispose = () => host.ctx.fiber.dispose()
    const main = scenario === 'unbound history'
      ? (await host.ctx.agents.create({
        sessionId: SessionId('unbound-review-main'),
        meta: { agentPreset: 'main-session' },
        agentOptions: { provider: 'mock', model: 'mock' },
        setup: async (scope) => { await scope.plugin(Main) },
      })).agent
      : await host.makeAgent('race-review-main', 'main-session', root)
    const read = host.ctx.sessionQuery.readSession.bind(host.ctx.sessionQuery)
    if (scenario === 'unbound history') {
      expect((await read(main.id)).session.cwd).toBeUndefined()
    } else {
      const entered = Promise.withResolvers<Awaited<ReturnType<typeof read>>>()
      const release = Promise.withResolvers<undefined>()
      let signal: AbortSignal | undefined
      let dispatchReads = 0
      host.ctx.on('tools/execute', (exec, next) => {
        if (exec.agent === main && exec.name === 'coordinator_dispatch' && exec.callId === current) signal = exec.signal
        return next()
      }, { prepend: true })
      const readBarrier = vi.spyOn(host.ctx.sessionQuery, 'readSession').mockImplementation(async (id) => {
        const snapshot = await read(id)
        if (id === main.id && signal !== undefined && ++dispatchReads === 2) {
          entered.resolve(snapshot)
          await release.promise
        }
        return snapshot
      })
      cleanup.dispose = async () => {
        release.resolve(undefined)
        try { await main.whenIdle() } finally {
          readBarrier.mockRestore()
          await host.ctx.fiber.dispose()
        }
      }
      main.followup(owner)
      const captured = await entered.promise
      try {
        const turn = captured.events.findLast(event => event.type === 'assistant/message')
        expect(turn?.data.message.content).toMatchObject([{ type: 'tool-call', id: current, name: 'coordinator_dispatch' }])
        expect(signal?.aborted).toBe(false)
        if (scenario === 'later pause') {
          main.followup(stop)
          expect(main.inbox.nextTurn.map(message => message.id)).toContain(stop.id)
          expect(signal?.aborted).toBe(false)
        } else {
          main.cancel({ kind: 'user' })
          expect(signal?.aborted).toBe(true)
        }
      } finally { release.resolve(undefined) }
    }
    if (scenario === 'unbound history') main.followup(owner)
    await main.whenIdle()

    const history = await read(main.id)
    const outcome = history.events.filter(event => event.type === 'tool/result')
      .find(event => event.data.message.toolCallId === current)
    expect(outcome?.data.message.isError).toBe(true)
    if (scenario === 'unbound history') {
      expect(history.events.filter(event => event.type === 'working-directory/change')).toEqual([])
    }
    expect(auxiliary).toBe(0)
    expect(host.service.list(main.id)).toEqual([])
    expect(host.ctx.agents.list().map(agent => agent.id)).toEqual([main.id])
  },
)
