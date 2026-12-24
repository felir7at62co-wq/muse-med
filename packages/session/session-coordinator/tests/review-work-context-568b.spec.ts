import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ToolCallId, createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-schedule'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { expect, it, onTestFinished } from 'vitest'
import { latest } from '../src/ledger.ts'
import { reviewBatchProject, shortDramaProjectDirectory } from '../src/project-directory.ts'
import { setup, textResponse } from './fixture.ts'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'review-context-peer': { kind: 'user'; principal: { kind: 'review-fixture-peer' } }
  }
}

async function reviewHost() {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'muse-review-context-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  await writeFile(join(root, 'project_config.json'), '{"jubian_script_id":42}')
  const fixture = await setup(root, Array.from({ length: 30 }, () => textResponse('ack')), undefined, { unattended: false })
  onTestFinished(async () => {
    await Promise.all(fixture.ctx.agents.list().map(agent => agent.whenIdle()))
    await fixture.ctx.fiber.dispose()
  })
  const main = await fixture.makeAgent('context-main', 'main-session', root)
  let calls = 0
  const dispatch = async (text: string, source: UserMessage['source'] = { kind: 'user' }) => {
    const input = createUserMessage({ source, content: [{ type: 'text', text }] })
    main.followup(input)
    await main.whenIdle()
    const result = await executeToolFixture(fixture.ctx, {
      name: 'coordinator_dispatch', agent: main, signal: new AbortController().signal,
      callId: ToolCallId('review-context-' + String(++calls)),
      arguments: { request_key: 'review-' + String(calls), title: '第1集',
        instructions: '制作视频，成片由本人终审', reason: '按项目逐集排队', human_review_episode: 1 },
    })
    return { input, result }
  }
  return { root, dispatch, tasks: () => fixture.service.list(main.id) }
}

it.each([
  '请制作第1到6集，沿用示例的镜头风格，成片由我本人终审。',
  '请参考该示例的画面风格把第1到6集做成视频，成片由我本人终审。',
  '请把第1到6集的视频做出来。我引用了构图参考，做完我审。',
  '请制作第1到6集的成片并且按节奏留足转场时间，做完我审。',
  '现场工位各自错峰。请制作第1到6集的视频，成片由我本人终审，成片用作示例。',
  '请先写分镜清单，然后制作第1到6集的视频，成片由我本人终审。',
])('routes a production request containing references or separate working context: %s', async (text) => {
  const host = await reviewHost()
  const { input, result } = await host.dispatch(text)
  expect(result.isError, JSON.stringify(result.content)).toBe(false)
  const [task] = host.tasks()
  if (!task) throw new Error('Missing admitted review task')
  expect(latest(task)).toMatchObject({
    humanReview: { project: 42, episode: 1 }, reviewBasis: { sourceId: input.id, firstEpisode: 1, lastEpisode: 6 },
  })
  expect(host.tasks()).toHaveLength(1)
})

it('keeps quotation, third-party, preparatory action and control clauses out of the review queue', async () => {
  const host = await reviewHost()
  const cases = [
    '请制作第1到6集，成片由我本人终审，前一句只是示例。',
    '请制作第1到6集的视频，成片由我本人终审，以上仅用于示例。',
    '请制作第1到6集的视频，成片由我本人终审，本条委托只是示例供参考。',
    '请制作第1到6集的视频然后前一句只是示例，成片由我本人终审。',
    '我只是转述别处的提议。请制作第1到6集，成片由我本人终审。',
    '引用：请制作第1到6集，成片由我本人终审。',
    '请制作第1到6集的视频，成片由我本人终审，由项目顾问制作。',
    '请王先生制作第1到6集，成片由我本人终审。',
    '请数码小组妥善制作第1到6集，成片由我本人终审。',
    '请仅制定制作计划，制作第1到6集的视频，成片由我本人终审。',
    '请制作第1到6集的视频并且只写提示词，成片由我本人终审。',
    '请参考示例制作第1到6集的风格提示词，成片由我本人终审。',
    '请先审定再制作第1到6集，成片由我本人终审。',
    '请制作第1到6集的视频，等我确认，成片由我本人终审。',
    '请制作第1到6集的视频，先询价，成片由我本人终审。',
    '请制作第1到6集，先暂停，成片由我本人终审。',
    '请制作第1到6集，第2集除外，成片由我本人终审。',
    '把第1到6集制作成视频，成片由我本人终审，改到项目43。',
    '请分开列第1到6集的制作方案，成片由我本人终审。',
  ]
  for (const text of cases) {
    expect((await host.dispatch(text)).result.isError, text).toBe(true)
    expect(host.tasks()).toEqual([])
  }
})

it.each([
  { kind: 'schedule' },
  { kind: 'user', principal: { kind: 'review-fixture-peer' } },
] as const)('never treats a non-owner message as a verified initial review instruction: %j', async (source) => {
  const host = await reviewHost()
  const { input, result } = await host.dispatch('请制作第1到6集的视频，成片由我本人终审。', source)
  expect(result.isError).toBe(true)
  expect(host.tasks()).toEqual([])
  expect(await reviewBatchProject(host.root, input, 1)).toBeUndefined()
})

it('keeps explicit project identity ahead of a previous folder and refuses an ambiguous first project', async () => {
  const host = await reviewHost()
  const work = join(host.root, 'unbound')
  const folder = join(work, 'short-drama', 'right-project')
  const other = join(work, 'short-drama', 'other-project')
  for (const [directory, id] of [[folder, 51], [other, 52]] as const) {
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, 'project_config.json'), JSON.stringify({ jubian_script_id: id }))
  }
  const explicit = createUserMessage({
    source: { kind: 'user' }, content: [{ type: 'text', text: '制作剧变项目51的第1到6集，成片由我终审。' }],
  })
  expect(await shortDramaProjectDirectory(work, explicit, host.root)).toBe(folder)
  const unnamed = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '制作第1到6集，成片由我终审。' }] })
  await expect(shortDramaProjectDirectory(work, unnamed)).rejects.toThrow('请确认一个现有短剧项目')
})
