import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ToolCallId, createUserMessage } from '@deepseek-ai/dsh-llm'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { expect, it, onTestFinished, vi } from 'vitest'
import { toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import Coordinator from '../src/index.ts'
import { latest } from '../src/ledger.ts'
import * as projects from '../src/project-directory.ts'
import { setup, textResponse } from './fixture.ts'

const ownerRequest = (text: string) => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })
const review = '，成片由我本人终审。'
const ordinary = '请把第1到6集都做好，成片我自己看。'
const inquiry = '不打断，问一下现在做到哪一集了？'

async function queueHost() {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'muse-queue-arrangement-'))
  const release = Promise.withResolvers<undefined>()
  const firstReport = Promise.withResolvers<undefined>()
  const cleanup: { dispose?: () => Promise<void> } = {}
  onTestFinished(async () => {
    release.resolve(undefined)
    try { await cleanup.dispose?.() } finally { await rm(root, { recursive: true, force: true }) }
  })
  await writeFile(join(root, 'project_config.json'), '{"jubian_script_id":42}')
  const delivered = new Set<string>()
  const assignmentSequence: string[] = []
  const test = await setup(root, Array.from({ length: 48 }, () => (options) => {
    const input = options.messages.findLast(message => message.role === 'user'
      && message.source?.kind === 'muse-coordination' && message.source.purpose === 'assignment')
    if (input?.source?.kind !== 'muse-coordination') return textResponse('ack')
    const key = `${input.source.taskId}:${input.source.revision}`
    if (delivered.has(key)) return textResponse('ack')
    delivered.add(key)
    assignmentSequence.push(key)
    return toolCallResponse(`report-${key}`, 'coordinator_report', {
      task_id: input.source.taskId, revision: input.source.revision, outcome: 'completed', summary: '隔离候选测试',
      candidate_video: 'candidate.mp4', candidate_draft: 'draft_content.json',
    })
  }), undefined, { unattended: false, maxWorkers: 1 })
  cleanup.dispose = async () => {
    await Promise.all(test.ctx.agents.list().map(agent => agent.whenIdle()))
    await test.ctx.fiber.dispose()
  }
  test.ctx.on('tools/execute', async (exec, next) => {
    if (exec.name === 'coordinator_report') {
      firstReport.resolve(undefined)
      await release.promise
    }
    return next()
  }, { prepend: true })
  test.ctx.on('deliverables/verify-human-candidate', async (_entry, cwd, project): Promise<true> => {
    expect(cwd).toBe(root)
    expect(project).toBe(42)
    return true
  })
  expect(process.env.MUSE_UNATTENDED_QUEUE).toBeUndefined()
  const main = await test.makeAgent('arrangement-main', 'main-session', root)
  let calls = 0
  const dispatch = (episode: number, key = `episode-${episode}`) => executeToolFixture(test.ctx, {
    callId: ToolCallId(`arrangement-${++calls}`), name: 'coordinator_dispatch', agent: main, signal: new AbortController().signal,
    arguments: {
      request_key: key, title: `第${episode}集`, instructions: '由本会话按本人终审安排制作',
      reason: '原项目逐集派发', human_review_episode: episode,
    },
  })
  const say = async (text: string) => {
    const original = ownerRequest(text)
    main.followup(original)
    await main.whenIdle()
    const event = main.session.snapshotEvents().find(item => item.type === 'user/message' && item.data.id === original.id)
    if (!event || event.type !== 'user/message') throw new Error('Original human event missing')
    return event
  }
  const list = () => test.ctx.sessionCoordinator.list(main.id)
  const episodeTask = (episode: number) => {
    const task = list().find(item => latest(item).humanReview?.episode === episode)
    if (!task) throw new Error(`Missing task for episode ${episode}`)
    return task
  }
  const wait = async (lastStatus: 'completed' | 'blocked' = 'completed', lastEpisode = 2) => {
    const abort = new AbortController()
    try {
      for await (const tasks of test.ctx.sessionCoordinator.watch(main.id, AbortSignal.any([abort.signal, AbortSignal.timeout(10000)]))) {
        if (tasks.length === lastEpisode && tasks.every(item => latest(item).notifiedStatus !== null)
          && tasks.some(item => latest(item).humanReview?.episode === lastEpisode && latest(item).notifiedStatus === lastStatus)) return
      }
      throw new Error('Candidate reports must reach Main')
    } finally { abort.abort() }
  }
  return { root, test, main, say, dispatch, list, episodeTask, wait, release, firstReport, assignmentSequence }
}

it.each([
  ordinary,
  '工位之间错峰衔接。第1到6集：按现有剧本做完，成片由我本人终审。',
  '手脚利落些，按现有剧本把第1到6集做成视频，做完我审。其他先继续，完成都转高清。',
])('admits the original batch once and reuses it at the actual dispatcher and worker: %s', async (text) => {
  const admission = vi.spyOn(projects, 'establishReviewBatch')
  onTestFinished(() => { admission.mockRestore() })
  const host = await queueHost()
  const origin = await host.say(text)
  const firstResult = await host.dispatch(1)
  expect(firstResult.isError, JSON.stringify(firstResult.content)).toBe(false)
  await host.firstReport.promise
  const first = host.episodeTask(1)
  const basis = { sourceId: origin.data.id, projectDir: host.root, firstEpisode: 1, lastEpisode: 6 }
  expect(latest(first)).toMatchObject({ sourceSeq: origin.seq, reviewBasis: basis, humanReview: { project: 42, episode: 1 } })
  await host.say(inquiry)
  expect((await host.dispatch(7)).isError).toBe(true)
  expect((await host.dispatch(2)).isError).toBe(false)
  const second = host.episodeTask(2)
  expect(latest(second)).toMatchObject({ status: 'dispatching', sourceSeq: origin.seq,
    reviewBasis: basis, humanReview: { project: 42, episode: 2 } })
  expect((await host.dispatch(2)).isError).toBe(false)
  expect(host.episodeTask(2).id).toBe(second.id)
  host.release.resolve(undefined)
  await host.wait()
  expect(host.assignmentSequence).toEqual([first, second].map(task => task.id + ':1'))
  expect(admission).toHaveBeenCalledTimes(1)
  expect(host.list()).toHaveLength(2)
})

it('restores the admitted source and scope from the ledger on a coordinator reload', async () => {
  const admission = vi.spyOn(projects, 'establishReviewBatch')
  onTestFinished(() => { admission.mockRestore() })
  const host = await queueHost()
  const origin = await host.say(ordinary)
  expect((await host.dispatch(1)).isError).toBe(false)
  host.release.resolve(undefined)
  await host.wait('completed', 1)
  const first = host.episodeTask(1)
  await host.test.fiber.dispose()
  await host.test.ctx.plugin(Coordinator, { unattended: false, maxWorkers: 1 })
  const basis = { sourceId: origin.data.id, projectDir: host.root, firstEpisode: 1, lastEpisode: 6 }
  expect(latest(host.episodeTask(1))).toMatchObject({ sourceSeq: origin.seq, reviewBasis: basis })
  expect((await host.dispatch(1)).isError).toBe(false)
  expect(host.episodeTask(1).id).toBe(first.id)
  expect((await host.dispatch(2)).isError).toBe(false)
  await host.wait()
  const next = host.episodeTask(2)
  expect(latest(next)).toMatchObject({ sourceSeq: origin.seq, reviewBasis: basis })
  expect(host.assignmentSequence).toEqual([first, next].map(task => task.id + ':1'))
  expect(admission).toHaveBeenCalledTimes(1)
})

it.each(['pause', 'project', 'directory'] as const)('holds pending original work after %s and a later progress question', async (change) => {
  const host = await queueHost()
  await host.say(ordinary)
  expect((await host.dispatch(1)).isError).toBe(false)
  await host.firstReport.promise
  expect((await host.dispatch(2)).isError).toBe(false)
  const parked = host.episodeTask(2)
  if (change === 'pause') await host.say('暂停制作，等我看过再说。')
  else if (change === 'project') await writeFile(join(host.root, 'project_config.json'), '{"jubian_script_id":43}')
  else host.main.session.append('working-directory/change', { cwd: join(host.root, 'different') })
  await host.say(inquiry)
  expect((await host.dispatch(3)).isError).toBe(true)
  host.release.resolve(undefined)
  await host.wait('blocked')
  expect(latest(host.episodeTask(2))).toMatchObject({ status: 'blocked', report: null })
  expect(host.test.ctx.agents.get(latest(parked).sessionId)).toBeUndefined()
  expect(host.assignmentSequence).toEqual([host.episodeTask(1).id + ':1'])
  expect((await host.dispatch(2)).isError).toBe(false)
  expect(host.episodeTask(2).id).toBe(parked.id)
  expect(host.list()).toHaveLength(2)
})

it('rechecks the owner when a pause arrives after the queued worker is opened', async () => {
  const host = await queueHost()
  await host.say(ordinary)
  expect((await host.dispatch(1)).isError).toBe(false)
  await host.firstReport.promise
  expect((await host.dispatch(2)).isError).toBe(false)
  const parked = host.episodeTask(2)
  const service = host.test.ctx.sessionQuery
  const read = service.readSession.bind(service)
  let interrupted = false
  const observed = vi.spyOn(service, 'readSession').mockImplementation(async (session) => {
    if (session === latest(parked).sessionId && !interrupted) {
      interrupted = true
      await host.say('先暂停制作，等我看完再说。')
    }
    return read(session)
  })
  onTestFinished(() => { observed.mockRestore() })
  host.release.resolve(undefined)
  await host.wait('blocked')
  expect(interrupted).toBe(true)
  expect(latest(host.episodeTask(2)).status).toBe('blocked')
  expect(host.assignmentSequence).toEqual([host.episodeTask(1).id + ':1'])
  const worker = host.test.ctx.agents.get(latest(parked).sessionId)
  expect(worker?.session.snapshotEvents().filter(event => event.type === 'user/message' && event.data.id === latest(parked).messageId))
    .toEqual([])
})

it('keeps illustrative, third-party or conditional requests from creating a review basis', async () => {
  const host = await queueHost()
  const requests = [
    '请制作第1到6集，成片由我本人终审，前一句只是示例。',
    '请王先生制作第1到6集' + review,
    '请连续筹划制作第1到6集' + review,
    '请制作第1到6集，先给我看样片再继续' + review,
    '请制作第1到6集，先审完再做' + review,
    '请制作第1到6集，先询价' + review,
    '请制作第1到6集，第2集除外' + review,
    '剧变项目43，请制作第1到6集' + review,
  ]
  for (const [position, text] of requests.entries()) {
    await host.say(text)
    expect((await host.dispatch(1, 'blocked-' + String(position))).isError, text).toBe(true)
    expect(host.list()).toEqual([])
  }
  expect(host.assignmentSequence).toEqual([])
})
