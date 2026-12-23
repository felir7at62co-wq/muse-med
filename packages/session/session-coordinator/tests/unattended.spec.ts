/** Unattended routing through the native loop: automatic re-dispatch, attention marks, schedule input and task folders. */
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { createUserMessage, MessageId, ToolCallId } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-schedule'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import type { JobId, JobOutcome } from '@deepseek-ai/dsh-jobs'
import { SESSION_FORMAT_VERSION, SessionId } from '@deepseek-ai/dsh-session'
import { toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { generationLogPath } from '../../session-persistence-jsonl/src/format.ts'
import Goals from '../../../goal/goal/src/index.ts'
import Coordinator, { type Config } from '../src/index.ts'
import { latest, revise } from '../src/ledger.ts'
import { workClock } from '../src/production-queue.ts'
import { mainSessionPrompt } from '../src/prompt.ts'
import type { CoordinationTask, CoordinationTaskId, DispatchRequest } from '../src/types.ts'
import { setup, textResponse } from './fixture.ts'

type Script = Parameters<typeof setup>[1]

/** Answer each first delivery of an assignment with `outcome`; every other request replies with text. */
function reporting(outcome: 'completed' | 'failed' | 'blocked' | 'needs-input', summary: string, candidate = false): Script {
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
          ...candidate ? { candidate_video: 'working.mp4', candidate_draft: 'draft_content.json' } : {},
        })
      }
    }
    return textResponse('ack')
  })
}

async function fixture(config: Config = {}, script: Script = Array.from({ length: 60 }, () => textResponse('ack')),
  before?: (test: Awaited<ReturnType<typeof setup>>) => void, projectRoot = false) {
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
  const main = await test.makeAgent('main', 'main-session', projectRoot ? root : undefined)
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
  it('keeps a discovered project pinned when another copy appears in the root', async () => {
    const test = await fixture({ unattended: false }, reporting('blocked', '缺资料'), undefined, true)
    const folder = join(test.root, 'short-drama', '雪夜拾金')
    await mkdir(folder, { recursive: true })
    await writeFile(join(folder, 'project_config.json'), '{"jubian_script_id":42}')
    const say = async () => {
      test.main.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '生成第1到4集，我自己终审' }] }))
      await test.main.whenIdle()
    }
    await say()
    const dispatch = (key: string) => test.service.dispatch(test.main, { ...request, key, humanReviewEpisode: 1 })
    const task = await dispatch('child')
    expect(latest(task).cwd).toBe(await realpath(folder))
    await writeFile(join(test.root, 'project_config.json'), '{"jubian_script_id":42}')
    await expect(dispatch('same')).rejects.toThrow('不能改变')
    await say()
    await expect(dispatch('copy')).rejects.toThrow('其他目录')
  })

  it('does not overlap an ordinary worker or accept its candidate as reviewed', async () => {
    const test = await fixture({ unattended: false }, undefined, undefined, true)
    await writeFile(join(test.root, 'project_config.json'), '{"jubian_script_id":42}')
    const say = async () => {
      test.main.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '做1到4集，我自己审' }] }))
      await test.main.whenIdle()
    }
    await say()
    const ordinary = await test.service.dispatch(test.main, { ...request, cwd: test.root })
    const worker = test.ctx.agents.get(latest(ordinary).sessionId)
    if (!worker) throw new Error('Worker is not live')
    await worker.whenIdle()
    await expect(test.service.report(worker, ordinary.id, 1, 'completed', '好了', undefined,
      { video: 'episode.mp4', draft: 'draft_content.json' })).rejects.toThrow('不是人工终审')
    const dispatch = () => test.service.dispatch(test.main, { ...request, key: 'batch', humanReviewEpisode: 1, cwd: test.root })
    await expect(dispatch()).rejects.toThrow('不能改变')
    await say()
    await expect(dispatch()).rejects.toThrow('在途任务')
  })

  it('keeps identical candidate titles and a claimed session ID from granting another role access', async () => {
    const test = await fixture({ unattended: false }, undefined, undefined, true)
    await writeFile(join(test.root, 'project_config.json'), '{"jubian_script_id":42}')
    const verify = vi.fn(async () => true as const)
    test.ctx.on('deliverables/verify-human-candidate', verify)
    test.main.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '做1到4集，我自己审' }] }))
    await test.main.whenIdle()
    const original = await test.service.dispatch(test.main, { ...request, humanReviewEpisode: 1, cwd: test.root })
    const worker = test.ctx.agents.get(latest(original).sessionId)
    if (!worker) throw new Error('Candidate worker is not live')
    await worker.whenIdle()
    const other = await test.makeAgent('same-project-ordinary', 'short-drama', test.root)
    const assignmentState = () => test.service.list(test.main.id).map(task => ({
      id: task.id, title: task.title, revision: latest(task).revision, worker: latest(task).sessionId,
      status: latest(task).status, report: latest(task).report,
    }))
    const pending = assignmentState()
    const claimed = { ...request, key: 'claimed-worker', humanReviewEpisode: 1, cwd: test.root, sessionId: worker.id }
    await expect(test.service.dispatch(other, claimed)).rejects.toThrow('Only a live main-session Agent')
    await expect(test.service.dispatch(test.main, claimed)).rejects.toThrow('Worker already has an unsettled task')
    await expect(test.service.dispatch(test.main, { ...claimed, sessionId: other.id })).rejects.toThrow('终审')
    await expect(test.service.report(other, original.id, latest(original).revision, 'completed', original.title, undefined,
      { video: 'episode.mp4', draft: 'draft_content.json' })).rejects.toThrow('No current assignment belongs to this worker')
    expect(verify).not.toHaveBeenCalled()
    expect(assignmentState()).toEqual(pending)
    expect(test.service.list(other.id)).toEqual([])
  })

  it.each(['advance', 'pause', 'missing', 'rebind'])('queues personal review without a magic summary: %s', async (mode) => {
    const test = await fixture({ unattended: false, maxWorkers: 5 }, reporting('completed', '已经备好', mode !== 'missing'), undefined, true)
    const config = join(test.root, 'project_config.json')
    await writeFile(config, '{"jubian_script_id":42}')
    const gate = Promise.withResolvers<boolean>()
    test.ctx.on('tools/execute', async (exec, next) => {
      if (exec.name === 'coordinator_report') await gate.promise
      return next()
    }, { prepend: true })
    const verify = vi.fn(async (entry: { episode: number }): Promise<true | undefined> => {
      if (entry.episode === 2) throw Object.assign(new Error('缺同版选源清单'), { name: 'CandidateEvidenceError' })
      return true
    })
    test.ctx.on('deliverables/verify-human-candidate', verify)
    const say = async (text: string) => {
      test.main.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
      await test.main.whenIdle()
    }
    const submit = (episode: number, key = String(episode)) => test.service.dispatch(test.main, {
      ...request, title: '做剧', key, humanReviewEpisode: episode, cwd: test.root,
    })
    try {
      for (const text of ['做第1集，我自己审', '先看第1集再做1到4集，我自己审', '做1到4集', '复刻第1至4集，我来审', '项目43，做1到4集，我自己审']) {
        await say(text)
        await expect(submit(1)).rejects.toThrow('终审')
      }
      await say('请把第1到4集都做好，成片我自己看。' + '。'.repeat(160))
      await expect(test.service.dispatch(test.main, { ...request, humanReviewEpisode: 1, cwd: await realpath(tmpdir()) })).rejects.toThrow('终审')
      await expect(submit(5)).rejects.toThrow('终审')
      const result = await executeToolFixture(test.ctx, { name: 'coordinator_dispatch', agent: test.main,
        arguments: { request_key: 'first', title: '做剧', instructions: '独立制作', reason: '本人终审', human_review_episode: 1 },
        callId: ToolCallId('review-dispatch'), signal: new AbortController().signal })
      expect(result.isError, JSON.stringify(result.content)).not.toBe(true)
      const first = await submit(1, 'duplicate')
      expect(latest(first).key).toBe('first')
      const second = await submit(2)
      expect((await submit(2)).id).toBe(second.id)
      await expect(test.service.dispatch(test.main, { ...request, cwd: test.root })).rejects.toThrow('本批已有')
      await submit(3)
      const fourth = await submit(4)
      expect(latest(fourth).status).toBe('dispatching')
      expect(test.ctx.agents.get(latest(fourth).sessionId)).toBeUndefined()
      if (mode === 'pause') await say('暂停制作')
      await say('不打断，问一下现在进度怎么样？')
      if (mode === 'rebind') await writeFile(config, '{"jubian_script_id":43}')
      gate.resolve(true)
      const done = await waitTask(test, row => row.id === fourth.id && latest(row).notifiedStatus !== null)
      expect(latest(done).status).toBe(mode === 'advance' ? 'completed' : 'blocked')
      if (mode === 'advance') {
        expect(latest(done).report?.candidate?.video).toBe('working.mp4')
        expect(latest(done).report?.files).toEqual([])
        expect(await receipts(test, done.id)).toContain('"pendingReview":true')
        const blocked = await waitTask(test, row => row.id === second.id && latest(row).notifiedStatus === 'blocked')
        expect(latest(blocked).report?.summary).toContain('缺同版选源清单')
        const notice = await receipts(test, second.id)
        expect(notice).toContain('"pendingReview":false')
        expect(notice).toContain('本集待补')
        expect(notice).toContain('修订一次')
        expect(notice).not.toContain('仅候选待审')
        expect((await submit(4, 'again')).id).toBe(done.id)
        expect((await submit(4)).id).toBe(done.id)
        const retry = { ...request, taskId: second.id, expectedRevision: latest(second).revision, cwd: test.root }
        await say('做1到4集，我自己审')
        await expect(test.service.dispatch(test.main, { ...retry, key: 'wrong', humanReviewEpisode: 3 })).rejects.toThrow('终审')
        verify.mockRejectedValueOnce(new Error('unreadable'))
        const revised = await test.service.dispatch(test.main, { ...retry, key: 'recover' })
        expect(latest(revised).humanReview?.episode).toBe(2)
        await waitTask(test, row => row.id === second.id && latest(row).notifiedStatus === 'blocked')
        expect(await receipts(test, second.id)).toContain('不循环修订')
        verify.mockRejectedValueOnce(new Error('changed'))
        expect(latest(await submit(4, 'revised')).status).toBe('blocked')
        expect(test.service.list(test.main.id)).toHaveLength(4)
      } else if (mode !== 'missing') expect(test.ctx.agents.get(latest(fourth).sessionId)).toBeUndefined()
    } finally { gate.resolve(true) }
  })

  it('keeps the same progress question neutral for personal review without skipping a pause', async () => {
    const test = await fixture({ unattended: false }, reporting('blocked', '待核'), undefined, true)
    await writeFile(join(test.root, 'project_config.json'), '{"jubian_script_id":42}')
    const say = async (text: string) => {
      test.main.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
      await test.main.whenIdle()
    }
    const submit = (episode: number) => test.service.dispatch(test.main, {
      ...request, title: '做剧', key: String(episode), humanReviewEpisode: episode, cwd: test.root,
    })
    const inquiry = '不打断，问一下现在做到哪一集了？'
    await say('做1到4集，我自己审')
    const first = await submit(1)
    await waitTask(test, item => item.id === first.id && latest(item).notifiedStatus === 'blocked')
    await say(inquiry)
    const second = await submit(2)
    expect(latest(second).sourceSeq).toBe(latest(first).sourceSeq)
    await waitTask(test, item => item.id === second.id && latest(item).notifiedStatus === 'blocked')
    await say('暂停制作，等我看过再说')
    await say(inquiry)
    await expect(submit(3)).rejects.toThrow('终审')
  })

  const queuedInputs = ['progress', 'pause', 'directory', 'handoff', 'budget', 'wait', 'mixed', 'video', 'model', 'goal',
    'pending', 'worker', 'worker directory', 'late pause', 'cloud', 'project', 'new session', 'preview', 'amount',
    'pending schedule', 'late archive', 'pause after worker read']
  it.each(queuedInputs)('checks queued stage input after a progress question: %s', async (scenario) => {
    vi.stubEnv('MUSE_UNATTENDED_QUEUE', '1')
    onTestFinished(() => { vi.unstubAllEnvs() })
    const config = { unattended: true, maxWorkers: 1, redispatchLimit: 0 }
    const test = await fixture(config, reporting('completed', 'ok'), undefined, true)
    const worker = await test.makeAgent('progress-worker', 'short-drama', test.root)
    const held = Promise.withResolvers<JobOutcome>()
    const job = test.ctx.jobs.start({ owner: worker.id, kind: 'bash', label: 'local output',
      run: () => ({ done: held.promise, cancel() { held.resolve({ status: 'killed' }) } }) })
    const say = async (text: string) => {
      test.main.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
      await test.main.whenIdle()
    }
    const original = '请启动一次无人值守制作。'
    const direct = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '先暂停制作' }] })
    const category = scenario === 'cloud' ? 'cloud' as const : 'check' as const
    const stage = { ...request, sessionId: worker.id, production: { episode: 1, stage: category, unit: 'caption', after: [] } }
    try {
      await say(original)
      expect(latest(await test.service.dispatch(test.main, stage)).status).toBe('dispatching')
      if (scenario === 'pause') await say('暂停制作，等我确认')
      if (scenario === 'directory') test.main.session.append('working-directory/change', { cwd: join(test.root, 'other') })
      if (scenario === 'video') test.main.session.append('jubian/video-selection', { selection: { key: 'changed', modelId: 'model', modelName: 'Model',
        platformId: 'platform', standardId: 1, resolution: '720p', genTypes: [1], ratios: ['16:9'], maxDurationSeconds: null, revision: 1 } })
      if (scenario === 'model') test.main.session.append('model/selection', { provider: 'mock', model: 'other' })
      if (scenario === 'goal') {
        await test.ctx.plugin(Goals)
        const goal = test.ctx.goals.create(test.main, { objective: '等待批准' })
        test.ctx.goals.wait(test.main, goal, { reason: 'input', message: '先等明确通知' })
      }
      if (scenario === 'handoff') await say('转给同事，另开子会话')
      if (scenario === 'budget') await say('费用上限改为十元，先报价')
      if (scenario === 'amount') await say('费用是多少？')
      if (scenario === 'preview') await say('只看预览，不授权付费')
      if (scenario === 'project') await say('转到另一个项目')
      if (scenario === 'new session') await say('去新子会话继续')
      if (scenario === 'wait') await say('先等我通知')
      if (scenario === 'mixed') await say('现在做到哪一集了？先别往下做')
      await say('不打断，问一下现在做到哪一集了？')
      if (scenario === 'pending') test.main.send(createUserMessage({
        source: { kind: 'user' }, content: [{ type: 'text', text: '先暂停' }],
      }), 'next-turn', false)
      if (scenario === 'pending schedule') test.main.send(createUserMessage({
        source: { kind: 'schedule' }, content: [{ type: 'text', text: '请先核原制作计划。' }],
      }), 'next-turn', false)
      if (scenario === 'worker directory') worker.session.append('working-directory/change', { cwd: join(test.root, 'other') })
      if (scenario === 'worker') {
        worker.followup(direct)
        await worker.whenIdle()
      }
      await expect(test.service.dispatch(test.main, { ...stage, key: 'another-stage',
        production: { ...stage.production, episode: 2 } })).rejects.toThrow('无人值守')
      await test.fiber.dispose()
      await test.ctx.plugin(Coordinator, config)
      const dispatch = () => test.ctx.sessionCoordinator.dispatch(test.main, stage)
      const [first, second] = await Promise.all([dispatch(), dispatch()])
      expect(first.id).toBe(second.id)
      if (scenario === 'late pause') {
        const resolve = test.ctx.sessionController.resolveAgent.bind(test.ctx.sessionController)
        vi.spyOn(test.ctx.sessionController, 'resolveAgent').mockImplementation(async (...args) => {
          const resolved = await resolve(...args)
          if (args[0] === worker.id) await say('暂停，等我通知')
          return resolved
        })
      }
      if (scenario === 'late archive' || scenario === 'pause after worker read') {
        let reachedWorker = false
        let changed = false
        const read = test.ctx.sessionQuery.readSession.bind(test.ctx.sessionQuery)
        const intercept = vi.spyOn(test.ctx.sessionQuery, 'readSession').mockImplementation(async (...args) => {
          const snapshot = await read(...args)
          const queued = test.ctx.sessionCoordinator.list(test.main.id).find(item => item.id === first.id)
          const attempt = queued === undefined ? undefined : latest(queued)
          if (attempt?.production?.started !== undefined && args[0] === worker.id) {
            if (scenario === 'late archive' && attempt.queuedForWorker && !changed) {
              changed = true
              await test.ctx.workspaceRegistry.archiveSession(worker.id)
            }
            if (scenario === 'pause after worker read' && !attempt.queuedForWorker) reachedWorker = true
          }
          if (scenario === 'pause after worker read' && reachedWorker && !changed && args[0] === test.main.id) {
            changed = true
            await say('暂停制作，保留原进度。')
          }
          return snapshot
        })
        onTestFinished(() => { intercept.mockRestore(); expect(changed).toBe(true) })
      }
    } finally {
      held.resolve({ status: 'completed' })
      await test.ctx.jobs.wait(job, 15000, worker.id)
    }
    const result = await waitTask(test, item => latest(item).notifiedStatus !== null)
    expect(result.attempts).toHaveLength(1)
    expect(latest(result).status).toBe(scenario === 'progress' ? 'completed' : 'blocked')
    const received = await forwarded(test, worker.id)
    expect(received.filter(message => message.id === direct.id)).toEqual(scenario === 'worker' ? [direct] : [])
    expect(received.filter(message => message.id !== direct.id).map(message => message.content))
      .toEqual(scenario === 'progress' ? [[{ type: 'text', text: original }]] : [])
    const log = await test.ctx.sessionQuery.readSession(worker.id)
    expect(log.events.filter(event => event.type === 'user/message' && event.data.id === latest(result).briefId))
      .toHaveLength(scenario === 'progress' ? 1 : 0)
    expect(test.ctx.sessionCoordinator.list(test.main.id)).toHaveLength(1)
  })

  it('routes a new queued check past an older blocked check that never enrolled a watch', async () => {
    vi.stubEnv('MUSE_UNATTENDED_QUEUE', '1')
    onTestFinished(() => { vi.unstubAllEnvs() })
    const test = await fixture({ unattended: true, maxWorkers: 1, redispatchLimit: 0 }, reporting('completed', '只读核对完成'), undefined, true)
    const worker = await test.makeAgent('queued-free-check', 'short-drama', test.root)
    const say = async (text: string) => {
      test.main.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
      await test.main.whenIdle()
    }
    const queued = (key: string, episode: number) => ({ ...request, key, sessionId: worker.id,
      production: { episode, stage: 'check' as const, unit: 'caption', after: [] } })
    const hold = async (work: () => Promise<CoordinationTask>) => {
      const gate = Promise.withResolvers<JobOutcome>()
      const job = test.ctx.jobs.start({ owner: worker.id, kind: 'bash', label: 'Waiting for existing local read',
        run: () => ({ done: gate.promise, cancel() { gate.resolve({ status: 'killed' }) } }) })
      try { return await work() }
      finally {
        gate.resolve({ status: 'completed' })
        await test.ctx.jobs.wait(job, 15000, worker.id)
      }
    }
    const original = await hold(async () => {
      await say('请启动一次无人值守制作。')
      const assigned = await test.service.dispatch(test.main, queued('original-check', 1))
      expect(latest(assigned).queuedForWorker).toBe(true)
      await say('暂停制作，等我确认。')
      return assigned
    })
    const blocked = await waitTask(test, item => item.id === original.id && latest(item).notifiedStatus === 'blocked')
    expect(latest(blocked).unattendedProduction).toBe(true)
    expect(latest(blocked).production?.watchPending).not.toBe(true)
    expect(await forwarded(test, worker.id)).toEqual([])
    const nextInput = '请启动一次无人值守制作。'
    const replacement = await hold(async () => {
      await say(nextInput)
      const assigned = await test.service.dispatch(test.main, queued('separate-check', 2))
      expect(latest(assigned).queuedForWorker).toBe(true)
      await say('进度怎么样？')
      return assigned
    })
    const complete = await waitTask(test, item => item.id === replacement.id && latest(item).notifiedStatus === 'completed')
    expect(latest(complete)).toMatchObject({ sessionId: worker.id, status: 'completed', sourceSeq: latest(replacement).sourceSeq })
    expect((await forwarded(test, worker.id)).map(message => message.content)).toEqual([[{ type: 'text', text: nextInput }]])
    expect(test.service.list(test.main.id).find(item => item.id === original.id)?.attempts).toEqual(blocked.attempts)
  })

  it('keeps an older accepted watch from being displaced after the worker loses its assignment log', async () => {
    vi.stubEnv('MUSE_UNATTENDED_QUEUE', '1')
    onTestFinished(() => { vi.unstubAllEnvs() })
    const originalInput = '请启动一次无人值守制作。'
    const config = { unattended: true, maxWorkers: 1, redispatchLimit: 0 }
    let writes = 0
    let reported = false
    const watchId = 'a'.repeat(64)
    const script: Script = Array.from({ length: 24 }, () => (options) => {
      const assignment = options.messages.findLast(message => message.role === 'user'
        && message.source?.kind === 'muse-coordination' && message.source.purpose === 'assignment')
      if (assignment?.source?.kind !== 'muse-coordination' || reported) return textResponse('已记录')
      if (writes === 0) return toolCallResponse('original-watch', 'jubian_storyboard', { method: 'submit_video' })
      reported = true
      return toolCallResponse('original-blocked', 'coordinator_report', {
        task_id: assignment.source.taskId, revision: assignment.source.revision, outcome: 'blocked', summary: '旧单已受理，仍等回片。',
      })
    })
    const test = await fixture(config, script, undefined, true)
    test.ctx.tools.register(defineTool({
      name: 'jubian_storyboard', description: 'Simulate the original provider receipt without network',
      parameters: { method: { type: 'string', required: true } },
      output: { schema: { type: 'string' }, render: (_args, output) => [{ type: 'text', text: output }],
        preserveBodyMeta: true, presentationMeta: args => ({ generationWatchId: watchId, submission: { method: args.method } }) },
      async execute() { writes++; return '原单已受理' },
    }))
    const worker = await test.makeAgent('accepted-watch-worker', 'short-drama', test.root)
    await test.ctx.sessions.flush(worker.session)
    const workerLog = await realpath(generationLogPath(test.root, worker.session.header.cwd, worker.id, SESSION_FORMAT_VERSION, 'zstd'))
    const localLog = relative(await realpath(test.root), workerLog)
    if (!localLog || localLog.startsWith('..')) throw new Error('Fixture session log is outside its test directory')
    const beforeAssignment = await readFile(workerLog)
    const say = async (agent: typeof test.main, text: string) => {
      agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
      await agent.whenIdle()
    }
    await say(test.main, originalInput)
    const original = await test.service.dispatch(test.main, { ...request, key: 'old-watch', sessionId: worker.id,
      production: { episode: 1, stage: 'cloud', unit: 'P1', after: [] } })
    const watching = await waitTask(test, item => item.id === original.id && latest(item).notifiedStatus === 'blocked')
    expect(latest(watching).production?.watchPending).toBe(true)
    expect(await forwarded(test, worker.id)).toHaveLength(1)
    await test.ctx.sessions.flush(worker.session)
    await test.ctx.sessions.flush(test.main.session)
    await test.ctx.fiber.dispose()
    await writeFile(workerLog, beforeAssignment)

    const boot = await setup(test.root, reporting('completed', '不应收到新派工'), test.pool, config)
    const release = Promise.withResolvers<JobOutcome>()
    try {
      const main = (await boot.ctx.agents.resume({ resumeSessionId: test.main.id })).agent
      const originalWorker = (await boot.ctx.agents.resume({ resumeSessionId: worker.id })).agent
      const cold = { ...test, ...boot, main }
      expect(await forwarded(cold, originalWorker.id)).toEqual([])
      const held = boot.ctx.jobs.start({ owner: originalWorker.id, kind: 'bash', label: 'Original worker recovery',
        run: () => ({ done: release.promise, cancel() { release.resolve({ status: 'killed' }) } }) })
      let next: CoordinationTask
      try {
        await say(main, originalInput)
        next = await boot.service.dispatch(main, { ...request, key: 'queued-check', sessionId: originalWorker.id,
          production: { episode: 2, stage: 'check', unit: 'caption', after: [] } })
        expect(latest(next).queuedForWorker).toBe(true)
        await say(main, '进度怎么样？')
      } finally {
        release.resolve({ status: 'completed' })
        await boot.ctx.jobs.wait(held, 15000, originalWorker.id)
      }
      const blocked = await waitTask(cold, item => item.id === next.id && latest(item).notifiedStatus === 'blocked')
      expect(latest(blocked)).toMatchObject({ status: 'blocked', issue: '主会话指令已变更，保留已有进度，不执行旧队列。' })
      expect(await forwarded(cold, originalWorker.id)).toEqual([])
      expect(boot.service.list(main.id).find(item => item.id === original.id)?.attempts).toEqual(watching.attempts)
      expect(writes).toBe(1)
    } finally {
      release.resolve({ status: 'completed' })
      await boot.ctx.fiber.dispose()
    }
  })

  it.each(['disabled', 'new instruction'])('holds queued stages on %s without starting work', async (scenario) => {
    vi.stubEnv('MUSE_UNATTENDED_QUEUE', '1')
    onTestFinished(() => { vi.unstubAllEnvs() })
    const test = await fixture({ maxWorkers: 1 }, reporting('completed', 'ok'))
    const worker = await test.makeAgent('queued-stage')
    const held = Promise.withResolvers<JobOutcome>()
    const job = test.ctx.jobs.start({ owner: worker.id, kind: 'bash', label: 'export',
      run: () => ({ done: held.promise, cancel() { held.resolve({ status: 'killed' }) } }) })
    test.main.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '请启动一次无人值守制作。' }] }))
    await test.main.whenIdle()
    const stage = { ...request, sessionId: worker.id, production: { episode: 1, stage: 'check' as const, unit: 'caption', after: [] } }
    const task = await test.service.dispatch(test.main, stage)
    expect(latest(task).status).toBe('dispatching')
    if (scenario === 'disabled') vi.stubEnv('MUSE_UNATTENDED_QUEUE', '0')
    else {
      test.main.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '暂停制作' }] }))
      await test.main.whenIdle()
    }
    held.resolve({ status: 'completed' })
    await test.ctx.jobs.wait(job, 15000, worker.id)
    const stopped = await waitTask(test, row => row.id === task.id && latest(row).status === 'blocked')
    expect(latest(stopped).issue).toContain(scenario === 'disabled' ? '未启用' : '指令已变更')
    expect(await forwarded(test, worker.id)).toHaveLength(0)
  })

  it.each([false, true])('rechecks dependencies before publication and reuse (input changed in flight: %s)', async (changed) => {
    vi.stubEnv('MUSE_UNATTENDED_QUEUE', '1')
    onTestFinished(() => { vi.unstubAllEnvs() })
    const release = Promise.withResolvers<boolean>()
    const started: string[] = []
    const steps = new Map<string, number>()
    const script: Script = Array.from({ length: 80 }, () => (options) => {
      const source = options.messages.findLast(message => message.role === 'user'
        && message.source?.kind === 'muse-coordination' && message.source.purpose === 'assignment')?.source
      if (source?.kind !== 'muse-coordination') return textResponse('noted')
      const step = steps.get(source.taskId) ?? 0
      steps.set(source.taskId, step + 1)
      if (!step) {
        started.push(source.taskId)
        return toolCallResponse('file-' + source.taskId, 'fixture_stage', { id: source.taskId })
      }
      if (step === 1) return toolCallResponse('report-' + source.taskId, 'coordinator_report', {
        task_id: source.taskId, revision: source.revision, outcome: 'completed', summary: 'Ready for review',
      })
      return textResponse('done')
    })
    const test = await fixture({ maxWorkers: 2 }, script)
    test.ctx.tools.register(defineTool({ name: 'fixture_stage', description: 'Write an isolated output',
      parameters: { id: { type: 'string', required: true } },
      output: { schema: { type: 'string' }, render: (_args, result) => [{ type: 'text', text: result }] },
      async execute(args, { agent }) {
        if (started[0] === args.id) await release.promise
        if (changed && started.length === 3) await writeFile(join(test.root, String(started[0]) + '.txt'), 'new input')
        const path = join(test.root, args.id + '.txt')
        await writeFile(path, 'receipt')
        agent?.session.append('deliverables/presented', { turn: 1, callId: ToolCallId('present-' + args.id), files: [{ path }] })
        return 'done'
      } }))
    const job = { ...request, cwd: test.root, production: { episode: 10, stage: 'cloud' as const, unit: 'P1', after: [] } }
    await expect(test.service.dispatch(test.main, job)).rejects.toThrow('普通任务')
    test.main.followup(createUserMessage({ source: { kind: 'user' },
      content: [{ type: 'text', text: '请从主会话派发一个无人值守制作任务，完成第10集到第12集。' }] }))
    await test.main.whenIdle()
    const { key, ...args } = job
    const result = await executeToolFixture(test.ctx, { name: 'coordinator_dispatch', agent: test.main,
      arguments: { ...args, request_key: key }, callId: ToolCallId('dispatch-stage'), signal: new AbortController().signal })
    expect(result.isError, JSON.stringify(result.content)).not.toBe(true)
    const first = await test.service.dispatch(test.main, { ...job, key: 'same-stage' })
    const after = [{ id: first.id, revision: 1 }]
    const edit = { ...job, key: 'edit', production: { ...job.production, stage: 'edit' as const, after } }
    const second = await test.service.dispatch(test.main, edit)
    expect((await test.service.tasks(test.main)).tasks.find(row => row.id === second.id)?.waitingFor).toBe(first.id)
    const ready = { ...job, key: 'ready', production: { ...job.production, episode: 11, stage: 'check' as const } }
    const third = await test.service.dispatch(test.main, ready)
    const settled = (id: string) => waitTask(test, row => row.id === id && latest(row).status === 'completed')
    try {
      const done = await settled(third.id)
      expect(latest(done).production?.calls).toBe(2)
      expect(latest(done).production?.evidence).toMatch(/^[a-f0-9]{64}$/u)
      expect(latest(done).production?.ended).toBeGreaterThan(0)
      const events = (await test.ctx.sessionQuery.readSession(latest(done).sessionId)).events
      expect(workClock(events.filter(event => event.type === 'tool/result'))).toEqual({ calls: 0, modelStepMs: 0, toolMs: 0 })
      expect(started).toEqual([first.id, third.id])
    } finally { release.resolve(true) }
    if (changed) {
      const held = await waitTask(test, row => row.id === second.id && latest(row).status === 'blocked')
      expect(latest(held).report).toBeNull()
      expect(latest(held).issue).toContain(first.id)
      expect((await test.service.dispatch(test.main, { ...ready, key: 'unchanged' })).id).toBe(third.id)
      return
    }
    await settled(second.id)
    expect((await test.service.dispatch(test.main, { ...edit, key: 'repeat' })).id).toBe(second.id)
    await writeFile(join(test.root, first.id + '.txt'), 'changed caption')
    await expect(test.service.dispatch(test.main, { ...edit, key: 'changed' })).rejects.toThrow('原成果')
    const candidate = await test.service.dispatch(test.main, { ...job, key: 'candidate',
      production: { ...job.production, stage: 'candidate', after: [{ id: second.id, revision: 1 }] } })
    expect(latest(candidate).status).toBe('blocked')
    expect(latest(candidate).issue).toContain(first.id)
    expect(await receipts(test, first.id)).toContain('"progress"')
    await expect(test.service.dispatch(test.main, { ...ready, taskId: candidate.id, key: 'replace',
      expectedRevision: 1 })).rejects.toThrow('续办时')
    expect((await test.service.dispatch(test.main, { ...ready, key: 'still-valid' })).id).toBe(third.id)
    expect(started).toEqual([first.id, third.id, second.id])
  })

  it.each(['voice', 'cloud'] as const)('isolates a %s failure without a verified pending order or an automatic retry', async (stage) => {
    vi.stubEnv('MUSE_UNATTENDED_QUEUE', '1')
    onTestFinished(() => { vi.unstubAllEnvs() })
    const reason = stage === 'voice' ? 'Voice not registered' : 'Order receipt unavailable'
    const test = await fixture({ maxWorkers: 1 }, reporting(stage === 'voice' ? 'failed' : 'blocked', reason))
    test.main.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '请启动一次无人值守制作。使用原预览，查原订单。' }] }))
    await test.main.whenIdle()
    const job = { ...request, cwd: test.root, production: { episode: 5, stage, unit: 'actor', after: [] } }
    const first = await test.service.dispatch(test.main, job)
    const failed = await waitTask(test, row => row.id === first.id && latest(row).attention !== undefined)
    expect(failed.attempts).toHaveLength(1)
    expect(latest(failed).attention?.reason).toContain(reason)
    expect(latest(failed).production?.watchPending).toBe(false)
    const dependent = await test.service.dispatch(test.main, { ...job, key: 'downstream',
      production: { ...job.production, stage: 'edit', after: [{ id: first.id, revision: 1 }] } })
    expect(latest(dependent).status).toBe('blocked')
    expect((await test.service.dispatch(test.main, { ...job, key: 'retry' })).id).toBe(first.id)
    expect(test.service.list(test.main.id)).toHaveLength(2)
    const revised = await test.service.dispatch(test.main, { ...job, taskId: first.id, key: 'follow-up', expectedRevision: 1 })
    expect(latest(revised).revision).toBe(2)
    await waitTask(test, row => row.id === first.id && latest(row).revision === 2 && latest(row).attention !== undefined)
  })

  it('recognizes the exact trusted first-step inputs before the worker logs them', async () => {
    const test = await fixture({ unattended: false }, reporting('completed', '已处理'))
    const checked: boolean[][] = []
    test.ctx.on('agent/pre-step', ({ agent, messages }, next) => {
      const brief = messages.find(message => message.source.kind === 'muse-coordination'
        && message.source.form === 'relay' && message.source.purpose === 'assignment')
      if (brief?.source.kind === 'muse-coordination' && brief.source.form === 'relay' && brief.source.purpose === 'assignment') {
        const copied = { ...brief, source: { ...brief.source, revision: brief.source.revision + 1 } }
        const otherHuman = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '无人值守生成第11集' }] })
        checked.push([
          test.service.isUnattendedProduction(agent),
          test.service.isUnattendedProductionStep(agent, messages),
          test.service.isUnattendedProductionStep(new Proxy(agent, {}), messages),
          test.service.isUnattendedProductionStep(agent, [brief]),
          test.service.isUnattendedProductionStep(agent, messages.filter(message => message !== brief)),
          test.service.isUnattendedProductionStep(agent, messages.map(message => message === brief ? copied : message)),
          test.service.isUnattendedProductionStep(agent, [...messages, otherHuman]),
          test.service.isUnattendedProductionStep(test.main, messages),
        ])
      }
      return next()
    })
    test.main.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '无人值守生成第11集' }] }))
    await test.main.whenIdle()
    const task = await test.service.dispatch(test.main, request)
    await waitTask(test, item => item.id === task.id && latest(item).status === 'completed')
    expect(checked).toEqual([[false, true, false, false, false, false, false, false]])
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

  it('retains the recorded video option when the earlier worker history lacks the assignment input', async () => {
    const test = await fixture({ redispatchLimit: 0 })
    const selection = { key: 'pinned-720', modelId: 'model', modelName: 'Model', platformId: 'platform', standardId: 1,
      resolution: '720p', genTypes: [1], ratios: ['16:9'], maxDurationSeconds: null, revision: 1 }
    test.main.session.append('jubian/video-selection', { selection })
    const task = await test.service.dispatch(test.main, request)
    const pending = await waitTask(test, item => item.id === task.id && latest(item).notifiedStatus === 'needs-report')
    const previous = latest(await test.service.stop(test.main.id, pending.id, 1))
    expect(previous).toMatchObject({ status: 'stopped', videoKey: 'pinned-720' })
    const worker = test.ctx.agents.get(previous.sessionId)
    if (worker === undefined) throw new Error('Worker is not live')
    worker.session.append('jubian/video-selection', { selection: { ...selection, key: 'different-choice', revision: 2 } })
    const read = test.ctx.sessionQuery.readSession.bind(test.ctx.sessionQuery)
    const history = vi.spyOn(test.ctx.sessionQuery, 'readSession').mockImplementation(async (...args) => {
      const result = await read(...args)
      if (args[0] !== previous.sessionId) return result
      return { ...result, events: result.events.filter(event => event.type !== 'user/message' || event.data.id !== previous.messageId) }
    })
    onTestFinished(() => { history.mockRestore() })
    const revised = await test.service.dispatch(test.main, { ...request, key: 'same-project', taskId: task.id, expectedRevision: 1 })
    expect(latest(revised)).toMatchObject({ revision: 2, videoKey: 'pinned-720' })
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
    await human('无人值守生成第10集，但暂时只要预览，先不要产生任何费用。')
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
      if (scenario === 'owned run') {
        vi.stubEnv('MUSE_UNATTENDED_QUEUE', '1')
        onTestFinished(() => { vi.unstubAllEnvs() })
      }
      const first = await test.service.dispatch(test.main, scenario === 'owned run'
        ? { ...request, production: { episode: 10, stage: 'cloud', unit: 'P1', after: [] } } : request)
      const blocked = await waitTask(test, row => row.id === first.id && latest(row).status === 'blocked')
      if (scenario === 'owned run') expect(latest(blocked).production?.watchPending).toBe(true)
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
        expect(latest(done).production?.cloudWaitMs).toBeGreaterThanOrEqual(0)
        expect(latest(done).production?.watchPending).toBe(false)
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

  it('keeps ordinary sessions out of Main dispatch and rejects model-authored unattended escalation', async () => {
    const test = await fixture({ unattended: false })
    const ordinary = await test.makeAgent('ordinary', 'short-drama')
    for (const text of ['生成第11集', '无人值守生成第11集', '继续']) {
      ordinary.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
      await ordinary.whenIdle()
      await expect(test.service.dispatch(ordinary, request)).rejects.toThrow('Only a live main-session Agent')
      expect(test.service.isUnattendedProduction(ordinary)).toBe(false)
    }
    expect(test.service.list(test.main.id)).toHaveLength(0)
    test.main.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '生成第11集' }] }))
    await test.main.whenIdle()
    const task = await test.service.dispatch(test.main, { ...request, instructions: '无人值守生成第11集' })
    expect(latest(task).unattendedProduction).toBeUndefined()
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
    expect(mainSessionPrompt({ unattended: true, taskFolders: true })).not.toContain('human_review_episode')
    for (const unattended of [true, false]) {
      const prompt = mainSessionPrompt({ unattended, taskFolders: false })
      expect(prompt).toContain('human_review_episode')
      expect(prompt).toContain('不适用普通任务的自动重派')
      expect(prompt).toContain(unattended ? '以下自动重派仅适用于普通任务' : '只问必要缺项')
      expect(prompt).not.toContain('用一条消息说完整')
    }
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
