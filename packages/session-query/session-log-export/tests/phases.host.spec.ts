import { describe, expect, it, onTestFinished } from 'vitest'
import { strFromU8, unzipSync } from 'fflate'
import { Context } from '@deepseek-ai/cordis'
import { AttachmentStore, type ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import { SessionId } from '@deepseek-ai/dsh-session'
import { SessionPersistence } from '@deepseek-ai/dsh-session-persistence'
import { SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
import { streamSessionLogZip } from '../src/archive.ts'
import type { SessionLogExportReady } from '../src/archive.ts'
import { phaseReport } from '../src/phases.ts'

const start = { type: 'turn/start', time: 0, data: { turn: 1 } }
const step = { type: 'step/start', time: 1, data: { turn: 1, step: 1 } }
const context = { type: 'request/context', time: 10, data: { workingContextTokens: 12 } }
const message = {
  type: 'assistant/message', time: 50,
  data: { ...step.data, stream: [
    { type: 'chunk', time: 12, chunk: { type: 'usage' } },
    { type: 'tool-call-chunks', time0: 30 },
  ] },
}
const failed = (code: string) => ({
  type: 'assistant/attempt', time: 60,
  data: { ...step.data, stream: [{ type: 'chunk', chunk: { type: 'finish', reason: { failure: { code } } } }] },
})
function report(...events: unknown[]) {
  const phases = phaseReport()
  events.forEach(phases.observe)
  return JSON.parse(phases.content() ?? '{}') as { turns?: Record<string, unknown>[] }
}

describe('root export turn timing', () => {
  it.each([4096, 4097, 32768, 32769])('round trips a %i-byte attachment beside phase metrics', async (size) => {
    const data = Uint8Array.from({ length: size }, (_unused, index) => index % 251)
    const attachment = { attachmentId: 'sample', mediaType: 'image/png', width: 1, height: 1, bytes: size }
    const image = { type: 'user/message', time: 0, data: { content: [{ type: 'image', attachment }] } }
    const source = [start, image, step, context, message].map(row => JSON.stringify(row)).join('\n')
    const unused = (): never => { throw new Error('Root export used an unrelated service method') }
    class RootQuery extends SessionQueryEngine {
      override searchSessions = unused
      override searchEvents = unused
    }
    class RootPersistence extends SessionPersistence {
      override create = unused
      override open = unused
      override flush = unused
      override stat = unused
      override list = unused
    }
    class ImageStore extends AttachmentStore {
      override readonly imageLimits: AttachmentStore['imageLimits'] = {
        maxImageBytes: size, maxImagesPerMessage: 1, maxMessageImageBytes: size,
        maxImagePixels: 1, maxImageDimension: 1, mediaTypes: ['image/png'],
      }

      override validateImage = unused
      override saveImage = unused
      override readImage(ref: ImageAttachmentRef) { return Promise.resolve({ ref, data }) }
    }
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    const deps: SessionLogExportReady = {
      sessionQuery: new RootQuery(ctx), sessionPersistence: new RootPersistence(ctx),
      attachments: new ImageStore(ctx), sessions: undefined,
    }
    const stream = streamSessionLogZip(deps, source, SessionId('fake'), false, 6, new AbortController().signal)
    const files = unzipSync(new Uint8Array(await new Response(stream).arrayBuffer()))
    expect(files['media/sample.png']).toEqual(data)
    expect(JSON.parse(strFromU8(files['turn-phases.json']!))).toEqual(report(start, step, context, message))
  })

  it('distinguishes recorded timeout stages and unknown stream evidence', () => {
    const timeout = failed('TIMEOUT')
    const attempt = (prefix: unknown[]) => ({
      ...timeout, data: { ...step.data, stream: [...prefix, ...timeout.data.stream] },
    })
    const summary = report(start, step, context, timeout,
      attempt([{ type: 'chunk', chunk: { type: 'block-start' } }, { type: 'reasoning-chunks', time0: 22 }]),
      attempt([{ type: 'chunk', chunk: { type: 'tool-call-delta' } }]),
      attempt([null]), { ...timeout, data: step.data }, failed('PI_AI_ERROR'))
    expect(summary.turns?.[0]).toMatchObject({
      timeoutAttempts: 4, timeoutBeforeContent: 1, timeoutAfterContent: 2, timeoutContentUnknown: 1,
      attemptsMissingStream: 1, timeoutMs: null,
    })
  })

  it('counts explicit compaction errors without leaking details or inventing elapsed time', () => {
    const summary = report(start, { type: 'compaction/end', time: 4, data: { compactionId: 'old', error: 'private' } })
    expect(summary.turns?.[0]).toMatchObject({ failedCompactions: 1, compactionUnionMs: null })
    expect(JSON.stringify(summary)).not.toContain('private')
  })

  it('keeps empty and legacy inputs free of fabricated observations', () => {
    expect(report()).toEqual({})
    expect(report(start, { ...failed('TIMEOUT'), data: step.data }).turns?.[0]).toMatchObject({
      timeoutAttempts: 0, attemptsMissingStream: 1, timeoutMs: null, attemptMs: null,
    })
  })

  it('adds only aggregate timing alongside the unchanged root log', async () => {
    const source = [start, step, context, message].map(row => JSON.stringify(row)).join('\n')
    const stream = streamSessionLogZip({} as SessionLogExportReady, source, SessionId('fake'), false, 6, new AbortController().signal)
    const files = unzipSync(new Uint8Array(await new Response(stream).arrayBuffer()))
    const original = Object.keys(files).find(name => name.endsWith('.jsonl'))
    expect(strFromU8(files[original!]!)).toBe(source)
    expect(JSON.parse(strFromU8(files['turn-phases.json']!))).toEqual(report(start, step, context, message))
  })

  it('keeps concurrent tools, questions and nested compactions independent', () => {
    const summary = report(start, step, context,
      { type: 'compaction/start', time: 11, data: { compactionId: 'hidden' } },
      { type: 'compaction/end', time: 21, data: { compactionId: 'hidden' } },
      message,
      { type: 'tool/call', time: 51, data: { callId: 'hidden', name: 'ask_user_question' } },
      { type: 'tool/call', time: 55, data: { callId: 'second' } },
      { type: 'tool/result', time: 65, data: { message: { toolCallId: 'hidden' } } },
      { type: 'tool/result', time: 70, data: { message: { toolCallId: 'second' } } })
    expect(summary.turns?.[0]).toMatchObject({
      contextToFirstStreamMs: 20, remainingStreamMs: 20,
      toolUnionMs: 19, askUserQuestionUnionMs: 14, compactionUnionMs: 10,
    })
    expect(JSON.stringify(summary)).not.toContain('hidden')
  })

  it('keeps incomplete interactions unknown and ignores malformed or premature completion events', () => {
    const question = { type: 'tool/call', time: 60, data: { callId: 'pending', name: 'ask_user_question' } }
    const action = { type: 'compaction/start', time: 60, data: { compactionId: 'running' } }
    const artifacts = [
      { type: 'tool/call', time: 50, data: { callId: 42 } },
      { type: 'compaction/start', time: 51, data: {} },
      question, action,
      { type: 'tool/result', time: 70, data: {} },
      { type: 'tool/result', time: 70, data: { message: { toolCallId: 'other' } } },
      { type: 'tool/result', time: 59, data: { message: { toolCallId: 'pending' } } },
      { type: 'compaction/end', time: 70, data: { compactionId: 42 } },
      { type: 'compaction/end', time: 70, data: { compactionId: 'other' } },
      { type: 'compaction/end', time: 59, data: { compactionId: 'running' } },
    ]
    const partial = report(start, step, context, message, ...artifacts, { type: 'turn/end', time: 80, data: {} })
    expect(partial.turns?.[0]).toMatchObject({
      toolUnionMs: null, askUserQuestionUnionMs: null, compactionUnionMs: null, aborted: null,
    })
    const complete = report(start, step, context, message, ...artifacts,
      { type: 'tool/result', time: 72, data: { message: { toolCallId: 'pending' } } },
      { type: 'compaction/end', time: 75, data: { compactionId: 'running' } })
    expect(complete.turns?.[0]).toMatchObject({ toolUnionMs: 12, askUserQuestionUnionMs: 12, compactionUnionMs: 15 })
  })

  it('does not bridge an ended step or add a missing context duration as zero', () => {
    const following = { type: 'assistant/message', time: 90,
      data: { ...step.data, stream: [{ type: 'chunk', time: 70, chunk: { type: 'text-delta' } }] } }
    const result = report(context, start, step, context, message, { type: 'step/end', time: 55, data: step.data },
      { ...context, time: 60 }, { ...step, time: 61 }, { ...context, time: 63, data: {} }, following)
    expect(result.turns).toHaveLength(1)
    expect(result.turns?.[0]).toMatchObject({ completedMessages: 2, contextToFirstStreamMs: null, remainingStreamMs: 40 })
  })

  it('counts explicit timeout only and separates cancellation', () => {
    const summary = report(start, step, context, failed('TIMEOUT'), { ...context, time: 70 }, { ...failed('PI_AI_ERROR'), time: 120 },
      { type: 'turn/end', time: 130, data: { reason: { kind: 'aborted' } } })
    expect(summary.turns?.[0]).toMatchObject({ timeoutAttempts: 1, timeoutMs: 50, attemptMs: 100, aborted: true })
  })

  it('does not bridge restart, stale attempt, incomplete tool or missing stream', () => {
    const summary = report(start, step, context, start, step, message,
      { type: 'tool/call', time: 51, data: { callId: 'pending' } })
    expect(summary.turns?.[1]).toMatchObject({ contextToFirstStreamMs: null, toolUnionMs: null, aborted: null })
    expect(report(start, step, context, failed('other'), message).turns?.[0]?.contextToFirstStreamMs).toBeNull()
    expect(report(start, step, context, { ...message, data: step.data }).turns?.[0]?.remainingStreamMs).toBeNull()
    expect(report(null, start, step, context)).toEqual({})
  })
})
