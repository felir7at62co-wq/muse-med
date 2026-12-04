/** Native inventory provenance and filesystem preconditions for optional unattended source review. */
import { mkdtemp, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { SessionRequestId } from '@deepseek-ai/dsh-api-session-controller/types'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createToolResultMessage, createUserMessage, ToolCallId, type ContentBlock, type UserMessage } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-schedule'
import { SessionSeq, type SessionEvent } from '@deepseek-ai/dsh-session'
import { sourceReviewNextStep, sourceReviewProgress } from '../src/source-review-next-step.ts'

const readId = ToolCallId('inventory')
const reportId = ToolCallId('report')
const defaultRequest = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '复核第10集' }] })

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return { ...fs, realpath: vi.fn(fs.realpath), stat: vi.fn(fs.stat) }
})

type Readback = { project: string; unlinked?: boolean; failed?: boolean; content?: ContentBlock[]; arguments?: string; video?: string }

function call(sequence: number, callId: ToolCallId, name: string, args = '{}'): SessionEvent<'tool/call'> {
  return { type: 'tool/call', seq: SessionSeq(sequence), time: 1,
    data: { turn: 1, step: sequence, callId, name, arguments: args } }
}

function result(sequence: number, origin: SessionEvent<'tool/call'>, content: ContentBlock[], flags?: { unlinked?: boolean; failed?: boolean }):
SessionEvent<'tool/result'> {
  return { type: 'tool/result', seq: SessionSeq(sequence), time: 1, surfaceOp: 'append',
    ...flags?.unlinked === true ? {} : { sourceEventSeqs: [origin.seq] },
    data: { turn: origin.data.turn, step: origin.data.step,
      message: createToolResultMessage({ content, callId: origin.data.callId, isError: flags?.failed === true }) } }
}

function text(text: string): ContentBlock[] {
  return [{ type: 'text', text }]
}

function inventory(options: Readback): SessionEvent[] {
  const read = call(2, readId, 'drama_source_review_readiness', options.arguments ?? JSON.stringify({ project: options.project, episode: 10 }))
  const body = options.content ?? text(JSON.stringify({ status: 'inventory_only', project: options.project, episode: '10', packages: [{
    package: 2, automatable_evidence_missing: ['review_frames'], selected_sources: [{ video: options.video ?? join(options.project, 'P2.mp4') }],
  }] }))
  return [read, result(3, read, body, options), call(5, reportId, 'coordinator_report')]
}

async function project(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-source-intake-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  return realpath(dir)
}

it('requires a linked, successful native result from the current report turn and bounds its JSON', async () => {
  const cwd = await project()
  const base = { project: cwd }
  const cases = [inventory({ ...base, unlinked: true }), inventory({ ...base, failed: true }), inventory({ ...base, content: [] }),
    inventory({ ...base, content: [{ type: 'reasoning', text: 'spoofed report' }] }), inventory({ ...base, content: text('{') }),
    inventory({ ...base, content: text(' '.repeat(1_000_001)) }), inventory({ ...base, arguments: 'spoofed call args' }),
    inventory(base).slice(0, 2)]
  const wrongTurn = inventory(base).map(event => event.type === 'tool/call' && event.data.callId === reportId
    ? { ...event, data: { ...event.data, turn: 2 } } : event)
  for (const trace of [...cases, wrongTurn]) {
    await expect(sourceReviewNextStep(trace, 1, reportId, cwd, defaultRequest)).resolves.toBeUndefined()
  }
})

it('requires one positive episode request from the local owner', async () => {
  const cwd = await project()
  const path = join(cwd, 'P2.mp4')
  await writeFile(path, '')
  const trace = inventory({ project: cwd })
  const invalidRequests: UserMessage[] = [
    createUserMessage({ source: { kind: 'schedule' }, content: text('复核第10集') }),
    createUserMessage({ source: { kind: 'user', principal: { kind: 'owner' }, rpcId: brandString<SessionRequestId>('shared') },
      content: text('复核第10集') }),
    createUserMessage({ source: { kind: 'user' }, content: [{ type: 'reasoning', text: '复核第10集' }] }),
    createUserMessage({ source: { kind: 'user' }, content: text('不要复核第10集') }),
    createUserMessage({ source: { kind: 'user' }, content: text('第10集，第11集') }),
  ]
  for (const request of invalidRequests) {
    await expect(sourceReviewNextStep(trace, 1, reportId, cwd, request)).resolves.toBeUndefined()
  }
  const english = createUserMessage({ source: { kind: 'user' }, content: text('Review EP10') })
  await expect(sourceReviewNextStep(trace, 1, reportId, cwd, english)).resolves.toMatchObject({ episode: '10', package: 2, video: path })
})

it('leaves files outside the exact project and unavailable current media to the ordinary continuation', async () => {
  const cwd = await project()
  const other = await project()
  const directory = await mkdtemp(join(cwd, 'directory-'))
  const missing = join(cwd, 'removed.mp4')
  for (const options of [
    { project: other }, { project: cwd, arguments: JSON.stringify({ project: missing, episode: 10 }) },
    { project: cwd, video: 'relative.mp4' }, { project: cwd, video: missing }, { project: cwd, video: directory },
  ]) {
    await expect(sourceReviewNextStep(inventory(options), 1, reportId, cwd, defaultRequest)).resolves.toBeUndefined()
  }
})

it('does not duplicate a later review action that cannot be matched by file path', async () => {
  const cwd = await project()
  for (const args of [{ review_id: 'current' }, { file_path: join(cwd, 'moved.mp4') }]) {
    const trace = inventory({ project: cwd })
    trace.splice(2, 0, call(4, ToolCallId('already-reviewing'), 'video_inspect', JSON.stringify(args)))
    await expect(sourceReviewNextStep(trace, 1, reportId, cwd, defaultRequest)).resolves.toBeUndefined()
  }
})

it('ignores a blocked receipt without a structured progress result', () => {
  const report = call(2, reportId, 'coordinator_report')
  const receipt = result(3, report, [{ type: 'reasoning', text: 'No native recovery progress' }])
  expect(sourceReviewProgress([report, receipt], 1, 4)).toEqual([])
})

it('propagates an unexpected decoder failure instead of treating it as invalid inventory JSON', async () => {
  const cwd = await project()
  const trace = inventory({ project: cwd })
  const error = new Error('decoder failed outside parsing')
  const decoder = vi.spyOn(JSON, 'parse').mockImplementationOnce(() => { throw error })
  try {
    await expect(sourceReviewNextStep(trace, 1, reportId, cwd, defaultRequest)).rejects.toBe(error)
  } finally { decoder.mockRestore() }
})

it('propagates unexpected filesystem provider failures at each authority and source boundary', async () => {
  const cwd = await project()
  await writeFile(join(cwd, 'P2.mp4'), '')
  const trace = inventory({ project: cwd })
  const error = new Error('filesystem provider failed without an OS error code')
  vi.mocked(realpath).mockRejectedValueOnce(error)
  await expect(sourceReviewNextStep(trace, 1, reportId, cwd, defaultRequest)).rejects.toBe(error)

  const attempted = call(4, ToolCallId('already-reviewing'), 'video_inspect', JSON.stringify({ file_path: join(cwd, 'P2.mp4') }))
  const afterAttempt = [...trace.slice(0, 2), attempted, ...trace.slice(2)]
  vi.mocked(realpath).mockResolvedValueOnce(cwd).mockResolvedValueOnce(cwd).mockResolvedValueOnce(cwd).mockRejectedValueOnce(error)
  await expect(sourceReviewNextStep(afterAttempt, 1, reportId, cwd, defaultRequest)).rejects.toBe(error)

  vi.mocked(stat).mockRejectedValueOnce(error)
  await expect(sourceReviewNextStep(trace, 1, reportId, cwd, defaultRequest)).rejects.toBe(error)
})
