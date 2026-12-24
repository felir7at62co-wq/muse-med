import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createUserMessage, type StreamChunk } from '@deepseek-ai/dsh-llm'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import { expect, it, onTestFinished, vi } from 'vitest'
import { z } from 'zod'
import { maxTokensResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { latest } from '../src/ledger.ts'
import { attachReviewDispatch, checkWorkArrangement, readReviewDispatch } from '../src/review-owner.ts'
import type { CoordinationTaskId } from '../src/types.ts'
import { setup, textResponse } from './fixture.ts'

const review = '，成片由我本人终审。'
const exactRequests = [
  '请连续独立制作第1到6集' + review,
  '请分头逐集制作第1到6集' + review,
  '请分头独立制作第1到6集' + review,
  '请分头逐集制作第1到6集，按现有剧本，做完我审，其他先继续，完成都转高清。',
  '请交错衔接腾挪工位制作第1到6集' + review,
  '请把第1到6集分头逐集做成视频' + review,
  '请逐集并行独立制作第1到6集' + review,
  '请独立分头分头逐集制作第1到6集' + review,
  '请分头独立制作第1到6集，场记用甲一留存后成片由我本人终审。',
]
const evidence = z.strictObject({ kind: z.literal('ambiguous'), action: z.string(), range: z.string(), review: z.string(), prefix: z.string() })
type Reply = 'arrangement' | 'other-maker' | 'different-action' | 'different-review' | 'incomplete-prefix' | 'only-boolean'
  | 'cutoff' | 'no-finish' | 'pause' | 'timeout-once' | 'cutoff-once' | 'selection-changed' | 'project-changed' | 'parallel'
  | 'invalid-json' | 'extra-chunk' | 'tool-block' | 'tool-and-text' | 'wrong-directory'

function dispatchChunks(call: number, episode: number, cwd?: string): StreamChunk[] {
  return toolCallResponse('dispatch-model-' + String(call), 'coordinator_dispatch', {
    request_key: 'original-request-' + String(call), title: '第' + String(episode) + '集',
    instructions: '按原项目制作视频，完成由本人终审', reason: '按集安排工位', human_review_episode: episode,
    ...cwd === undefined ? {} : { cwd },
  })
}

async function scenario(text: string, reply: Reply = 'arrangement') {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'muse-owner-meaning-'))
  const gate = Promise.withResolvers<undefined>()
  const reporting = Promise.withResolvers<undefined>()
  const cleanup: { dispose?: () => Promise<void> } = {}
  onTestFinished(async () => {
    gate.resolve(undefined)
    try { await cleanup.dispose?.() } finally { await rm(root, { recursive: true, force: true }) }
  })
  await writeFile(join(root, 'project_config.json'), '{"jubian_script_id":42}')
  const otherDirectory = join(root, 'different-project')
  if (reply === 'wrong-directory') {
    await mkdir(otherDirectory)
    await writeFile(join(otherDirectory, 'project_config.json'), '{"jubian_script_id":42}')
  }
  const notices = new Set<string>()
  const delivered: string[] = []
  const owner = (message: string) => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: message }] })
  const input = owner(text)
  let toolIndex = 0, auxiliary = 0
  const retry = reply === 'cutoff' || reply === 'no-finish' || reply === 'timeout-once' || reply === 'cutoff-once' || reply === 'selection-changed'
  const episodes = retry ? [1, 1, 2] : [1, 2]
  let unlockedWhileChecking = false
  const main: { agent?: Agent } = {}
  const fixture = await setup(root, Array.from({ length: 55 }, () => (options) => {
    if (options.purpose === 'muse-review-owner') {
      auxiliary++
      expect(options.tools ?? []).toEqual([])
      expect(options.messages).toHaveLength(1)
      expect(options.sessionId).toBe(main.agent?.id)
      expect(options.maxTokens).toBe(384)
      const block = options.messages[0]?.content[0]
      if (block?.type !== 'text') throw new Error('Missing owner evidence input')
      const proof = evidence.parse(JSON.parse(block.text))
      const sourceText = text.normalize('NFKC').replace(/[^\S\n]+/gu, '')
      for (const excerpt of [proof.action, proof.range, proof.review, proof.prefix]) expect(sourceText).toContain(excerpt)
      expect(block.text).not.toContain('场记用甲一')
      if (reply === 'other-maker') {
        expect(proof.prefix).toBe('青禾')
        return textResponse('{"evidence":null}')
      }
      if (reply === 'pause') main.agent?.followup(owner('暂停制作，先等我看。'))
      if (reply === 'project-changed') writeFileSync(join(root, 'project_config.json'), '{"jubian_script_id":43}')
      if (reply === 'selection-changed' && auxiliary === 1) main.agent?.model.select({ provider: 'mock', model: 'changed-mock' })
      if (reply === 'only-boolean') return textResponse('{"evidence":true}')
      if (reply === 'invalid-json') return textResponse('wrong JSON')
      if (reply === 'tool-block') return [...dispatchChunks(9, 9).filter(chunk => chunk.type !== 'finish'), { type: 'finish', reason: { kind: 'stop' } }]
      const response = JSON.stringify({ evidence: {
        action: reply === 'different-action' ? '制作第1到7集' : proof.action,
        range: proof.range,
        review: reply === 'different-review' ? '让同事先审' : proof.review,
        parts: [{ text: reply === 'incomplete-prefix' ? proof.prefix.slice(1) : proof.prefix, role: 'timing' }],
      } })
      if (reply === 'no-finish') return textResponse(response).filter(chunk => chunk.type !== 'finish')
      if (reply === 'extra-chunk') return [...textResponse(response), { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } }]
      if (reply === 'tool-and-text') {
        const tool = dispatchChunks(9, 9).filter(chunk => 'index' in chunk)
        const final = textResponse(response).map(chunk => 'index' in chunk ? { ...chunk, index: 1 } : chunk)
        return [...tool, ...final]
      }
      return reply === 'cutoff' || reply === 'cutoff-once' && auxiliary === 1 ? maxTokensResponse(response) : textResponse(response)
    }
    const assignment = options.messages.findLast(message => 'source' in message
      && message.source?.kind === 'muse-coordination' && message.source.purpose === 'assignment')
    if (assignment && 'source' in assignment && assignment.source?.kind === 'muse-coordination') {
      const key = assignment.source.taskId + ':' + String(assignment.source.revision)
      if (notices.has(key)) return textResponse('ack')
      notices.add(key)
      delivered.push(key)
      const blocked = delivered.length === 1
      return toolCallResponse('report-' + key, 'coordinator_report', {
        task_id: assignment.source.taskId, revision: assignment.source.revision, outcome: blocked ? 'blocked' : 'completed',
        summary: blocked ? '缺合成素材' : '已准备合成候选',
        ...blocked ? {} : { candidate_video: 'candidate.mp4', candidate_draft: 'draft.json' },
      })
    }
    const episode = episodes[toolIndex]
    if (options.sessionId !== main.agent?.id || episode === undefined) return textResponse('ack')
    if (reply === 'parallel' && toolIndex === 0) {
      toolIndex = 2
      const first = dispatchChunks(1, 1).filter(chunk => chunk.type !== 'usage' && chunk.type !== 'finish')
      const next = dispatchChunks(2, 2).map(chunk => 'index' in chunk ? { ...chunk, index: 1 } : chunk)
      return [...first, ...next]
    }
    toolIndex++
    return dispatchChunks(toolIndex, episode, reply === 'wrong-directory' ? otherDirectory : undefined)
  }), undefined, { unattended: false, maxWorkers: 1 })
  cleanup.dispose = async () => {
    await Promise.all(fixture.ctx.agents.list().map(agent => agent.whenIdle()))
    await fixture.ctx.fiber.dispose()
  }
  fixture.ctx.on('tools/execute', async (exec, next) => {
    if (reply === 'parallel' && exec.agent && (exec.name === 'coordinator_dispatch' || exec.name === 'coordinator_report')) {
      const request = { key: 'fixture', title: '校验派工元数据', instructions: '校验', reason: '合成' }
      const before = JSON.stringify(request)
      expect(attachReviewDispatch(request, exec)).toBe(request)
      expect(JSON.stringify(request)).toBe(before)
      if (exec.name === 'coordinator_dispatch') {
        expect(readReviewDispatch(request, exec.agent)?.rootCallId).toBe(exec.rootCallId)
      } else {
        expect(readReviewDispatch(request, exec.agent)).toBeUndefined()
      }
    }
    if (exec.name === 'coordinator_report') {
      reporting.resolve(undefined)
      await gate.promise
    }
    return next()
  }, { prepend: true })
  fixture.ctx.on('deliverables/verify-human-candidate', async (): Promise<true> => true)
  if (reply === 'timeout-once') {
    const wait = Promise.withResolvers<undefined>()
    const originalTimeout = AbortSignal.timeout.bind(AbortSignal)
    const clock = vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => originalTimeout(ms === 12000 ? 25 : ms))
    const stream = fixture.adapter.stream.bind(fixture.adapter)
    const provider = vi.spyOn(fixture.adapter, 'stream').mockImplementation(async function* (options) {
      if (options.purpose === 'muse-review-owner' && auxiliary === 0) {
        auxiliary++
        const agent = main.agent
        if (!agent) throw new Error('Missing Main during timeout probe')
        await expect(fixture.service.stop(agent.id, brandString<CoordinationTaskId>('nonexistent'), 1)).rejects.toThrow('does not belong')
        unlockedWhileChecking = options.signal?.aborted === false
        await wait.promise
        yield* textResponse('{"evidence":null}')
      } else yield* stream(options)
    })
    onTestFinished(() => {
      wait.resolve(undefined)
      provider.mockRestore()
      clock.mockRestore()
    })
  }
  const agent = await fixture.makeAgent('meaning-main', 'main-session', root)
  main.agent = agent
  agent.followup(input)
  await agent.whenIdle()
  const tasks = () => fixture.service.list(agent.id)
  const wait = async () => {
    const abort = new AbortController()
    try {
      for await (const rows of fixture.service.watch(agent.id, AbortSignal.any([abort.signal, AbortSignal.timeout(10000)]))) {
        if (rows.length === 2 && rows.every(row => latest(row).notifiedStatus !== null)) return
      }
      throw new Error('Missing two worker notices')
    } finally { abort.abort() }
  }
  return { agent, tasks, fixture, root, gate, delivered, wait, input, reporting,
    queried: () => auxiliary, unlockedWhileChecking: () => unlockedWhileChecking }
}

it.each(exactRequests)('routes the unchanged owner request through a real Main tool turn and frees the blocked slot: %s', async (text) => {
  const host = await scenario(text)
  const original = host.agent.session.snapshotEvents().find(event => event.type === 'user/message' && event.data.id === host.input.id)
  expect(original).toBeDefined()
  expect(host.tasks()).toHaveLength(2)
  expect(host.queried()).toBe(1)
  const rows = host.tasks().toSorted((left, right) => (latest(left).humanReview?.episode ?? 0) - (latest(right).humanReview?.episode ?? 0))
  const [first, next] = rows
  if (!first || !next) throw new Error('Missing assigned episodes')
  for (const [index, row] of rows.entries()) {
    expect(latest(row)).toMatchObject({ sourceSeq: original?.seq,
      humanReview: { project: 42, episode: index + 1 }, reviewBasis: { sourceId: host.input.id, firstEpisode: 1, lastEpisode: 6 } })
  }
  expect(latest(next).status).toBe('dispatching')
  await host.reporting.promise
  const worker = host.fixture.ctx.agents.get(latest(first).sessionId)
  if (!worker) throw new Error('First worker is unavailable')
  await expect(host.fixture.service.videoPaymentFence(worker, { scriptId: 42, episode: 1, projectDir: host.root },
    async () => false)).resolves.toMatchObject({ kind: 'blocked' })
  host.gate.resolve(undefined)
  await host.wait()
  expect(host.delivered).toEqual([first.id + ':1', next.id + ':1'])
  expect(host.tasks().map(task => latest(task).status).sort()).toEqual(['blocked', 'completed'])
  expect(host.queried()).toBe(1)
})

it.each([
  '请王先生制作第1到6集' + review,
  '请数码小组妥善制作第1到6集' + review,
  '请分头逐集筹划制作第1到6集' + review,
  '请分头制作第1到6集的提示词' + review,
  '请分头制作第1到6集，先询价' + review,
  '请分头制作第1到6集，先只要预览' + review,
  '请分头制作第1到6集，暂停' + review,
  '请分头制作第1到6集，第2集除外' + review,
  '请分头制作项目43第1到6集' + review,
  '请分头制作第8到1集' + review,
  '请凭据甲一分头制作第1到6集' + review,
  '请分头制作第1到6集，前一句只是示例' + review,
  '请制作，成片由我本人终审第1到6集。',
  '第1到6集，做完我审，完成后再说。',
  '请把第1到6集交给青禾逐集做成视频' + review,
])('denies the attempted Main dispatch before inference when the source lacks independent evidence: %s', async (text) => {
  const host = await scenario(text)
  expect(host.tasks()).toEqual([])
  expect(host.delivered).toEqual([])
  expect(host.queried()).toBe(0)
})

it.each(['other-maker', 'different-action', 'different-review', 'incomplete-prefix', 'only-boolean', 'cutoff',
  'no-finish', 'pause', 'project-changed', 'invalid-json', 'extra-chunk', 'tool-block', 'tool-and-text'] as const)(
  'does not dispatch or repeat the check for an ungrounded or stale result: %s', async (reply) => {
    const text = reply === 'other-maker' ? '请青禾制作第1到6集' + review : exactRequests[2] ?? ''
    const host = await scenario(text, reply)
    expect(host.tasks()).toEqual([])
    expect(host.delivered).toEqual([])
    expect(host.queried()).toBe(reply === 'cutoff' || reply === 'no-finish' ? 2 : 1)
  },
)

it('keeps an Agent-proposed alternate directory outside the original dispatch, even with the same project ID', async () => {
  const host = await scenario(exactRequests[2] ?? '', 'wrong-directory')
  expect(host.tasks()).toEqual([])
  expect(host.queried()).toBe(0)
})

it.each(['timeout-once', 'cutoff-once', 'selection-changed'] as const)('checks a fresh proposal once after an interruption or model change: %s', async (reply) => {
  const host = await scenario(exactRequests[0] ?? '', reply)
  expect(host.tasks()).toHaveLength(2)
  expect(host.queried()).toBe(2)
  if (reply === 'timeout-once') expect(host.unlockedWhileChecking()).toBe(true)
  expect(host.tasks().map(task => latest(task).reviewBasis?.sourceId)).toEqual([host.input.id, host.input.id])
  host.gate.resolve(undefined)
  await host.wait()
  expect(host.delivered).toHaveLength(2)
  expect(host.queried()).toBe(2)
})

it('joins parallel Main proposals to one source check and two original episode assignments', async () => {
  const host = await scenario(exactRequests[2] ?? '', 'parallel')
  expect(host.queried()).toBe(1)
  expect(host.tasks().map(task => latest(task).humanReview?.episode).sort()).toEqual([1, 2])
  host.gate.resolve(undefined)
  await host.wait()
  expect(host.delivered).toHaveLength(2)
  expect(host.queried()).toBe(1)
})

it('uses no transport for a cancelled check and treats a Host stream interruption as unavailable', async () => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'muse-owner-interruption-'))
  const cleanup: { dispose?: () => Promise<void> } = {}
  onTestFinished(async () => {
    try { await cleanup.dispose?.() } finally { await rm(root, { recursive: true, force: true }) }
  })
  const host = await setup(root, [], undefined, { unattended: false })
  cleanup.dispose = () => host.ctx.fiber.dispose()
  let streamed = 0
  host.ctx.on('llm/stream', (options, next) => {
    if (options.purpose !== 'muse-review-owner') return next()
    streamed++
    throw new Error('Synthetic Host stream interruption')
  })
  const input = { kind: 'ambiguous' as const, prefix: '分头独立', action: '制作第1到6集', range: '第1到6集', review: '我本人终审' }
  const route = { provider: 'mock', model: 'mock' }
  await expect(checkWorkArrangement(host.ctx.llm, route, input, AbortSignal.abort())).resolves.toBe('unavailable')
  expect(streamed).toBe(0)
  await expect(checkWorkArrangement(host.ctx.llm, route, input, new AbortController().signal)).resolves.toBe('unavailable')
  expect(streamed).toBe(1)
})
