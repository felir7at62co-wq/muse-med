/** Unattended routing through the native loop: automatic re-dispatch, attention marks, schedule input and task folders. */
import { mkdtemp, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage, MessageId, ToolCallId } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-schedule'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import type { JobId, JobOutcome } from '@deepseek-ai/dsh-jobs'
import { SessionId } from '@deepseek-ai/dsh-session'
import { toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import * as ToolDiscovery from '../../../core/tool-discovery/src/index.ts'
import Goals from '../../../goal/goal/src/index.ts'
import Coordinator, { type Config } from '../src/index.ts'
import { latest, revise } from '../src/ledger.ts'
import { mainSessionPrompt } from '../src/prompt.ts'
import type { SourceReviewProgress } from '../src/source-review-next-step.ts'
import type { CoordinationTask, CoordinationTaskId, DispatchRequest } from '../src/types.ts'
import { setup, textResponse } from './fixture.ts'

type Script = Parameters<typeof setup>[1]

/** Answer each first delivery of an assignment with `outcome`; every other request replies with text. */
function reporting(outcome: 'completed' | 'failed' | 'needs-input', summary: string): Script {
  const reported = new Set<string>()
  return Array.from({ length: 60 }, () => (options) => {
    const assignment = options.messages.findLast(message => message.role === 'user'
      && message.source?.kind === 'muse-coordination' && message.source.purpose === 'assignment')
    if (assignment?.source?.kind === 'muse-coordination') {
      const key = `${assignment.source.taskId}:${assignment.source.revision}`
      if (!reported.has(key)) {
        reported.add(key)
        return toolCallResponse(`report-${key}`, 'coordinator_report', {
          task_id: assignment.source.taskId, revision: assignment.source.revision, outcome, summary,
        })
      }
    }
    return textResponse('ack')
  })
}

async function fixture(config: Config = {}, script: Script = Array.from({ length: 60 }, () => textResponse('ack')),
  before?: (test: Awaited<ReturnType<typeof setup>>) => void) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-unattended-'))
  const cleanup: { ctx?: Awaited<ReturnType<typeof setup>>['ctx'] } = {}
  onTestFinished(async () => {
    if (cleanup.ctx !== undefined) await cleanup.ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  })
  const resolved = { unattended: true, ...config, ...config.taskRoot === undefined ? {} : { taskRoot: join(root, config.taskRoot) } }
  const test = await setup(root, script, undefined, resolved)
  cleanup.ctx = test.ctx
  before?.(test)
  const main = await test.makeAgent('main', 'main-session')
  main.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '转写红果短剧《山河》，交付剧本。' }] }))
  await main.whenIdle()
  return { ...test, main, root, taskRoot: resolved.taskRoot }
}

type Fixture = Awaited<ReturnType<typeof fixture>>

const request: DispatchRequest = { key: 'drama-1', title: '转写《山河》', instructions: '每部作品一个执行会话', reason: '新的候选作品' }

async function waitTask(test: Fixture, ready: (task: CoordinationTask) => boolean): Promise<CoordinationTask> {
  const abort = new AbortController()
  const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(15000)])
  try {
    for await (const tasks of test.ctx.sessionCoordinator.watch(test.main.id, signal)) {
      const task = tasks.find(ready)
      if (task !== undefined) return task
    }
    throw new Error(`No task became ready: ${JSON.stringify(test.ctx.sessionCoordinator.list(test.main.id))}`)
  } finally { abort.abort() }
}

/** Main's receipt texts for one task, after Main has handled them. */
async function receipts(test: Fixture, id: CoordinationTaskId): Promise<string> {
  await test.main.whenIdle()
  const log = await test.ctx.sessionQuery.readSession(test.main.id)
  return log.events.flatMap(event => event.type === 'user/message' && event.data.source.kind === 'muse-coordination'
    && event.data.source.taskId === id ? event.data.content.flatMap(block => block.type === 'text' ? [block.text] : []) : []).join('\n')
}

async function forwarded(test: Fixture, sessionId: SessionId) {
  const worker = test.ctx.agents.get(sessionId)
  if (worker === undefined) throw new Error('Worker is not live')
  await worker.whenIdle()
  const log = await test.ctx.sessionQuery.readSession(sessionId)
  return log.events.flatMap(event => event.type === 'user/message'
    && (event.data.source.kind === 'user' || event.data.source.kind === 'schedule') ? [event.data] : [])
}

describe('unattended Main Session', () => {
  const reviewRecoveryScenarios = ['full review', 'deferred full review', 'admission denied', 'sampling only', 'ordinary request', 'other episode',
    'other tool', 'alternate selection', 'outside project', 'escaped symlink', 'already attempted', 'approval required', 'listening only'] as const
  it.each(reviewRecoveryScenarios)('starts one missing local source review from an eligible blocked report: %s', async (scenario) => {
    const inventoryName = scenario === 'other tool' ? 'fixture_other_inventory' : 'drama_source_review_readiness'
    const steps = new Map<number, number>()
    const reviews: { session: string; method: string | undefined; path?: string; reviewId?: string }[] = []
    const script: Script = Array.from({ length: 20 }, () => ({ messages, tools }) => {
      const assignment = messages.findLast(message => message.role === 'user' && message.source?.kind === 'muse-coordination'
        && message.source.purpose === 'assignment')?.source
      if (assignment?.kind !== 'muse-coordination') return textResponse('已收到')
      const step = (steps.get(assignment.revision) ?? 0) + 1
      steps.set(assignment.revision, step)
      if (step === 1) return toolCallResponse(`read-source-readiness-${assignment.revision}`, inventoryName, {
        project, episode: scenario === 'other episode' ? 9 : 10,
        ...scenario === 'alternate selection' ? { shots: 'another.json' } : {},
      })
      if (scenario === 'already attempted' && step === 2) {
        return toolCallResponse('manual-scan', 'video_inspect', { method: 'scan', file_path: source, episode: '10' })
      }
      if (scenario === 'deferred full review') {
        if (step === 2) expect(tools?.map(tool => tool.name)).not.toContain('video_inspect')
        if (step === 3) {
          const receipt = messages.findLast(message => message.role === 'tool'
            && message.toolCallId === 'source-readiness-report-1-2')?.content[0]
          expect(receipt?.type === 'text' ? receipt.text : '').toContain('native-review-p2')
          return toolCallResponse('load-review-schema', 'tool_search', { query: 'video_inspect', limit: 1 })
        }
        if (step === 4) {
          expect(tools?.map(tool => tool.name)).toContain('video_inspect')
          return toolCallResponse('continue-native-review', 'video_inspect', { method: 'next', review_id: 'native-review-p2' })
        }
      }
      if (step <= 3) return toolCallResponse(`source-readiness-report-${assignment.revision}-${step}`, 'coordinator_report', {
        task_id: assignment.taskId, revision: assignment.revision, outcome: 'blocked', summary: 'P1 待人工试听。',
      })
      return textResponse('已收到')
    })
    const test = await fixture({ unattended: false }, script)
    if (scenario === 'deferred full review') {
      await test.ctx.plugin(ToolDiscovery, ToolDiscovery.Config({ alwaysLoad: [inventoryName, 'coordinator_report'] }))
    }
    const project = await realpath(test.root)
    const source = join(project, 'selected-p2.mp4')
    await writeFile(source, 'isolated media fixture')
    let selected = source
    if (scenario === 'outside project' || scenario === 'escaped symlink') {
      const outside = await mkdtemp(join(tmpdir(), 'dsh-other-project-'))
      onTestFinished(() => rm(outside, { recursive: true, force: true }))
      await writeFile(join(outside, 'outside.mp4'), 'isolated media outside the assigned project')
      selected = join(outside, 'outside.mp4')
      if (scenario === 'escaped symlink') {
        const alias = join(project, 'alias')
        await symlink(outside, alias, 'junction')
        selected = join(alias, 'outside.mp4')
      }
    }
    const ask = vi.fn(async () => 'allowed-once' as const)
    if (scenario === 'approval required') {
      test.ctx.provide('approval', { request: ask } satisfies Pick<typeof test.ctx.approval, 'request'>)
      test.ctx.on('tools/pre-execute', (exec, next) => exec.name === 'video_inspect'
        ? Promise.resolve({ kind: 'ask' }) : next())
    }
    test.ctx.tools.register(defineTool({
      name: inventoryName, description: 'Return the isolated source inventory',
      parameters: { project: { type: 'string', required: true }, episode: { type: 'integer', required: true }, shots: { type: 'string' } },
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      async execute(args) {
        return JSON.stringify({ status: 'inventory_only', project, episode: String(args.episode).padStart(2, '0'), packages: [
          { package: 1, selected_sources: [{ video: join(project, 'selected-p1.mp4') }], automatable_evidence_missing: [],
            listening_pending: ['voice_and_speaker', 'av_sync'] },
          { package: 2, selected_sources: [{ video: selected }],
            automatable_evidence_missing: scenario === 'listening only' ? [] : ['review_record', 'review_frames', 'source_qa.selected'] },
          { package: 3, selected_sources: [], automatable_evidence_missing: ['review_frames'] },
        ] })
      },
    }))
    test.ctx.tools.register(defineTool({
      name: 'video_inspect', description: 'Receive a scoped isolated full video review call',
      parameters: { file_path: { type: 'string' }, episode: { type: 'string' },
        ...scenario === 'sampling only' ? {} : { method: { type: 'string', enum: ['scan', 'next', 'observe', 'status'] },
          review_id: { type: 'string' }, observations: { type: 'array', items: { type: 'string' } } } },
      output: { schema: { type: 'string' }, preserveBodyMeta: true, presentationMeta: () => ({}),
        render: (_args, value) => [{ type: 'text', text: value }] },
      async execute(args, exec) {
        if (exec.agent === undefined) throw Error('Expected original scoped worker')
        reviews.push({ session: exec.agent.id, method: args.method,
          ...(args.file_path === undefined ? {} : { path: args.file_path }),
          ...(args.review_id === undefined ? {} : { reviewId: args.review_id }) })
        return JSON.stringify({ review_id: 'native-review-p2', path: args.file_path ?? source, next: 'next' })
      },
    }), scenario === 'admission denied' ? { when: () => false } : {})
    const human = scenario === 'ordinary request' ? '手动复核第10集。' : '请派发一个无人值守制作任务，只复核第10集。'
    test.main.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: human }] }))
    await test.main.whenIdle()
    const task = await test.service.dispatch(test.main, { ...request, cwd: project })
    const blocked = await waitTask(test, target => target.id === task.id && latest(target).status === 'blocked')
    const session = latest(blocked).sessionId
    const { events } = await test.ctx.sessionQuery.readSession(session)
    const reports = events.flatMap(event => event.type === 'tool/result' && /^source-readiness-report-/u.test(event.data.message.toolCallId)
      ? [event.data.message] : [])
    expect(reports).toHaveLength(scenario === 'already attempted' || scenario === 'deferred full review' ? 1 : 2)
    expect(reports.every(report => report.isError !== true)).toBe(true)
    if (scenario === 'full review' || scenario === 'already attempted') {
      expect(reviews).toEqual([{ session, method: 'scan', path: source }])
    } else if (scenario === 'deferred full review') {
      expect(reviews).toEqual([{ session, method: 'scan', path: source }, { session, method: 'next', reviewId: 'native-review-p2' }])
    } else expect(reviews).toEqual([])
    const first = reports[0]?.content[0]
    expect(first?.type).toBe('text')
    const readback = JSON.parse(first?.type === 'text' ? first.text : '') as CoordinationTask & { local_source_review?: unknown }
    const continuation = readback.local_source_review
    if (scenario === 'full review' || scenario === 'deferred full review') {
      expect(continuation).toMatchObject({ package: 2, status: 'scan_saved', review_id: 'native-review-p2',
        tool: 'video_inspect', next_method: 'next' })
      expect(latest(readback).report?.summary).toMatch(/^EP10 当前选源仍缺画面审看：P2、P3。/u)
      expect(latest(blocked).report?.summary).toContain('P2 已保存审看入口，仍需查看并记录画面。')
      if (scenario === 'full review') {
        expect(JSON.stringify(reports[1])).not.toContain('local_source_review')
        await test.service.dispatch(test.main, { ...request, key: 'retry-same-source',
          taskId: task.id, expectedRevision: 1, sessionId: session })
        await waitTask(test, target => target.id === task.id && latest(target).revision === 2 && latest(target).status === 'blocked')
        expect(reviews).toHaveLength(1)
      }
    } else if (scenario === 'sampling only' || scenario === 'approval required' || scenario === 'admission denied') {
      expect(continuation).toMatchObject({ status: 'unavailable' })
      expect(latest(blocked).report?.summary).toContain('P2 本次未能保存审看入口')
    } else expect(continuation).toBeUndefined()
    expect(ask).not.toHaveBeenCalled()
    expect(latest(blocked).report?.outcome).toBe('blocked')
  })

  it('discards local review progress if its receipt is stale or new human input revokes the assignment', async () => {
    const script: Script = Array.from({ length: 18 }, () => ({ messages }) => {
      const assignment = messages.findLast(message => message.role === 'user' && message.source?.kind === 'muse-coordination'
        && message.source.purpose === 'assignment')?.source
      if (assignment?.kind !== 'muse-coordination') return textResponse('已收到')
      if (!messages.some(message => message.role === 'tool' && message.toolCallId === 'checkpoint')) {
        return toolCallResponse('checkpoint', 'coordinator_report', { task_id: assignment.taskId, revision: assignment.revision,
          outcome: 'blocked', summary: '源片仍需复核。' })
      }
      if (!messages.some(message => message.role === 'tool' && message.toolCallId === 'check-local-review')) {
        return toolCallResponse('check-local-review', 'fixture_review_checkpoint', {})
      }
      return textResponse('已收到')
    })
    const test = await fixture({ unattended: false }, script)
    const progress: SourceReviewProgress = { package: 2, episode: '10', file_path: join(test.root, 'P2.mp4'),
      status: 'scan_saved', pending_packages: [2] }
    let checked = false
    test.ctx.tools.register(defineTool({
      name: 'fixture_review_checkpoint', description: 'Test the still-current blocked review checkpoint', parameters: {},
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      async execute(_args, { agent }) {
        if (agent === undefined) throw Error('Expected live worker')
        const checkpoint = await waitTask(test, task => latest(task).sessionId === agent.id && latest(task).status === 'finishing')
        const saved = latest(checkpoint).report
        if (saved === null) throw Error('Expected saved blocked report')
        const missing = { ...checkpoint, id: brandString<CoordinationTaskId>('unknown-task') }
        const stale = revise(checkpoint, { report: { ...saved, throughSeq: saved.throughSeq - 1 } })
        await expect(test.service.recordLocalSourceReview(agent, missing, progress)).resolves.toBeUndefined()
        await expect(test.service.recordLocalSourceReview(agent, stale, progress)).resolves.toBeUndefined()

        const store = test.ctx.sessions
        const flush = store.flush.bind(store)
        const intercept = vi.spyOn(store, 'flush').mockImplementation(async (session) => {
          if (session === agent.session) {
            session.append('user/message', createUserMessage({ source: { kind: 'user' },
              content: [{ type: 'text', text: '我接手手动复核。' }] }), { surfaceOp: 'append' })
          }
          return flush(session)
        })
        try {
          await expect(test.service.recordLocalSourceReview(agent, checkpoint, progress)).resolves.toBeUndefined()
          expect(intercept).toHaveBeenCalledWith(agent.session)
        } finally { intercept.mockRestore() }
        checked = true
        return 'Stale local review results were discarded.'
      },
    }))
    test.main.followup(createUserMessage({ source: { kind: 'user' },
      content: [{ type: 'text', text: '请派发一个无人值守制作任务，只复核第10集。' }] }))
    await test.main.whenIdle()
    const task = await test.service.dispatch(test.main, { ...request, cwd: test.root })
    const worker = test.ctx.agents.get(latest(task).sessionId)
    if (worker === undefined) throw Error('Expected live worker')
    await worker.whenIdle()
    expect(checked).toBe(true)
  })

  it('restores a named-worker queue, runs independent work and sends the original request once when the job ends', async () => {
    const test = await fixture({ redispatchLimit: 0 }, reporting('completed', '已处理'))
    const worker = await test.makeAgent('busy-production-worker')
    const held = Promise.withResolvers<JobOutcome>()
    const job = test.ctx.jobs.start({ owner: worker.id, kind: 'bash', label: 'previous export',
      run: () => ({ done: held.promise, cancel() { held.resolve({ status: 'killed' }) } }) })
    const addressed = { ...request, sessionId: worker.id }
    const queued = await test.service.dispatch(test.main, addressed)
    expect(latest(queued)).toMatchObject({ sessionId: worker.id, queuedForWorker: true, status: 'dispatching' })
    expect((await test.service.dispatch(test.main, addressed)).id).toBe(queued.id)
    const cancelled = await test.service.dispatch(test.main, { ...addressed, key: 'cancelled' })
    expect(latest(await test.service.stop(test.main.id, cancelled.id, 1)).status).toBe('stopped')
    const other = await test.service.dispatch(test.main, { ...request, key: 'independent' })
    await waitTask(test, task => task.id === other.id && latest(task).status === 'completed')
    await test.fiber.dispose()
    await test.ctx.plugin(Coordinator, { unattended: true, redispatchLimit: 0 })
    expect(latest(await test.ctx.sessionCoordinator.dispatch(test.main, addressed)).queuedForWorker).toBe(true)
    expect(await forwarded(test, worker.id)).toHaveLength(0)
    held.resolve({ status: 'completed' })
    await test.ctx.jobs.wait(job, 15000, worker.id)
    const finished = await waitTask(test, task => task.id === queued.id && latest(task).status === 'completed')
    expect(latest(finished).sessionId).toBe(worker.id)
    expect(await forwarded(test, worker.id)).toHaveLength(1)
  })

  it('runs a second pending assignment after the first releases its named worker', async () => {
    const test = await fixture({ redispatchLimit: 0 })
    const worker = await test.makeAgent('shared-worker')
    const holding = await test.service.dispatch(test.main, { ...request, sessionId: worker.id })
    await waitTask(test, item => item.id === holding.id && latest(item).notifiedStatus === 'needs-report')
    const queued = await test.service.dispatch(test.main, { ...request, sessionId: worker.id, key: 'next-episode' })
    expect(latest(queued).queuedForWorker).toBe(true)
    await test.service.stop(test.main.id, holding.id, 1)
    const next = await waitTask(test, item => item.id === queued.id && latest(item).notifiedStatus === 'needs-report')
    expect(latest(next)).toMatchObject({ sessionId: worker.id, queuedForWorker: false })
    await test.main.whenIdle()
  })

  it('retains an assignment if another export starts during the final worker availability check', async () => {
    const test = await fixture({ redispatchLimit: 0 }, reporting('completed', '完成'))
    const worker = await test.makeAgent('late-export')
    const query = test.ctx.sessionQuery, read = query.readSession.bind(query)
    const done = Promise.withResolvers<JobOutcome>()
    const spy = vi.spyOn(query, 'readSession').mockImplementation(async (...args) => {
      const snapshot = await read(...args)
      if (args[0] === worker.id && test.service.list(test.main.id).some(job => latest(job).queuedForWorker)) {
        spy.mockRestore()
        test.ctx.jobs.start({ owner: worker.id, kind: 'bash', label: 'export already started',
          run: () => ({ done: done.promise, cancel() { done.resolve({ status: 'killed' }) } }) })
      }
      return snapshot
    })
    onTestFinished(() => { spy.mockRestore(); done.resolve({ status: 'completed' }) })
    const queued = await test.service.dispatch(test.main, { ...request, sessionId: worker.id })
    expect(latest(queued)).toMatchObject({ queuedForWorker: true, status: 'dispatching' })
    done.resolve({ status: 'completed' })
    await waitTask(test, item => item.id === queued.id && latest(item).notifiedStatus === 'completed')
    expect(await forwarded(test, worker.id)).toHaveLength(1)
  })

  it('reuses the existing workspace attachment when dispatching to an idle named worker', async () => {
    const test = await fixture({ redispatchLimit: 0 }, reporting('completed', '完成'))
    const worker = await test.makeAgent('registered-worker', 'short-drama', test.root)
    const workspace = await test.ctx.workspaceRegistry.create(test.root)
    await workspace.attachSession(worker.id)
    const attach = vi.spyOn(workspace, 'attachSession')
    const task = await test.service.dispatch(test.main, { ...request, sessionId: worker.id })
    const finished = await waitTask(test, item => item.id === task.id && latest(item).notifiedStatus === 'completed')
    expect(latest(finished).sessionId).toBe(worker.id)
    expect(attach).not.toHaveBeenCalled()
    expect(workspace.sessionIds.filter(id => id === worker.id)).toEqual([worker.id])
    expect(await forwarded(test, worker.id)).toHaveLength(1)
  })

  it('replaces an archived worker in its original project without reactivating the archived session', async () => {
    const test = await fixture({ redispatchLimit: 0 }, reporting('completed', '已处理'))
    const archived = await test.makeAgent('archived-worker', 'short-drama', test.root)
    await test.ctx.workspaceRegistry.archiveSession(archived.id)
    const task = await test.service.dispatch(test.main, { ...request, sessionId: archived.id })
    const done = await waitTask(test, item => item.id === task.id && latest(item).status === 'completed')
    expect(latest(done)).toMatchObject({ createSession: true, cwd: test.root })
    expect(latest(done).sessionId).not.toBe(archived.id)
    expect(test.ctx.workspaceRegistry.archivedSessionIds).toContain(archived.id)
  })

  it.each(['create', 'attach'] as const)('keeps a workspace %s failure in the worker brief and owner receipt, then continues free work', async (phase) => {
    const test = await fixture({ redispatchLimit: 0 }, reporting('completed', '已完成本地核对'))
    const original = phase === 'create' ? vi.spyOn(test.ctx.workspaceRegistry, 'create')
      : vi.spyOn(await test.ctx.workspaceRegistry.create(test.root), 'attachSession')
    original.mockRejectedValueOnce(new Error('registry offline'))
    onTestFinished(() => { original.mockRestore() })
    const job = await test.service.dispatch(test.main, { ...request, cwd: test.root })
    const done = await waitTask(test, item => item.id === job.id && latest(item).notifiedStatus === 'completed')
    expect(latest(done).warnings?.join(' ')).toContain('registry offline')
    expect((await test.service.tasks(test.main)).tasks.find(item => item.id === job.id)?.warnings).toEqual(latest(done).warnings)
    expect(await receipts(test, done.id)).toContain('registry offline')
    const log = await test.ctx.sessionQuery.readSession(latest(done).sessionId)
    expect(JSON.stringify(log.events.filter(event => event.type === 'user/message'))).toContain('registry offline')
  })

  it('keeps the stored video option visible when the selector is offline and does not stall a free assignment', async () => {
    const test = await fixture({ redispatchLimit: 0 }, reporting('completed', '已核对现有文件'))
    test.main.session.append('jubian/video-selection', { selection: { key: 'pinned-720', modelId: 'model', modelName: 'Model',
      platformId: 'platform', standardId: 1, resolution: '720p', genTypes: [1], ratios: ['16:9'], maxDurationSeconds: null, revision: 1 } })
    const task = await test.service.dispatch(test.main, request)
    const done = await waitTask(test, item => item.id === task.id && latest(item).notifiedStatus === 'completed')
    expect(latest(done).videoKey).toBe('pinned-720')
    expect(await receipts(test, task.id)).toContain('保留原选择 pinned-720')
  })

  it.each([
    'current', 'legacy', 'untrusted', 'workspace-only', 'video-only', 'ordinary', 'wrong-video', 'earlier-warning',
  ] as const)('restores the owner warnings once across a failed accepted write (%s)', async (version) => {
    const config = { unattended: true, redispatchLimit: 0 }
    const test = await fixture(config)
    const hasWorkspaceWarning = !['video-only', 'ordinary', 'wrong-video'].includes(version)
    const hasVideoWarning = !['workspace-only', 'ordinary'].includes(version)
    if (hasVideoWarning) test.main.session.append('jubian/video-selection', { selection: { key: 'pinned-720', modelId: 'model', modelName: 'Model',
      platformId: 'platform', standardId: 1, resolution: '720p', genTypes: [1], ratios: ['16:9'], maxDurationSeconds: null, revision: 1 } })
    const registry = vi.spyOn(test.ctx.workspaceRegistry, 'create')
    if (hasWorkspaceWarning) registry.mockRejectedValueOnce(new Error('registry offline'))
    const flush = test.ctx.sessions.flush.bind(test.ctx.sessions)
    const checkpoint = vi.spyOn(test.ctx.sessions, 'flush').mockImplementation(async (session) => {
      const result = await flush(session)
      const dispatch = test.service.list(test.main.id).find(job => latest(job).sessionId === session.id)
      if (dispatch && latest(dispatch).status === 'dispatching') test.pool.failNextWrites = Infinity
      return result
    })
    onTestFinished(() => { registry.mockRestore(); checkpoint.mockRestore(); test.pool.failNextWrites = 0 })
    await expect(test.service.dispatch(test.main, { ...request, cwd: test.root })).rejects.toThrow('injected write failure')
    const [intent] = test.service.list(test.main.id)
    if (!intent) throw Error('Missing persisted dispatch intent')
    expect(latest(intent).status).toBe('dispatching')
    const worker = test.ctx.agents.get(latest(intent).sessionId)
    if (!worker) throw Error('Worker not available')
    await worker.whenIdle()
    await test.fiber.dispose()
    checkpoint.mockRestore()
    test.pool.failNextWrites = 0
    if (version !== 'current') {
      const table = test.pool.media.get('muse_coordination')?.tables.get('tasks')
      if (!table) throw Error('Missing durable task storage')
      let briefId = latest(intent).briefId
      if (version === 'untrusted') {
        const original = worker.session.snapshotEvents().find(event => event.type === 'user/message' && event.data.id === briefId)
        if (original?.type !== 'user/message') throw Error('Missing worker brief')
        const copy = createUserMessage({ source: { kind: 'user' }, content: original.data.content })
        briefId = copy.id
        worker.session.append('user/message', copy, { surfaceOp: 'append' })
        await test.ctx.sessions.flush(worker.session)
      }
      table.set(intent.id, revise(intent, { briefId, warnings: version === 'earlier-warning' ? ['已有提醒'] : undefined,
        ...(version === 'wrong-video' ? { videoKey: 'other-selection' } : {}) }))
    } else {
      expect(latest(intent).warnings).toHaveLength(2)
    }
    await test.ctx.plugin(Coordinator, config)
    const done = await waitTask(test, item => item.id === intent.id && latest(item).notifiedStatus !== null)
    const warnings = latest(done).warnings ?? []
    const ownerReceipt = await receipts(test, intent.id)
    const expected: [string, boolean][] = [
      ['registry offline', hasWorkspaceWarning && version !== 'untrusted'],
      ['保留原选择 pinned-720', hasVideoWarning && version !== 'untrusted' && version !== 'wrong-video'],
      ['已有提醒', version === 'earlier-warning'],
    ]
    expect(warnings).toHaveLength(expected.filter(([, displayed]) => displayed).length)
    for (const [text, displayed] of expected) {
      expect(warnings.filter(warning => warning.includes(text))).toHaveLength(displayed ? 1 : 0)
      expect(ownerReceipt.includes(text)).toBe(displayed)
    }
    const history = await test.ctx.sessionQuery.readSession(worker.id)
    expect(history.events.filter(event => event.type === 'user/message' && event.data.id === latest(intent).briefId)).toHaveLength(1)
    expect((await forwarded(test, worker.id)).filter(message => latest(intent).forwardedIds.includes(message.id))).toHaveLength(1)
  })

  it('rejects a worker that actually opened another directory before delivering the verified user request', async () => {
    const test = await fixture({ redispatchLimit: 0 })
    const create = test.ctx.sessionController.create.bind(test.ctx.sessionController)
    const original = vi.spyOn(test.ctx.sessionController, 'create').mockImplementation(input => create({ ...input, cwd: test.root }))
    onTestFinished(() => { original.mockRestore() })
    await expect(test.service.dispatch(test.main, request)).rejects.toThrow('project directory differs')
    const task = await waitTask(test, item => latest(item).notifiedStatus === 'interrupted')
    await test.main.whenIdle()
    expect(await forwarded(test, latest(task).sessionId)).toHaveLength(0)
  })

  it('replaces a queued worker archived after its export completed while the coordinator was offline', async () => {
    const test = await fixture({ redispatchLimit: 0 }, reporting('completed', '已完成'))
    const worker = await test.makeAgent('waiting-worker')
    const held = Promise.withResolvers<JobOutcome>()
    const job = test.ctx.jobs.start({ owner: worker.id, kind: 'bash', label: 'prior independent job',
      run: () => ({ done: held.promise, cancel() { held.resolve({ status: 'killed' }) } }) })
    const task = await test.service.dispatch(test.main, { ...request, sessionId: worker.id })
    await test.fiber.dispose()
    held.resolve({ status: 'completed' })
    await test.ctx.jobs.wait(job, 15000, worker.id)
    await test.ctx.workspaceRegistry.archiveSession(worker.id)
    await test.ctx.plugin(Coordinator, { unattended: true, redispatchLimit: 0 })
    const done = await waitTask(test, item => item.id === task.id && latest(item).status === 'completed')
    expect(latest(done).sessionId).not.toBe(worker.id)
    expect(latest(done).warnings?.join(' ')).toContain('排队期间')
    expect(await forwarded(test, latest(done).sessionId)).toHaveLength(1)
  })

  it('re-dispatches a worker that ended without a report in its available original worker once, then marks the task for attention', async () => {
    const test = await fixture()
    const task = await test.service.dispatch(test.main, request)
    const marked = await waitTask(test, item => latest(item).attention !== undefined)
    expect(marked.id).toBe(task.id)
    expect(marked.attempts.map(attempt => ({ revision: attempt.revision, status: attempt.status, redispatch: attempt.redispatch })))
      .toEqual([
        { revision: 1, status: 'needs-report', redispatch: undefined },
        { revision: 2, status: 'needs-report', redispatch: { after: 'needs-report' } },
      ])
    const [first, retry] = marked.attempts
    if (first === undefined || retry === undefined) throw new Error('Expected two revisions')
    expect(retry.sessionId).toBe(first.sessionId)
    expect(retry.cwd).toBe(first.cwd)
    expect(retry.createSession).toBe(false)
    expect(latest(marked).attention?.reason).toMatch(/^needs-report: Worker is idle without a structured task report/u)
    const inputs = await forwarded(test, retry.sessionId)
    expect(inputs).toHaveLength(1)
    expect(JSON.stringify(inputs)).toContain('转写红果短剧《山河》')
    const notices = await receipts(test, task.id)
    expect(notices).toContain('Unattended run: nobody answers questions.')
    expect(notices).toContain('"attention":{"reason":"needs-report: ')
    expect(notices).not.toContain('relay the summary question verbatim')
    const rows = await test.service.tasks(test.main)
    expect(rows.tasks[0]?.attention?.reason).toBe(latest(marked).attention?.reason)
  })

  it('marks a needs-input report for attention without a re-dispatch when the limit is zero', async () => {
    const test = await fixture({ redispatchLimit: 0 }, reporting('needs-input', '要不要保留片头？'))
    const task = await test.service.dispatch(test.main, request)
    const marked = await waitTask(test, item => latest(item).attention !== undefined)
    expect(marked.attempts).toHaveLength(1)
    expect(latest(marked).status).toBe('needs-input')
    expect(latest(marked).attention?.reason).toBe('needs-input: 要不要保留片头？')
    const worker = await test.ctx.sessionQuery.readSession(latest(task).sessionId)
    const brief = worker.events.find(event => event.type === 'user/message' && event.data.id === latest(task).briefId)
    expect(JSON.stringify(brief)).toContain('This run is unattended: nobody answers questions here or in Main')
    expect(JSON.stringify(brief)).not.toContain('use ask_user_question here only when')
  })

  it.each(['authorization', 'authorization without preview receipt', 'successful retry', 'prepared only', 'timer', 'transport error'] as const)(
    'routes the verified video authorization wait without treating %s as wider authority', async (scenario) => {
      const held = scenario === 'authorization' || scenario === 'authorization without preview receipt'
      const originalKey = 'a'.repeat(64), preparedPath = 'video_tasks/ep10.storyboard-native.prepared.json'
      const attempts = new Map<number, number>()
      const script: Script = Array.from({ length: 60 }, () => (options) => {
        const assignment = options.messages.findLast(message => message.role === 'user'
          && message.source?.kind === 'muse-coordination' && message.source.purpose === 'assignment')
        const source = assignment?.source
        if (source?.kind !== 'muse-coordination') return textResponse('已记录回执')
        const step = (attempts.get(source.revision) ?? 0) + 1
        attempts.set(source.revision, step)
        const submission = { method: 'submit_video', script_id: 7241, preview_path: preparedPath, idempotency_key: originalKey }
        if (source.revision === 2) {
          if (step === 1) return toolCallResponse('send-on-confirmation', 'jubian_storyboard', submission)
          if (step === 2) return toolCallResponse('report-on-confirmation', 'coordinator_report', {
            task_id: source.taskId, revision: 2, outcome: 'completed', summary: '沿用原预览完成这一集',
          })
          return textResponse('已结案')
        }
        if (step === 1) return toolCallResponse('prepare-ep10', 'jubian_storyboard', { method: 'prepare_video', script_id: 7241 })
        if (step === 2 && scenario !== 'prepared only') return toolCallResponse('first-ep10-send', 'jubian_storyboard', submission)
        if (step === 3 && scenario === 'successful retry') return toolCallResponse('retry-ep10-send', 'jubian_storyboard', submission)
        const waitStep = scenario === 'prepared only' ? 2 : scenario === 'successful retry' ? 4 : 3
        if (step === waitStep) return toolCallResponse('yield-ep10', 'fixture_goal_wait', {})
        return textResponse('已有预览仍在，等待后续')
      })
      const submitted: string[] = []
      let attempt = 0
      let confirmed = false
      const test = await fixture({ redispatchLimit: held ? 1 : 0 }, script)
      await test.ctx.plugin(Goals)
      test.ctx.tools.register(defineTool({ name: 'jubian_storyboard', description: 'Isolated native provider receipt',
        parameters: { method: { type: 'string', required: true }, script_id: { type: 'integer', required: true },
          idempotency_key: { type: 'string' }, preview_path: { type: 'string' } },
        output: { schema: { type: 'string' }, render: (_args, result) => [{ type: 'text', text: result }] },
        async execute(args) {
          if (args.method === 'prepare_video' && scenario === 'authorization without preview receipt') return '现有预览待回读'
          if (args.method === 'prepare_video') return JSON.stringify({ version: 1, operation: 'prepare_storyboard_native_video',
            status: 'prepared', scriptId: args.script_id, storyboardId: 3083690, idempotencyKey: originalKey, preview_path: preparedPath })
          if (!confirmed && !(scenario === 'successful retry' && attempt > 0)) {
            attempt++
            if (scenario === 'transport error') throw Error('transport interrupted')
            throw Error('Jubian tool call is missing an argument it cannot run without: 当前会话没有覆盖这个视频任务的制作指令，保留已有预览。')
          }
          submitted.push(args.idempotency_key ?? '')
          return JSON.stringify({ task_id: 99, put_sent: true })
        } }))
      test.ctx.tools.register(defineTool({ name: 'fixture_goal_wait', description: 'Write a real goal wait event', parameters: {},
        output: { schema: { type: 'string' }, render: (_args, result) => [{ type: 'text', text: result }] },
        async execute(_args, { agent }) {
          if (agent === undefined) throw Error('Goal fixture needs an owning Session')
          if (scenario === 'authorization') {
            agent.session.append('deliverables/presented', {
              turn: 1, callId: ToolCallId('prepared-episode-files'), files: [{ path: '/worker/ep10-prepared.json' }],
            })
          }
          const goal = test.ctx.goals.create(agent, { objective: '制作本次批准的第10集' })
          test.ctx.goals.wait(agent, goal, scenario === 'timer' ? { reason: 'timer', message: '复查任务', wakeAt: Date.now() + 60_000 }
            : { reason: 'input', message: '这里只等待下一次输入' })
          return 'wait recorded'
        } }))
      const task = await test.service.dispatch(test.main, { ...request, title: '第10集正式交付' })
      const parked = await waitTask(test, row => row.id === task.id && latest(row).attention !== undefined)
      expect(parked.attempts).toHaveLength(1)
      if (!held) {
        expect(latest(parked).status).toBe('needs-report')
        return
      }
      expect(latest(parked)).toMatchObject({ status: 'needs-input', report: { outcome: 'needs-input' } })
      if (scenario === 'authorization') {
        expect(latest(parked).report?.summary).toContain('已确认 1 个分镜预览')
        expect(latest(parked).report?.files).toEqual([{ path: '/worker/ep10-prepared.json' }])
      } else {
        expect(latest(parked).report?.summary).not.toContain('已确认')
      }
      expect(latest(parked).attention?.reason).toContain('当前会话的制作授权未覆盖本次提交')
      expect(await receipts(test, task.id)).toContain('请确认允许付费制作的项目和集数')
      expect(submitted).toEqual([])
      confirmed = true
      test.main.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '确认仅项目7241第10集付费制作。' }] }))
      await test.main.whenIdle()
      await test.service.dispatch(test.main, { ...request, key: 'confirmed-ep10', taskId: task.id,
        expectedRevision: 1, sessionId: latest(parked).sessionId })
      const finished = await waitTask(test, row => row.id === task.id && latest(row).status === 'completed')
      expect(finished.attempts.map(row => row.status)).toEqual(['needs-input', 'completed'])
      expect(submitted).toEqual([originalKey])
    }, 35_000)

  it('re-dispatches a failed report and leaves a completed re-dispatch unmarked', async () => {
    let failures = 0
    const script: Script = Array.from({ length: 60 }, () => (options) => {
      const assignment = options.messages.findLast(message => message.role === 'user'
        && message.source?.kind === 'muse-coordination' && message.source.purpose === 'assignment')
      const answered = assignment !== undefined && options.messages.slice(options.messages.indexOf(assignment) + 1).some(message => message.role === 'tool')
      if (assignment?.source?.kind === 'muse-coordination' && !answered) {
        const outcome = failures++ === 0 ? 'failed' : 'completed'
        return toolCallResponse(`report-${failures}`, 'coordinator_report', {
          task_id: assignment.source.taskId, revision: assignment.source.revision, outcome, summary: `${outcome} 第${failures}次`,
        })
      }
      return textResponse('ack')
    })
    const test = await fixture({}, script)
    await test.service.dispatch(test.main, request)
    const done = await waitTask(test, item => latest(item).status === 'completed')
    expect(done.attempts.map(attempt => attempt.status)).toEqual(['failed', 'completed'])
    expect(latest(done).redispatch).toEqual({ after: 'failed' })
    expect(latest(done).attention).toBeUndefined()
  })

  it('keeps attended receipts and leaves unresolved tasks for Main', async () => {
    const test = await fixture({ unattended: false })
    const task = await test.service.dispatch(test.main, request)
    await waitTask(test, item => latest(item).notifiedStatus === 'needs-report')
    expect(test.service.list(test.main.id)[0]?.attempts).toHaveLength(1)
    expect(latest(test.service.list(test.main.id)[0]!).attention).toBeUndefined()
    expect(await receipts(test, task.id)).toContain('Relay the verified outcome and files to the user.')
  })

  it('uses the latest unattended production request to supersede a stale short-command receipt in the original worker', async () => {
    const oldAdvice = '宿主只认短命令，请让用户在执行会话点选「无人值守生成第10集」'
    const preview = { preview_path: 'video_tasks/ep10.storyboard-native.prepared.json', idempotency_key: 'a'.repeat(64) }
    const steps = new Map<number, number>()
    const recognized: boolean[] = []
    const stale: boolean[] = []
    const script: Script = Array.from({ length: 60 }, () => (options) => {
      const assignment = options.messages.findLast(message => message.role === 'user'
        && message.source?.kind === 'muse-coordination' && message.source.purpose === 'assignment')
      const source = assignment?.source
      if (source?.kind !== 'muse-coordination') return textResponse('已记录回执')
      const step = (steps.get(source.revision) ?? 0) + 1
      steps.set(source.revision, step)
      if (source.revision === 1) return textResponse('原预览尚未回执')
      if (source.revision > 2 && step === 2) {
        return toolCallResponse(`current-frozen-scope-${source.revision}`, 'jubian_storyboard', { method: 'check_video_scope', ...preview })
      }
      if (source.revision > 2 && step === 1) return toolCallResponse(`legacy-ask-${source.revision}`, 'ask_user_question', {})
      if (step === (source.revision === 2 ? 1 : 3)) {
        return toolCallResponse(`scope-report-${source.revision}`, 'coordinator_report', { task_id: source.taskId, revision: source.revision,
          outcome: source.revision === 2 ? 'needs-input' : 'completed', summary: source.revision === 2 ? oldAdvice : '本轮已完成' })
      }
      return textResponse('已结案')
    })
    let questions = 0
    const checks: unknown[] = []
    const test = await fixture({ unattended: false }, script, ({ ctx }) => {
      ctx.tools.register(defineTool({ name: 'ask_user_question', description: 'Test the legacy follow-up question',
        parameters: {}, output: { schema: { type: 'string' }, render: (_args, result) => [{ type: 'text', text: result }] },
        async execute() { questions++; return 'answered' } }))
      ctx.tools.register(defineTool({ name: 'jubian_storyboard', description: 'Read the existing frozen order only',
        parameters: { method: { type: 'string', required: true }, preview_path: { type: 'string', required: true },
          idempotency_key: { type: 'string', required: true } },
        output: { schema: { type: 'string' }, render: (_args, result) => [{ type: 'text', text: result }] },
        async execute(args, exec) {
          const agent = exec.agent
          if (agent === undefined) throw Error('Missing actual worker for the test')
          checks.push(args)
          recognized.push(ctx.sessionCoordinator.isUnattendedProduction(agent))
          const lookup = vi.spyOn(ctx.agents, 'get').mockReturnValueOnce(undefined)
          try { stale.push(ctx.sessionCoordinator.isUnattendedProduction(agent)) }
          finally { lookup.mockRestore() }
          return '{"items":[{"status":"covered"}]}'
        } }))
    })
    async function human(text: string) {
      test.main.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
      await test.main.whenIdle()
    }
    await human('核对第10集原预览，确认后我再处理。')
    const initial = await test.service.dispatch(test.main, { ...request, instructions: '派发无人值守制作任务' })
    const pending = await waitTask(test, item => item.id === initial.id && latest(item).status === 'needs-report')
    const sessionId = latest(pending).sessionId
    expect(latest(await test.service.stop(test.main.id, initial.id, 1)).status).toBe('stopped')
    await human('仍然只核对第10集，先告诉我实际卡点。')
    await test.service.dispatch(test.main, { ...request, key: 'old-worker-report', taskId: initial.id, expectedRevision: 1, sessionId })
    const old = await waitTask(test, item => item.id === initial.id && latest(item).status === 'needs-input')
    expect(latest(old).unattendedProduction).toBeUndefined()
    await human('请从主会话派发一个无人值守制作任务，把《样例剧》第10集从定稿做到可交付。剧变项目7241。' +
      '只做第10集，按这次授权登记本集制作范围，先查原订单，别重做前9集。交付成片和可编辑剪映草稿。')
    await test.service.dispatch(test.main, { ...request, key: 'revised-production', taskId: initial.id, expectedRevision: 2, sessionId })
    const revised = await waitTask(test, item => item.id === initial.id && latest(item).status === 'completed')
    expect(latest(revised).unattendedProduction).toBe(true)
    expect(latest(revised).sessionId).toBe(sessionId)
    const events = (await test.ctx.sessionQuery.readSession(sessionId)).events
    const brief = events.find(event => event.type === 'user/message' && event.data.id === latest(revised).briefId)
    expect(JSON.stringify(brief)).toContain('check_video_scope')
    expect(JSON.stringify(brief)).toContain('首次付费提交前必须加载 tweet-drama-core')
    expect(JSON.stringify(brief)).toContain('register-scope <本次明确分配的规范集号> --project-id')
    expect(JSON.stringify(brief)).toContain('status=passed、project_id 正确且 effective_episodes 包含本次集号')
    expect(JSON.stringify(brief)).toContain('SOURCE_SUBTITLE_REPAIR_REQUIRED')
    expect(JSON.stringify(brief)).toContain('复用真实 bgm_generation')
    expect(JSON.stringify(brief)).toContain('video_source_review')
    expect(JSON.stringify(brief)).toContain('drama_render speech_coverage')
    expect(JSON.stringify(brief)).toContain('每包完成立即保存真实证据')
    expect(JSON.stringify(brief)).toContain('报告等待前须逐个调用 audio_transcribe，method=inspect，传原 project 和 receipt，wait_seconds=0')
    expect(JSON.stringify(brief)).toContain('回执里的 processing 或 no_query+wait 不能代替本次查询')
    expect(JSON.stringify(brief)).toContain('本次原生结果为 no_query+inspect_receipt，停止轮询该项')
    expect(JSON.stringify(brief)).toContain('禁止重新 start、用 status 恢复上传或更换任务 ID')
    expect(JSON.stringify(brief)).toContain('没有说话人标签的词可用于核对台词和时码。角色身份、声线及人工试听仍须各自证据。')
    expect(JSON.stringify(brief)).toContain('不手动复制候选到交付目录')
    expect(JSON.stringify(brief)).not.toContain(oldAdvice)
    expect(JSON.stringify(events.find(event => event.type === 'tool/result' && event.data.message.toolCallId === 'legacy-ask-3')))
      .toContain('This run is unattended and nobody answers questions.')
    expect(checks).toEqual([{ method: 'check_video_scope', ...preview }])
    expect(questions).toBe(0)
    expect(recognized).toEqual([true])
    expect(test.service.isUnattendedProduction(test.main)).toBe(false)
    await human('第10集接下来由我手动确认，遇到选择就问我。')
    await test.service.dispatch(test.main, { ...request, key: 'manual-production', taskId: initial.id, expectedRevision: 3, sessionId })
    const manual = await waitTask(test, item => item.id === initial.id && latest(item).revision === 4 && latest(item).status === 'completed')
    expect(latest(manual).unattendedProduction).toBeUndefined()
    const manualBrief = (await test.ctx.sessionQuery.readSession(sessionId)).events
      .find(event => event.type === 'user/message' && event.data.id === latest(manual).briefId)
    expect(JSON.stringify(manualBrief)).not.toContain('register-scope')
    expect(JSON.stringify(manualBrief)).not.toContain('SOURCE_SUBTITLE_REPAIR_REQUIRED')
    expect(JSON.stringify(manualBrief)).not.toContain('每包完成立即保存真实证据')
    expect(JSON.stringify(manualBrief)).not.toContain('wait_seconds=0')
    expect(JSON.stringify(manualBrief)).not.toContain('角色身份、声线及人工试听仍须各自证据')
    expect(questions).toBe(1)
    expect(recognized).toEqual([true, false])
    expect(stale).toEqual([false, false])
  })

  it.each(['owned run', 'different run', 'no live lease', 'no service', 'newer revision', 'manual task', 'later human',
    'delivery rejected', 'lease revoked', 'different brief'] as const)(
    'scopes delivery tools and late reports to the verified original watch: %s', async (scenario) => {
      const steps = new Map<number, number>()
      const run = 'a'.repeat(64)
      const noticeId = '0876c48a-9d49-4010-9149-1d812346e839'
      let taskId: string
      let providerCalls = 0
      let completionChecks = 0
      let holdsWatch = true
      const copyScope: boolean[] = []
      const verifiedWatch = ['owned run', 'delivery rejected', 'lease revoked'].includes(scenario)
      const script: Script = Array.from({ length: 36 }, () => (options) => {
        const input = options.messages.findLast(message => message.role === 'user'
          && (message.source?.kind === 'jubian-generation-watch'
            || (message.source?.kind === 'muse-coordination' && message.source.purpose === 'assignment')))
        if (input?.source?.kind === 'jubian-generation-watch') {
          if (options.messages.some(message => message.role === 'tool' && message.toolCallId === 'late-delivery')) return textResponse('已回报')
          if (!options.messages.some(message => message.role === 'tool' && message.toolCallId === 'scope-before-copy')) {
            return toolCallResponse('scope-before-copy', 'scope_for_copy', {})
          }
          if (scenario === 'different brief') return textResponse('当前简报与原任务不符。')
          return toolCallResponse('late-delivery', 'coordinator_report', {
            task_id: taskId, revision: 1, outcome: 'completed', summary: '同一次制作完成，保留原模型和原任务。',
          })
        }
        const source = input?.source
        if (source?.kind !== 'muse-coordination') return textResponse('已记录')
        taskId = source.taskId
        const step = (steps.get(source.revision) ?? 0) + 1
        steps.set(source.revision, step)
        if (source.revision === 1 && step === 1) return toolCallResponse('original-send', 'jubian_storyboard', { method: 'submit_video' })
        const replaysReceipt = source.revision === 1 && scenario === 'owned run'
        if (replaysReceipt && step === 2) return toolCallResponse('replayed-receipt', 'jubian_storyboard', { method: 'submit_video' })
        const reportStep = source.revision === 1 ? 2 + Number(replaysReceipt) : 1
        if (step !== reportStep) return textResponse('等待原后台回执')
        return toolCallResponse(`wait-${source.revision}`, 'coordinator_report', {
          task_id: taskId, revision: source.revision, outcome: 'blocked', summary: '远端生成仍在运行，尚未交付。',
        })
      })
      const test = await fixture({ unattended: false }, script)
      test.ctx.tools.register(defineTool({
        name: 'jubian_storyboard', description: 'Register one isolated provider receipt',
        parameters: { method: { type: 'string', required: true } },
        output: { schema: { type: 'string' }, render: (_args, output) => [{ type: 'text', text: output }],
          preserveBodyMeta: true, presentationMeta: args => ({ generationWatchId: run, submission: { method: args.method } }) },
        async execute() { providerCalls++; return 'one verified isolated provider task' },
      }))
      test.ctx.tools.register(defineTool({
        name: 'scope_for_copy', description: 'Confirm the actual worker role before a copy', parameters: {},
        output: { schema: { type: 'string' }, render: (_args, output) => [{ type: 'text', text: output }] },
        async execute(_args, { agent }) {
          if (agent === undefined) throw Error('Expected the live worker to query its own scope')
          if (scenario === 'different brief') {
            const projection = test.service['unattendedWatch']
            const current = projection.stateOf(agent.session)
            if (current.brief === null) throw Error('Expected the original worker assignment brief')
            const staleBrief = vi.spyOn(projection, 'stateOf').mockReturnValueOnce({
              ...current, brief: { ...current.brief, revision: current.brief.revision + 1 },
            })
            try { copyScope.push(test.service.isUnattendedProduction(agent)) }
            finally { staleBrief.mockRestore() }
          } else copyScope.push(test.service.isUnattendedProduction(agent))
          return 'Recorded the scope before touching delivery files.'
        },
      }))
      if (scenario !== 'no service') test.ctx.provide('jubianNativeWatchRunForNotice', (_agent, id) => {
        if (id !== noticeId || !holdsWatch || scenario === 'no live lease') return undefined
        return scenario === 'different run' ? 'b'.repeat(64) : run
      })
      test.ctx.on('deliverables/validate-completion', async () => {
        completionChecks++
        if (scenario === 'delivery rejected') throw new Error('Strict delivery is incomplete')
        if (scenario === 'lease revoked') holdsWatch = false
      })
      async function human(text: string) {
        test.main.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
        await test.main.whenIdle()
      }
      await human(scenario === 'manual task' ? '第10集手动制作，遇到问题问我。' : '请派发一个无人值守制作任务，只做第10集。')
      const first = await test.service.dispatch(test.main, request)
      const blocked = await waitTask(test, row => row.id === first.id && latest(row).status === 'blocked')
      const sid = latest(blocked).sessionId
      if (scenario === 'newer revision') {
        await human('请派发无人值守制作任务，只处理新的修订。')
        await test.service.dispatch(test.main, { ...request, key: 'revised', sessionId: sid, taskId: first.id, expectedRevision: 1 })
        await waitTask(test, row => row.id === first.id && latest(row).revision === 2 && latest(row).status === 'blocked')
      }
      const worker = test.ctx.agents.get(sid)
      if (worker === undefined) throw Error('Worker fixture missing')
      expect(test.service.isUnattendedProduction(worker)).toBe(false)
      if (scenario === 'later human') {
        worker.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '现在我接手手动剪辑和分享副本。' }] }))
        await worker.whenIdle()
      }
      worker.followup({ ...createUserMessage({
        source: { kind: 'jubian-generation-watch', form: 'notice', summary: '原任务已完成' },
        content: [{ type: 'text', text: '已持有原后台回执。' }],
      }), id: MessageId(noticeId) })
      await worker.whenIdle()
      const history = (await test.ctx.sessionQuery.readSession(sid)).events
      const late = history.find(e => e.type === 'tool/result' && e.data.message.toolCallId === 'late-delivery')
      if (scenario === 'different brief') {
        expect(late).toBeUndefined()
        expect(copyScope).toEqual([false])
        expect(completionChecks).toBe(0)
        expect(test.service.list(test.main.id).find(row => row.id === first.id)?.attempts.map(row => row.status)).toEqual(['blocked'])
        return
      }
      if (late?.type !== 'tool/result') throw Error('Expected the late report result')
      expect(providerCalls).toBe(scenario === 'owned run' ? 2 : 1)
      expect(copyScope).toEqual([verifiedWatch])
      expect(test.service.isUnattendedProduction(worker)).toBe(false)
      expect(completionChecks).toBe(verifiedWatch ? 1 : 0)
      if (scenario === 'owned run') {
        expect(late.data.message.isError).toBe(false)
        const done = await waitTask(test, row => row.id === first.id && latest(row).status === 'completed')
        expect(done.attempts).toHaveLength(1)
        expect(latest(done).sessionId).toBe(sid)
        expect(await receipts(test, first.id)).toContain('同一次制作完成')
      } else {
        expect(late.data.message.isError).toBe(true)
        const reason = scenario === 'delivery rejected' ? 'Strict delivery is incomplete' : scenario === 'later human'
          ? 'Worker input changed' : 'No current assignment belongs to this worker'
        expect(JSON.stringify(late.data.message.content)).toContain(reason)
        const recorded = test.service.list(test.main.id).find(row => row.id === first.id)
        expect(recorded?.attempts.map(row => row.status)).toEqual(scenario === 'newer revision' ? ['blocked', 'blocked'] : ['blocked'])
      }
    })

  it('denies questions to Main and to an assigned worker, but not to another Session', async () => {
    let asked = 0
    const test = await fixture({ redispatchLimit: 0 }, undefined, (setupTest) => {
      setupTest.ctx.tools.register(defineTool({ name: 'ask_user_question', description: 'Test question',
        parameters: { questions: { type: 'array', required: true, items: { type: 'object', additionalProperties: true, properties: {} } } },
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
        async execute() { asked++; return 'answered' } }))
    })
    const ask = (agent: typeof test.main) => executeToolFixture(test.ctx, { agent, name: 'ask_user_question',
      arguments: { questions: [{ id: 'q', question: '继续吗？' }] }, callId: ToolCallId(`ask-${agent.id}`), signal: new AbortController().signal })
    expect((await ask(test.main)).isError).toBe(true)
    const listed = await executeToolFixture(test.ctx, { agent: test.main, name: 'coordinator_tasks', arguments: {},
      callId: ToolCallId('main-tasks'), signal: new AbortController().signal })
    expect(listed.isError).not.toBe(true)
    expect(listed.content).toEqual([{ type: 'text', text: '{"tasks":[],"total":0,"truncated":false}' }])
    const task = await test.service.dispatch(test.main, request)
    await waitTask(test, item => latest(item).attention !== undefined)
    const worker = test.ctx.agents.get(latest(task).sessionId)!
    const denied = await ask(worker)
    expect(denied.isError).toBe(true)
    expect(JSON.stringify(denied.content)).toContain('This run is unattended and nobody answers questions.')
    expect((await ask(await test.makeAgent('ordinary'))).isError).not.toBe(true)
    const host = await executeToolFixture(test.ctx, { name: 'ask_user_question', arguments: { questions: [{ id: 'q', question: '继续吗？' }] },
      callId: ToolCallId('ask-host'), signal: new AbortController().signal })
    expect(host.isError).not.toBe(true)
    expect(asked).toBe(2)
    const tools = test.adapter.requests.at(0)?.tools?.map(tool => tool.name) ?? []
    expect(tools).toContain('coordinator_dispatch')
    expect(tools).not.toContain('ask_user_question')
  })

  it.each([true, false])('dispatches from a schedule reminder only when unattended is %s', async (unattended) => {
    const test = await fixture({ unattended, redispatchLimit: 0 }, reporting('completed', '已上传剧本'))
    test.main.followup(createUserMessage({ source: { kind: 'schedule' }, content: [{ type: 'text', text: '领取今天的候选并派发' }] }))
    await test.main.whenIdle()
    const task = await test.service.dispatch(test.main, request)
    const inputs = await forwarded(test, latest(task).sessionId)
    expect(inputs.map(input => input.source.kind)).toEqual([unattended ? 'schedule' : 'user'])
    expect(JSON.stringify(inputs)).toContain(unattended ? '领取今天的候选并派发' : '转写红果短剧《山河》')
    const done = await waitTask(test, item => latest(item).status === 'completed')
    expect(latest(done).report?.summary).toBe('已上传剧本')
  })

  it('tells Main about unattended routing and task folders in its system prompt', async () => {
    const test = await fixture({ taskRoot: 'tasks' })
    const requests = JSON.stringify(test.adapter.requests)
    expect(requests).toContain('本部署无人值守')
    expect(requests).toContain('最新一条用户消息或定时提醒')
    expect(requests).toContain('每个任务在自己的文件夹里执行，不传 cwd')
    expect(requests).not.toContain('新建的执行会话默认和你在同一工作目录')
    expect(mainSessionPrompt({ unattended: false, taskFolders: true })).toContain('需要用户选择或填写时用选择或表单卡片')
  })

  it('re-dispatches a waiting task whose worker could not start', async () => {
    const test = await fixture({ maxWorkers: 1, redispatchLimit: 1 })
    const holds = new Map<SessionId, { job: JobId; done: PromiseWithResolvers<JobOutcome> }>()
    test.ctx.on('agent/pre-step', async ({ agent }, next) => {
      if (agent !== test.main && !holds.has(agent.id) && holds.size === 0) {
        const done = Promise.withResolvers<JobOutcome>()
        const job = test.ctx.jobs.start({ kind: 'bash', label: 'held worker', owner: agent.id,
          run: () => ({ cancel() { done.resolve({ status: 'killed' }) }, done: done.promise }) })
        holds.set(agent.id, { job, done })
      }
      return next()
    })
    const first = await test.service.dispatch(test.main, request)
    const queued = await test.service.dispatch(test.main, { ...request, key: 'drama-2', title: '转写《江湖》' })
    expect(latest(queued).status).toBe('dispatching')
    const creation = vi.spyOn(test.ctx.sessionController, 'create').mockRejectedValueOnce(new Error('worker creation unavailable'))
    onTestFinished(() => { creation.mockRestore() })
    await vi.waitFor(() => { expect(holds.has(latest(first).sessionId)).toBe(true) })
    const held = holds.get(latest(first).sessionId)!
    held.done.resolve({ status: 'completed' })
    await test.ctx.jobs.wait(held.job, 15000, latest(first).sessionId)
    const retried = await waitTask(test, item => item.id === queued.id && item.attempts.length === 2 && latest(item).status !== 'dispatching')
    expect(retried.attempts[0]?.status).toBe('interrupted')
    expect(retried.attempts[0]?.issue).toContain('worker creation unavailable')
    expect(latest(retried).redispatch).toEqual({ after: 'interrupted' })
    expect(test.ctx.agents.get(latest(retried).sessionId)).toBeDefined()
  })
})

describe('unattended follow-up', () => {
  const question = (setupTest: Awaited<ReturnType<typeof setup>>, count: { value: number }) => {
    setupTest.ctx.tools.register(defineTool({ name: 'ask_user_question', description: 'Test question',
      parameters: { questions: { type: 'array', required: true, items: { type: 'object', additionalProperties: true, properties: {} } } },
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      async execute() { count.value++; return 'answered' } }))
  }

  it('applies the worker denial through the subagent tree of an assigned worker', async () => {
    const count = { value: 0 }
    const test = await fixture({ redispatchLimit: 0 }, undefined, (setupTest) => { question(setupTest, count) })
    const task = await test.service.dispatch(test.main, request)
    await waitTask(test, item => latest(item).attention !== undefined)
    const worker = test.ctx.agents.get(latest(task).sessionId)!
    const handle = await test.ctx.agents.create({ sessionId: SessionId('delegated-child'),
      meta: { cwd: latest(task).cwd, origin: 'subagent', parentSession: worker.id }, agentOptions: { provider: 'mock', model: 'mock' } })
    const child = handle.agent
    const ask = () => executeToolFixture(test.ctx, { agent: child, name: 'ask_user_question',
      arguments: { questions: [{ id: 'q', question: '继续吗？' }] }, callId: ToolCallId(`ask-child-${count.value}`), signal: new AbortController().signal })
    expect((await ask()).isError).not.toBe(true)
    const root = vi.spyOn(test.ctx.subagents, 'rootOf').mockReturnValue(worker)
    onTestFinished(() => { root.mockRestore() })
    expect(JSON.stringify((await ask()).content)).toContain('This run is unattended and nobody answers questions.')
    root.mockImplementation(() => { throw new Error('subagent runtime unavailable') })
    const failed = await ask().then(result => JSON.stringify(result.content), (error: unknown) => String(error))
    expect(failed).toContain('subagent runtime unavailable')
    expect(count.value).toBe(1)
  })

  it('waits while an interrupted worker is busy and re-dispatches once its direct work is quiescent', async () => {
    const test = await fixture()
    const held = Promise.withResolvers<{ job: JobId; done: PromiseWithResolvers<JobOutcome>; owner: SessionId }>()
    let started = false
    test.ctx.on('agent/pre-step', async ({ agent }, next) => {
      if (agent !== test.main && !started) {
        started = true
        const done = Promise.withResolvers<JobOutcome>()
        const job = test.ctx.jobs.start({ kind: 'bash', label: 'held worker', owner: agent.id,
          run: () => ({ cancel() { done.resolve({ status: 'killed' }) }, done: done.promise }) })
        held.resolve({ job, done, owner: agent.id })
      }
      return next()
    })
    const task = await test.service.dispatch(test.main, request)
    const hold = await held.promise
    const worker = test.ctx.agents.get(latest(task).sessionId)!
    await worker.whenIdle()
    worker.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '先看一下第一集' }] }))
    const interrupted = await waitTask(test, item => latest(item).notifiedStatus === 'interrupted')
    expect(interrupted.attempts).toHaveLength(1)
    expect(latest(interrupted).attention).toBeUndefined()
    hold.done.resolve({ status: 'completed' })
    await test.ctx.jobs.wait(hold.job, 15000, hold.owner)
    const retried = await waitTask(test, item => item.attempts.length === 2)
    expect(retried.attempts[0]?.status).toBe('needs-report')
    expect(latest(retried).redispatch).toEqual({ after: 'needs-report' })
  })

  it('marks an interrupted task for attention when its execution subtree cannot be verified', async () => {
    const test = await fixture({}, [
      textResponse('main'),
      () => {
        const listing = vi.spyOn(test.ctx.subagents, 'listDescendants').mockRejectedValue(new Error('catalog unavailable'))
        onTestFinished(() => { listing.mockRestore() })
        return textResponse('worker finished')
      },
      ...Array.from({ length: 20 }, () => textResponse('ack')),
    ])
    await test.service.dispatch(test.main, request)
    const marked = await waitTask(test, item => latest(item).attention !== undefined)
    expect(marked.attempts).toHaveLength(1)
    expect(latest(marked).status).toBe('interrupted')
    expect(latest(marked).attention?.reason).toContain('the execution subtree could not be verified')
    expect(latest(marked).attention?.reason).toContain('catalog unavailable')
  })

  it('marks the task for attention when its automatic re-dispatch cannot start', async () => {
    const test = await fixture()
    const creation = vi.spyOn(test.ctx.sessionController, 'create').mockRejectedValue(new Error('worker creation unavailable'))
    onTestFinished(() => { creation.mockRestore() })
    await expect(test.service.dispatch(test.main, request)).rejects.toThrow('worker creation unavailable')
    const marked = await waitTask(test, item => latest(item).attention !== undefined)
    expect(marked.attempts.map(attempt => attempt.status)).toEqual(['interrupted', 'interrupted'])
    expect(latest(marked).attention?.reason).toBe('interrupted: The automatic re-dispatch could not start: Error: worker creation unavailable')
  })

  it('marks the task for attention when its automatic re-dispatch cannot be recorded', async () => {
    const test = await fixture()
    // Hold the follow-up's first read of Main's log so the injected failure hits its revision write.
    const gate = Promise.withResolvers<undefined>()
    let armed = false
    const read = test.ctx.sessionQuery.readSession.bind(test.ctx.sessionQuery)
    const reading = vi.spyOn(test.ctx.sessionQuery, 'readSession').mockImplementation(async (id) => {
      if (armed && id === test.main.id) {
        armed = false
        await gate.promise
      }
      return read(id)
    })
    const creation = vi.spyOn(test.ctx.sessionController, 'create').mockImplementationOnce(async () => {
      armed = true
      throw new Error('worker creation unavailable')
    })
    onTestFinished(() => { creation.mockRestore(); reading.mockRestore() })
    await expect(test.service.dispatch(test.main, request)).rejects.toThrow('worker creation unavailable')
    test.pool.failNextWrites = 1
    gate.resolve(undefined)
    const marked = await waitTask(test, item => latest(item).attention !== undefined)
    expect(marked.attempts).toHaveLength(1)
    expect(latest(marked).attention?.reason).toContain('interrupted: the automatic re-dispatch could not be recorded')
    expect(latest(marked).attention?.reason).toContain('injected write failure')
  })

  it('follows up a task left unresolved before unattended mode was enabled', async () => {
    const test = await fixture({ unattended: false }, reporting('failed', '下载失败'))
    await test.service.dispatch(test.main, request)
    await waitTask(test, item => latest(item).notifiedStatus === 'failed')
    await test.fiber.dispose()
    await test.ctx.plugin(Coordinator, { unattended: true })
    const retried = await waitTask(test, item => item.attempts.length === 2 && latest(item).status === 'failed')
    expect(latest(retried).redispatch).toEqual({ after: 'failed' })
  })

  it('marks a failed dispatch for attention at once when automatic re-dispatch is disabled', async () => {
    const test = await fixture({ redispatchLimit: 0 })
    const creation = vi.spyOn(test.ctx.sessionController, 'create').mockRejectedValueOnce(new Error('worker creation unavailable'))
    onTestFinished(() => { creation.mockRestore() })
    await expect(test.service.dispatch(test.main, request)).rejects.toThrow('worker creation unavailable')
    const marked = await waitTask(test, item => latest(item).notifiedStatus === 'interrupted')
    expect(marked.attempts).toHaveLength(1)
    expect(latest(marked).attention?.reason).toBe('interrupted: Error: worker creation unavailable')
    expect(await receipts(test, marked.id)).toContain('"attention":{"reason":"interrupted: Error: worker creation unavailable"')
  })

  it('restarts the count after a Main revision and forwards every earlier Main input to the next fresh worker', async () => {
    const test = await fixture()
    const task = await test.service.dispatch(test.main, request)
    await waitTask(test, item => item.attempts.length === 2 && latest(item).attention !== undefined)
    await test.service.stop(test.main.id, task.id, 2)
    test.main.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '片尾彩蛋也要转写。' }] }))
    await test.main.whenIdle()
    await test.service.dispatch(test.main, { ...request, key: 'drama-1-revised', taskId: task.id, expectedRevision: 2 })
    const done = await waitTask(test, item => item.attempts.length === 4 && latest(item).attention !== undefined)
    expect(done.attempts.map(attempt => attempt.redispatch?.after ?? null)).toEqual([null, 'needs-report', null, 'needs-report'])
    const inputs = await forwarded(test, latest(done).sessionId)
    expect(inputs.map(input => input.content)).toEqual([
      [{ type: 'text', text: '转写红果短剧《山河》，交付剧本。' }],
      [{ type: 'text', text: '片尾彩蛋也要转写。' }],
    ])
  })

  it('returns Main to the attended prompt when the coordinator unloads', async () => {
    const test = await fixture()
    expect(JSON.stringify(test.adapter.requests.at(-1))).toContain('本部署无人值守')
    await test.fiber.dispose()
    test.main.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '状态如何？' }] }))
    await test.main.whenIdle()
    const last = JSON.stringify(test.adapter.requests.at(-1))
    expect(last).toContain('新建的执行会话默认和你在同一工作目录')
    expect(last).not.toContain('本部署无人值守')
  })
})

describe('task folders', () => {
  it('runs each task in its own created folder and keeps revisions there', async () => {
    const test = await fixture({ unattended: false, taskRoot: 'tasks' })
    const a = await test.service.dispatch(test.main, request)
    const b = await test.service.dispatch(test.main, { ...request, key: 'drama-2', title: '转写《江湖》' })
    const taskRoot = test.taskRoot!
    expect(latest(a).cwd).toBe(join(taskRoot, a.id))
    expect(latest(b).cwd).toBe(join(taskRoot, b.id))
    expect((await stat(latest(a).cwd)).isDirectory()).toBe(true)
    // The worker joins the Workspace registered for its folder, which stores the canonical spelling.
    const workerFolder = await realpath(latest(a).cwd)
    expect(test.ctx.agents.get(latest(a).sessionId)?.session.header.cwd).toBe(workerFolder)
    await expect(test.service.dispatch(test.main, { ...request, key: 'drama-3', cwd: taskRoot })).rejects.toThrow('own folder; omit cwd')
    await waitTask(test, item => item.id === a.id && latest(item).status === 'needs-report')
    await expect(test.service.dispatch(test.main, { ...request, key: 'drama-4', sessionId: latest(a).sessionId }))
      .rejects.toThrow('reuse only a worker of this task')
    await test.service.stop(test.main.id, a.id, 1)
    const revised = await test.service.dispatch(test.main, { ...request, key: 'drama-1-again', taskId: a.id, expectedRevision: 1,
      sessionId: latest(a).sessionId, cwd: latest(a).cwd })
    expect(latest(revised).cwd).toBe(workerFolder)
    await waitTask(test, item => item.id === b.id && latest(item).status === 'needs-report')
    await test.service.stop(test.main.id, b.id, 1)
    const fresh = await test.service.dispatch(test.main, { ...request, key: 'drama-2-again', taskId: b.id, expectedRevision: 1 })
    expect(latest(fresh).sessionId).not.toBe(latest(b).sessionId)
    expect(latest(fresh).cwd).toBe(latest(b).cwd)
  })

  it('rejects a relative task root when the plugin loads', async () => {
    const test = await fixture({ unattended: false })
    await test.fiber.dispose()
    await expect(test.ctx.plugin(Coordinator, { taskRoot: 'relative/tasks' }).await()).rejects.toThrow('absolute')
  })
})

describe('unattended stall recovery', () => {
  /** Each worker's first turn calls `hang`, which returns only when the turn is cancelled; later requests answer with text. */
  function hanging(): Script {
    const hung = new Set<string>()
    return Array.from({ length: 60 }, () => (options) => {
      const assignment = options.messages.findLast(message => message.role === 'user'
        && message.source?.kind === 'muse-coordination' && message.source.purpose === 'assignment')
      if (assignment?.source?.kind === 'muse-coordination') {
        const key = `${assignment.source.taskId}:${assignment.source.revision}`
        if (!hung.has(key)) {
          hung.add(key)
          return toolCallResponse(`hang-${key}`, 'hang', {})
        }
      }
      return textResponse('ack')
    })
  }

  function hangTool(test: Awaited<ReturnType<typeof setup>>, started: string[], withJob = false): void {
    test.ctx.tools.register(defineTool({ name: 'hang', description: 'Wait until cancelled', parameters: {},
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      async execute(_args, exec) {
        started.push(String(exec.agent?.id))
        if (withJob && exec.agent !== undefined) {
          const done = Promise.withResolvers<JobOutcome>()
          test.ctx.jobs.start({ kind: 'bash', label: 'generation watch', owner: exec.agent.id,
            run: () => ({ cancel() { done.resolve({ status: 'killed' }) }, done: done.promise }) })
        }
        await new Promise((resolve) => { exec.signal.addEventListener('abort', resolve, { once: true }) })
        return 'cancelled'
      } }))
  }

  it('cancels a turn with no activity and re-dispatches it, then marks the task once re-dispatches are used', async () => {
    const started: string[] = []
    const test = await fixture({ stallRecoveryMs: 300, redispatchLimit: 1 }, hanging(), (setupTest) => { hangTool(setupTest, started) })
    const task = await test.service.dispatch(test.main, request)
    const marked = await waitTask(test, item => item.id === task.id && latest(item).attention !== undefined)
    expect(marked.attempts.map(attempt => ({ status: attempt.status, redispatch: attempt.redispatch })))
      .toEqual([
        { status: 'interrupted', redispatch: undefined },
        { status: 'interrupted', redispatch: { after: 'interrupted' } },
      ])
    expect(marked.attempts[0]?.issue).toMatch(/^Stalled: \d+ min with no Session event or live job; the turn was cancelled/u)
    expect(latest(marked).attention?.reason).toMatch(/^interrupted: Stalled: /u)
    expect(new Set(started).size).toBe(2)
    // Later checks see no running revision and leave the marked task as it is.
    await new Promise(resolve => setTimeout(resolve, 400))
    expect(test.ctx.sessionCoordinator.list(test.main.id).find(item => item.id === task.id)?.attempts).toEqual(marked.attempts)
    for (const attempt of marked.attempts) {
      const worker = test.ctx.agents.get(attempt.sessionId)
      if (worker !== undefined) expect(worker.status).toBe('idle')
    }
  })

  it.each([
    ['a live job holds the turn', { stallRecoveryMs: 300 }, true],
    ['the deployment is attended', { unattended: false, stallRecoveryMs: 300 }, false],
    ['recovery is disabled', { stallRecoveryMs: 0 }, false],
    ['the worker is not loaded', { stallRecoveryMs: 300 }, false, 'unloaded'],
    ['its subagents cannot be listed', { stallRecoveryMs: 300 }, false, 'unlisted'],
  ] as const)('leaves a quiet running turn alone when %s', async (_label, config, withJob, fault?: 'unloaded' | 'unlisted') => {
    const started: string[] = []
    const test = await fixture({ redispatchLimit: 0, ...config }, hanging(), (setupTest) => { hangTool(setupTest, started, withJob) })
    const task = await test.service.dispatch(test.main, request)
    await vi.waitFor(() => { expect(started).toHaveLength(1) })
    if (fault === 'unlisted') vi.spyOn(test.ctx.subagents, 'listDescendants').mockRejectedValue(new Error('catalog unavailable'))
    if (fault === 'unloaded') {
      const get = test.ctx.agents.get.bind(test.ctx.agents)
      vi.spyOn(test.ctx.agents, 'get').mockImplementation(id => id === latest(task).sessionId ? undefined : get(id))
    }
    await new Promise(resolve => setTimeout(resolve, 1200))
    const current = test.ctx.sessionCoordinator.list(test.main.id).find(item => item.id === task.id)
    expect(current?.attempts.map(attempt => attempt.status)).toEqual(['running'])
    vi.restoreAllMocks()
    await test.service.stop(test.main.id, task.id, latest(task).revision)
  })
})
