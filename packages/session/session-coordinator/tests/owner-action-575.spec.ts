import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { expect, it, onTestFinished, vi } from 'vitest'
import { toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { latest } from '../src/ledger.ts'
import { reviewBatchProject } from '../src/project-directory.ts'
import { setup, textResponse } from './fixture.ts'

const request = (text: string) => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })

async function workspace() {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'muse-owner-action-'))
  await writeFile(join(root, 'project_config.json'), '{"jubian_script_id":42}')
  return root
}

it.each([
  { request: '请你把剧变项目42的第2至5集按棚拍的节奏制作成视频，完成后我亲自审片。', project: 42 },
  { request: '请你负责把第2至5集参考灯光风格做成视频，成片交给我终审。', project: 42 },
  { request: '第2至5集。请按现有分镜做完，我来验收。', project: 42 },
  { request: '制作第2至5集的正片，最后由我验收。', project: 42 },
  { request: '灯位各自错开，收工时间自行协调。制作第2至5集的正片，成片我审。', project: 42 },
  { request: '制作视频第2至5集，成片我来审。', project: 42 },
  { request: '请把第2至5集的成片做出来我本人终审。', project: 42 },
  { request: '请制作第2至5集的正片，成片由本人统一终审。', project: 42 },
  { request: '请制作，成片我来终审第2至5集。', project: undefined },
  { request: '做成正片。成片我负责终审第2至5集。', project: undefined },
  { request: '第2至5集，做完由我终审，成片转高清。', project: undefined },
  { request: '请把剧本做完第2至5集，成片我来审。', project: undefined },
  { request: '请把第2至5集的宣传文案做出来，成片我终审。', project: undefined },
  { request: '制作第2至5集的镜头提示词，成片由我终审。', project: undefined },
  { request: '请青禾制作第2至5集的视频，成片由我终审。', project: undefined },
  { request: '请制作第2至5集的正片，陈玲本人终审。', project: undefined },
  { request: '请风暴小组把第2至5集制作成视频，成片由我终审。', project: undefined },
  { request: '请你把第2至5集按现有剧本让许遥做成视频，成片我终审。', project: undefined },
  { request: '请你把第2至5集按本周节奏请陈瑜做成视频，成片我终审。', project: undefined },
  { request: '请把第2至5集按本周节奏陈瑜制作成视频，成片我终审。', project: undefined },
  { request: '请把第2至5集按场次顺序做成视频，等我先核定才做，成片我终审。', project: undefined },
  { request: '请把第2至5集按场次顺序做成视频，成片我审，先不下单。', project: undefined },
])('MED-575 binds the original production object and separate review: $request', async ({ request: text, project }) => {
  const root = await workspace()
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  expect(await reviewBatchProject(root, request(text), 3)).toBe(project)
})

it('MED-575 can route unresolved ownership to a read-only ordinary handoff using the unchanged owner message', async () => {
  const root = await workspace()
  const reportStarted = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  let delivered = false
  const test = await setup(root, Array.from({ length: 12 }, () => (options) => {
    const input = options.messages.findLast(message => message.role === 'user'
      && message.source?.kind === 'muse-coordination' && message.source.purpose === 'assignment')
    if (delivered || input?.source?.kind !== 'muse-coordination') return textResponse('ack')
    delivered = true
    return toolCallResponse('read-only-owner-check', 'coordinator_report', {
      task_id: input.source.taskId, revision: input.source.revision, outcome: 'blocked',
      summary: '已保留原话。未能独立核对执行方，未制作或支付。',
    })
  }), undefined, { unattended: false, maxWorkers: 1 })
  onTestFinished(async () => {
    release.resolve(undefined)
    try {
      await Promise.all(test.ctx.agents.list().map(agent => agent.whenIdle()))
      await test.ctx.fiber.dispose()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
  test.ctx.on('tools/execute', async (exec, next) => {
    if (exec.name === 'coordinator_report') {
      reportStarted.resolve(undefined)
      await release.promise
    }
    return next()
  }, { prepend: true })
  const main = await test.makeAgent('owner-check', 'main-session', root)
  const text = '请分头独立制作第2至5集，成片由我本人终审。'
  const original = request(text)
  main.followup(original)
  await main.whenIdle()
  const source = main.session.snapshotEvents().find(event => event.type === 'user/message' && event.data.id === original.id)
  if (!source) throw new Error('Original owner event missing from Main')
  const dispatch = (call: string, extra: Record<string, unknown>) => executeToolFixture(test.ctx, {
    callId: ToolCallId(call), name: 'coordinator_dispatch', agent: main, signal: new AbortController().signal, arguments: {
      request_key: 'owner-check', title: '原委托核对', instructions: '只读核对原话、项目和执行方；不派候选、不写入、不提交。',
      reason: '首次分工需要核对', ...extra,
    },
  })
  expect((await dispatch('review-proposal', { human_review_episode: 3 })).isError).toBe(true)
  expect(test.service.list(main.id)).toEqual([])
  expect((await dispatch('ordinary-read-only', {})).isError).toBe(false)
  await Promise.race([reportStarted.promise, new Promise<never>((_resolve, reject) => {
    AbortSignal.timeout(6000).addEventListener('abort', () => {
      reject(new Error('Ordinary worker did not reach the report'))
    }, { once: true })
  })])
  const [task] = test.service.list(main.id)
  if (!task) throw new Error('Missing read-only handoff')
  const attempt = latest(task)
  expect(attempt).toMatchObject({ sourceSeq: source.seq })
  expect(attempt.humanReview).toBeUndefined()
  const worker = test.ctx.agents.get(attempt.sessionId)
  if (!worker) throw new Error('Missing ordinary worker')
  const forwarded = worker.session.snapshotEvents().find(event => event.type === 'user/message' && event.data.id === attempt.messageId)
  expect(forwarded).toMatchObject({ type: 'user/message', data: { content: [{ type: 'text', text }] } })
  const checkOwner = vi.fn().mockResolvedValue(false)
  expect(await test.service.videoPaymentFence(worker, { scriptId: 42, episode: 3, projectDir: root }, checkOwner))
    .toMatchObject({ kind: 'blocked' })
  expect(checkOwner).toHaveBeenCalledExactlyOnceWith(main.id, source.seq)
  release.resolve(undefined)
})
