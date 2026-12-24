import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import type { JobOutcome } from '@deepseek-ai/dsh-jobs'
import type {} from '@deepseek-ai/dsh-schedule'
import { SessionId } from '@deepseek-ai/dsh-session'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { expect, it, onTestFinished, vi } from 'vitest'
import { toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import Coordinator from '../src/index.ts'
import { latest } from '../src/ledger.ts'
import * as Main from '../src/main.ts'
import type { AssignmentStatus, CoordinationTask } from '../src/types.ts'
import { setup, textResponse } from './fixture.ts'

const request = '请制作第2到4集视频，成片由我本人终审。'
const progress = '不打断，问一下现在做到哪一集了？'
const pause = '暂停制作，等我看过再说。'
const notes = { instructions: '只按原派工处理本集', reason: '核对原任务归属' }
const newSelection = { key: 'changed', modelId: 'fixture-model', modelName: 'Fixture model',
  platformId: 'fixture-platform', standardId: 1, resolution: '720p', genTypes: [1], ratios: ['16:9'],
  maxDurationSeconds: null, revision: 1 }

async function reviewHost(mode: 'park' | 'block' | 'settle' = 'park') {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'muse-review-restore-'))
  const entered = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<JobOutcome>()
  const mounted: { host?: Awaited<ReturnType<typeof setup>> } = {}
  onTestFinished(async () => {
    release.resolve({ status: 'completed' })
    try {
      if (mounted.host) {
        await Promise.all(mounted.host.ctx.agents.list().map(agent => agent.whenIdle()))
        await mounted.host.ctx.fiber.dispose()
      }
    } finally { await rm(root, { recursive: true, force: true }) }
  })
  await writeFile(join(root, 'project_config.json'), '{"jubian_script_id":42}')
  const assignments: string[] = []
  const seen = new Set<string>()
  const host = await setup(root, Array.from({ length: 40 }, () => (options) => {
    const original = options.messages.findLast(message => message.role === 'user'
      && message.source?.kind === 'muse-coordination' && message.source.purpose === 'assignment')
    if (original?.source?.kind !== 'muse-coordination') return textResponse('ack')
    const key = `${original.source.taskId}:${original.source.revision}`
    if (seen.has(key)) return textResponse('ack')
    seen.add(key)
    assignments.push(key)
    if (mode === 'block' && assignments.length === 1) {
      return toolCallResponse('hold-candidate', 'coordinator_report', {
        task_id: original.source.taskId, revision: original.source.revision, outcome: 'blocked', summary: '本集候选不可用',
      })
    }
    return textResponse('ack')
  }), undefined, { unattended: false, maxWorkers: 1 })
  mounted.host = host
  const owner = await host.ctx.agents.create({ sessionId: SessionId('review-owner'),
    meta: { cwd: root, agentPreset: 'main-session' }, agentOptions: { provider: 'mock', model: 'mock' },
    setup: async (scope) => { await scope.plugin(Main) },
  })
  const main = owner.agent
  let held = false
  host.ctx.on('agent/pre-step', ({ agent }, next) => {
    if (mode === 'park' && agent !== main && !held) {
      held = true
      host.ctx.jobs.start({ kind: 'bash', label: 'pending original candidate', owner: agent.id,
        run: () => ({ cancel() { release.resolve({ status: 'killed' }) }, done: release.promise }) })
      entered.resolve(undefined)
    }
    return next()
  })
  let serial = 0
  const invoke = (name: string, args: Record<string, string | number>, agent = main) =>
    executeToolFixture(host.ctx, { name, arguments: args, agent, signal: new AbortController().signal,
      callId: ToolCallId(`review-lifecycle-${++serial}`) })
  const dispatch = (episode: number) => invoke('coordinator_dispatch', {
    ...notes, request_key: `episode-${episode}`, title: `第${episode}集`, human_review_episode: episode,
  })
  const say = async (text: string, relayed = false) => {
    const message = createUserMessage({
      source: relayed ? { kind: 'user', principal: { kind: 'fixture-peer' } } : { kind: 'user' },
      content: [{ type: 'text', text }],
    })
    main.followup(message)
    await main.whenIdle()
    return message
  }
  const list = () => host.ctx.sessionCoordinator.list(main.id)
  const taskFor = (episode: number) => {
    const task = list().find(row => latest(row).humanReview?.episode === episode)
    if (!task) throw new Error(`Missing task for episode ${episode}`)
    return task
  }
  const waitStatus = async (task: CoordinationTask, status: AssignmentStatus, revision = latest(task).revision, notified = false) => {
    const stop = new AbortController()
    try {
      const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(5000)])
      for await (const tasks of host.ctx.sessionCoordinator.watch(main.id, signal)) {
        const received = tasks.find(row => row.id === task.id)
        if (received && latest(received).status === status && latest(received).revision === revision
          && (!notified || latest(received).notifiedStatus === status)) return received
      }
      throw new Error(`No ${status} revision ${revision}: ${JSON.stringify(list())}`)
    } finally { stop.abort() }
  }
  const workerFor = (task: CoordinationTask) => {
    const worker = host.ctx.agents.get(latest(task).sessionId)
    if (!worker) throw new Error('Expected original worker to exist')
    return worker
  }
  const open = () => host.ctx.plugin(Coordinator, { unattended: false, maxWorkers: 2 })
  const storedTasks = () => {
    const stored = host.pool.media.get('muse_coordination')?.tables.get('tasks')
    if (!stored) throw new Error('Missing persisted coordinator tasks')
    return stored
  }
  const first = await say(request)
  expect((await dispatch(2)).isError).toBe(false)
  if (mode === 'park') await entered.promise
  const original = mode === 'park' ? taskFor(2)
    : await waitStatus(taskFor(2), mode === 'block' ? 'blocked' : 'needs-report', 1, true)
  if (mode !== 'park') await workerFor(original).whenIdle()
  if (mode !== 'park') await main.whenIdle()
  return { ...host, root, owner, main, first, original, assignments, invoke, dispatch, say, list,
    taskFor, waitStatus, workerFor, open, storedTasks }
}

type ReviewHost = Awaited<ReturnType<typeof reviewHost>>

async function parkNext(host: ReviewHost) {
  expect((await host.dispatch(3)).isError).toBe(false)
  const parked = host.taskFor(3)
  expect(latest(parked)).toMatchObject({ status: 'dispatching', createSession: true,
    reviewBasis: latest(host.original).reviewBasis, humanReview: { episode: 3, project: 42 } })
  expect(host.ctx.agents.get(latest(parked).sessionId)).toBeUndefined()
  return parked
}

it.each(['verified basis', 'durable owner only', 'legacy basis', 'legacy out of range', 'stale source id',
  'archived owner', 'peer request', 'changed video selection'] as const)('recovers a queued episode with %s', async (mode) => {
  const host = await reviewHost()
  const parked = await parkNext(host)
  const attempt = latest(parked)
  const { reviewBasis, ...legacy } = attempt
  if (!reviewBasis) throw new Error('Expected a real batch basis before unloading')
  const oldOwner = host.original.owner
  if (mode === 'changed video selection') {
    host.main.session.append('jubian/video-selection', { selection: newSelection })
    await host.ctx.sessions.flush(host.main.session)
    const denied = await host.dispatch(4)
    expect(denied.isError).toBe(true)
    expect(JSON.stringify(denied.content)).toContain('不能改变已启动批次的项目或终审方式')
    expect(host.list()).toHaveLength(2)
  }
  await host.fiber.dispose()
  if (mode === 'legacy basis' || mode === 'legacy out of range') {
    const row = mode === 'legacy basis' ? legacy : { ...legacy, humanReview: { project: 42, episode: 5 } }
    const records = host.storedTasks()
    records.set(parked.id, { ...parked, attempts: [row] })
    if (mode === 'legacy basis') {
      const { reviewBasis: originalBasis, ...originalLegacy } = latest(host.original)
      expect(originalBasis).toEqual(reviewBasis)
      records.set(host.original.id, { ...host.original, attempts: [originalLegacy] })
    }
  } else if (mode === 'stale source id') {
    const other = await host.say(progress)
    const records = host.storedTasks()
    const staleBasis = { ...reviewBasis, sourceId: other.id }
    records.set(parked.id, { ...parked, attempts: [{ ...attempt, reviewBasis: staleBasis }] })
    records.set(host.original.id, { ...host.original, attempts: [{ ...latest(host.original), reviewBasis: staleBasis }] })
  } else if (mode === 'archived owner') {
    await host.ctx.workspaceRegistry.archiveSession(oldOwner)
    expect(host.ctx.workspaceRegistry.archivedSessionIds).toContain(oldOwner)
  } else if (mode === 'durable owner only') {
    await host.ctx.sessions.flush(host.main.session)
    await host.owner.dispose()
    expect(host.ctx.agents.get(oldOwner)).toBeUndefined()
    const persisted = await host.ctx.sessionQuery.readSession(oldOwner)
    expect(persisted.events.find(event => event.type === 'user/message' && event.seq === attempt.sourceSeq))
      .toMatchObject({ data: { id: reviewBasis.sourceId } })
    const controller = host.ctx.sessionController
    const resolve = controller.resolveAgent.bind(controller)
    let resume: ReturnType<typeof host.ctx.agents.resume> | undefined
    const spy = vi.spyOn(controller, 'resolveAgent').mockImplementation(async (id) => {
      if (id !== oldOwner) return resolve(id)
      resume ??= host.ctx.agents.resume({ resumeSessionId: id, agentOptions: { provider: 'mock', model: 'mock' },
        setup: async (scope) => { await scope.plugin(Main) },
      })
      return { agent: (await resume).agent }
    })
    onTestFinished(() => { spy.mockRestore() })
  } else if (mode === 'peer request') {
    await host.say(request, true)
  } else if (mode === 'verified basis') {
    await host.say(progress)
  }
  await host.open()
  const permitted = mode === 'verified basis' || mode === 'durable owner only' || mode === 'legacy basis'
  const recovered = await host.waitStatus(parked, permitted ? 'needs-report' : 'blocked')
  const receipt = latest(recovered)
  expect(recovered.owner).toBe(oldOwner)
  expect(recovered.attempts).toHaveLength(1)
  expect(receipt).toMatchObject({ sourceSeq: attempt.sourceSeq, report: null })
  expect(host.list()).toHaveLength(2)
  if (permitted) {
    expect(receipt.humanReview).toEqual({ project: 42, episode: 3 })
    expect(receipt.reviewBasis).toEqual(mode === 'legacy basis' ? undefined : reviewBasis)
    const worker = host.workerFor(parked)
    await worker.whenIdle()
    if (mode === 'durable owner only') expect(host.ctx.agents.get(oldOwner)).toBeDefined()
    expect(worker.session.snapshotEvents().flatMap(event => event.type === 'user/message'
      && event.data.source.kind === 'user' ? [event.data.content] : [])).toEqual([host.first.content])
    expect(host.assignments).toEqual([`${host.original.id}:1`, `${parked.id}:1`])
    if (mode === 'legacy basis') {
      const other = join(host.root, 'separate-workspace')
      await mkdir(other)
      await writeFile(join(other, 'project_config.json'), '{"jubian_script_id":42}')
      const refused = await host.invoke('coordinator_dispatch', { ...notes, request_key: 'wrong-root',
        title: '第4集', cwd: other, human_review_episode: 4 })
      expect(refused.isError).toBe(true)
      expect(JSON.stringify(refused.content)).toContain('只可为当前项目')
      expect(host.list()).toHaveLength(2)
      expect(host.assignments).toEqual([`${host.original.id}:1`, `${parked.id}:1`])
    }
  } else {
    expect(receipt.issue).toContain('暂停旧批次')
    expect(host.ctx.agents.get(attempt.sessionId)).toBeUndefined()
    expect(host.assignments).toEqual([`${host.original.id}:1`])
    if (mode === 'stale source id') {
      expect((await host.dispatch(4)).isError).toBe(true)
      expect(host.list()).toHaveLength(2)
    }
  }
})

it.each(['without episode', 'inverted range', 'below basis', 'above basis'] as const)('rejects a corrupted persisted batch %s before waking any worker', async (mode) => {
  const host = await reviewHost()
  const parked = await parkNext(host)
  const { reviewBasis, humanReview, ...remainder } = latest(parked)
  if (!reviewBasis || !humanReview) throw new Error('Missing admitted batch')
  const attempts = [mode === 'without episode' ? { ...remainder, reviewBasis }
    : mode === 'inverted range' ? { ...remainder, humanReview, reviewBasis: { ...reviewBasis, firstEpisode: 4, lastEpisode: 2 } }
      : { ...remainder, reviewBasis, humanReview: { ...humanReview, episode: mode === 'below basis' ? 1 : 5 } }]
  await host.fiber.dispose()
  host.storedTasks().set(parked.id, { ...parked, attempts })
  await expect(host.open()).rejects.toMatchObject({ code: 'invalid-record', detail: { table: 'tasks', key: parked.id },
    cause: { issues: [expect.objectContaining({ path: ['attempts', 0], message: 'Personal-review assignment is outside its verified batch basis' })] } })
  expect(host.ctx.agents.get(remainder.sessionId)).toBeUndefined()
  expect(host.assignments).toEqual([`${host.original.id}:1`])
})

it('does not move a blocked review to another episode and reassigns the same episode under its original basis', async () => {
  const host = await reviewHost('block')
  const task = host.original
  const first = latest(task)
  const args = { ...notes, request_key: 'redo-original', title: '重新分派原集', task_id: task.id,
    expected_revision: 1, cwd: host.root }
  await host.say(progress)
  expect((await host.dispatch(1)).isError).toBe(true)
  const wrong = await host.invoke('coordinator_dispatch', { ...args, human_review_episode: 3 })
  expect(wrong.isError).toBe(true)
  expect(host.taskFor(2).attempts).toEqual(task.attempts)
  const revised = await host.invoke('coordinator_dispatch', args)
  expect(revised.isError, JSON.stringify(revised.content)).toBe(false)
  const result = await host.waitStatus(task, 'needs-report', 2)
  expect(result.attempts[0]).toEqual(first)
  expect(latest(result)).toMatchObject({ reviewBasis: first.reviewBasis, humanReview: first.humanReview, sourceSeq: first.sourceSeq })
  expect(latest(result).sessionId).not.toBe(first.sessionId)
  expect(host.assignments).toEqual([`${task.id}:1`, `${task.id}:2`])
  expect(host.list()).toHaveLength(1)
})

it.each([false, true])('reconciles the original review worker without forwarding business input (new owner message: %s)', async (changed) => {
  const host = await reviewHost('settle')
  const task = host.original
  const first = latest(task)
  const worker = host.workerFor(task)
  const originals = () => worker.session.snapshotEvents().filter(event => event.type === 'user/message' && event.data.source.kind === 'user')
  const before = originals()
  if (changed) await host.say(pause)
  const result = await host.invoke('coordinator_reconcile', {
    ...notes, request_key: 'check-original', task_id: task.id, expected_revision: 1,
  })
  expect(result.isError, JSON.stringify(result.content)).toBe(false)
  await worker.whenIdle()
  const attempt = latest(host.taskFor(2))
  expect(attempt).toMatchObject({ revision: 2, sessionId: worker.id, humanReview: first.humanReview, forwardedIds: [] })
  expect(attempt.reviewBasis).toEqual(changed ? undefined : first.reviewBasis)
  expect(originals()).toEqual(before)
  expect(host.assignments).toEqual([`${task.id}:1`, `${task.id}:2`])
})

it.each(['progress only', 'pending owner change', 'pending peer', 'pending reminder'] as const)('rechecks %s after opening the queued worker', async (mode) => {
  const host = await reviewHost()
  const parked = await parkNext(host)
  const { sessionId, briefId, messageId } = latest(parked)
  await host.fiber.dispose()
  const progressInput = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: progress }] })
  const pending = createUserMessage({ source: mode === 'pending reminder' ? { kind: 'schedule' }
    : mode === 'pending peer' ? { kind: 'user', principal: { kind: 'fixture-peer' } } : { kind: 'user' },
  content: [{ type: 'text', text: mode === 'pending owner change' ? pause : progress }] })
  const entered = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  host.ctx.on('agent/pre-step', async ({ agent, messages }, next) => {
    if (mode !== 'progress only' && agent === host.main && messages.some(message => message.id === progressInput.id)) {
      entered.resolve(undefined)
      await release.promise
    }
    return next()
  })
  const sessions = host.ctx.sessionQuery
  const read = sessions.readSession.bind(sessions)
  let opened = false
  const query = vi.spyOn(sessions, 'readSession').mockImplementation(async (id) => {
    if (id === sessionId && !opened) {
      opened = true
      host.main.followup(progressInput)
      if (mode === 'progress only') await host.main.whenIdle()
      else {
        await entered.promise
        host.main.followup(pending)
        expect(host.main.inbox.nextTurn.map(message => message.id)).toContain(pending.id)
        expect(host.main.session.snapshotEvents().some(event => event.type === 'user/message' && event.data.id === pending.id)).toBe(false)
      }
    }
    return read(id)
  })
  try {
    await host.open()
    const permitted = mode === 'progress only'
    const receipt = await host.waitStatus(parked, permitted ? 'needs-report' : 'blocked')
    expect(opened).toBe(true)
    expect(latest(receipt).reviewBasis).toEqual(latest(parked).reviewBasis)
    const worker = host.workerFor(parked)
    await worker.whenIdle()
    const messages = worker.session.snapshotEvents().flatMap(event => event.type === 'user/message' ? [event.data.id] : [])
    expect(messages.filter(id => id === briefId || id === messageId)).toEqual(permitted ? [briefId, messageId] : [])
    expect(host.assignments).toEqual(permitted ? [`${host.original.id}:1`, `${parked.id}:1`] : [`${host.original.id}:1`])
  } finally {
    release.resolve(undefined)
    query.mockRestore()
  }
})
