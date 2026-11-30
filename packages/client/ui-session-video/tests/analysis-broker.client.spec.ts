/** The mounted video presentation shares and limits concurrent Host probes. */
import { expect, it, vi } from 'vitest'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { SessionVideoAnalysis } from '@deepseek-ai/dsh-session-video/types'
import { createVideoAnalysisBroker } from '../src/client/analysis-broker.ts'
import { source, analysis } from './video-fixture.tsx'

type Probe = Parameters<typeof createVideoAnalysisBroker>[0]

it('coalesces the exact request and serializes other versions and conversations', async () => {
  const item = source(), result = analysis(item)
  const first = Promise.withResolvers<SessionVideoAnalysis>()
  const version = Promise.withResolvers<SessionVideoAnalysis>()
  const sibling = Promise.withResolvers<SessionVideoAnalysis>()
  const probe = vi.fn<Probe>().mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(version.promise).mockReturnValueOnce(sibling.promise)
  const broker = createVideoAnalysisBroker(probe)
  const firstId = SessionId('director-one'), siblingId = SessionId('director-two')
  const signal = new AbortController().signal
  const a = broker.detect(firstId, item.id, 'v1', signal)
  const duplicate = broker.detect(firstId, item.id, 'v1', signal)
  const otherVersion = broker.detect(firstId, item.id, 'v2', signal)
  const otherSession = broker.detect(siblingId, item.id, 'v1', signal)
  expect(probe.mock.calls.map(call => call.slice(0, 3))).toEqual([[firstId, item.id, 'v1']])

  first.resolve(result)
  await expect(Promise.all([a, duplicate])).resolves.toEqual([result, result])
  expect(probe.mock.calls.map(call => call.slice(0, 3))).toEqual([[firstId, item.id, 'v1'], [firstId, item.id, 'v2']])

  const changed = { ...result, sourceVersion: 'v2' }
  version.resolve(changed)
  await expect(otherVersion).resolves.toBe(changed)
  expect(probe.mock.calls.map(call => call.slice(0, 3))).toEqual([
    [firstId, item.id, 'v1'], [firstId, item.id, 'v2'], [siblingId, item.id, 'v1'],
  ])

  sibling.resolve(result)
  await otherSession
  await broker.dispose()
})

it('drops abandoned queued probes while a canceled running subscriber can be replaced', async () => {
  const sessionId = SessionId('director'), first = source(), next = source('next')
  const work = Promise.withResolvers<SessionVideoAnalysis>()
  const probe = vi.fn<Probe>().mockReturnValueOnce(work.promise).mockResolvedValueOnce(analysis(next))
  const broker = createVideoAnalysisBroker(probe)
  const running = new AbortController(), queued = new AbortController()
  const original = broker.detect(sessionId, first.id, 'v1', running.signal)
  const abandoned = broker.detect(sessionId, source('abandoned').id, 'v1', queued.signal)
  const surviving = broker.detect(sessionId, next.id, 'v1', new AbortController().signal)
  const dropped = Promise.allSettled([original, abandoned])
  const closed = Error('Card closed'), hidden = Error('Session hidden')
  running.abort(closed)
  queued.abort(hidden)
  expect(await dropped).toEqual([
    { status: 'rejected', reason: closed },
    { status: 'rejected', reason: hidden },
  ])
  expect(probe.mock.calls[0]?.[3].aborted).toBe(false)
  expect(probe).toHaveBeenCalledTimes(1)

  const replacement = broker.detect(sessionId, first.id, 'v1', new AbortController().signal)
  work.resolve(analysis(first))
  await expect(replacement).resolves.toEqual(analysis(first))
  await expect(surviving).resolves.toEqual(analysis(next))
  expect(probe.mock.calls.map(call => call[1])).toEqual([first.id, next.id])
  await broker.dispose()
})

it('releases each subscriber and waits for the running Host effect when the presentation closes', async () => {
  const sessionId = SessionId('director'), item = source()
  const work = Promise.withResolvers<SessionVideoAnalysis>()
  const probe = vi.fn<Probe>().mockReturnValue(work.promise)
  const broker = createVideoAnalysisBroker(probe)
  const signal = new AbortController().signal
  const active = broker.detect(sessionId, item.id, 'v1', signal)
  const waiting = broker.detect(sessionId, item.id, 'v2', signal)
  const outcomes = Promise.allSettled([active, waiting])
  const closed = vi.fn()
  const disposal = broker.dispose().then(closed)
  const result = await outcomes
  expect(result.map(outcome => outcome.status)).toEqual(['rejected', 'rejected'])
  for (const outcome of result) {
    if (outcome.status === 'rejected') expect(outcome.reason).toMatchObject({ name: 'AbortError' })
  }
  expect(probe.mock.calls[0]?.[3].aborted).toBe(true)
  expect(closed).not.toHaveBeenCalled()
  await expect(broker.detect(sessionId, item.id, 'v3', signal)).rejects.toMatchObject({ name: 'AbortError' })

  work.resolve(analysis(item))
  await disposal
  await broker.dispose()
  expect(closed).toHaveBeenCalledOnce()
  expect(probe).toHaveBeenCalledTimes(1)
})

it('skips a caller already canceled and advances the queue after a Host failure', async () => {
  const sessionId = SessionId('director'), item = source()
  const work = Promise.withResolvers<SessionVideoAnalysis>()
  const probe = vi.fn<Probe>().mockReturnValueOnce(work.promise).mockResolvedValueOnce(analysis(item))
  const broker = createVideoAnalysisBroker(probe)
  const aborted = AbortSignal.abort('Card already removed')
  await expect(broker.detect(sessionId, item.id, 'v1', aborted))
    .rejects.toMatchObject({ message: 'Video analysis was canceled', cause: 'Card already removed' })
  expect(probe).not.toHaveBeenCalled()
  const signal = new AbortController().signal
  const rejected = broker.detect(sessionId, item.id, 'v1', signal)
  const next = broker.detect(sessionId, item.id, 'v2', signal)
  const error = Error('Provider timed out')
  work.reject(error)
  await expect(rejected).rejects.toBe(error)
  await expect(next).resolves.toEqual(analysis(item))
  await broker.dispose()
})
