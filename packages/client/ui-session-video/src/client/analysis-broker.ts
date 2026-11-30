/** Serializes Host probes and shares each in-flight result with interested video cards. */
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SessionVideoAnalysis, SessionVideoSourceId } from '@deepseek-ai/dsh-session-video/types'

type ProbeVideo = (sessionId: SessionId, sourceId: SessionVideoSourceId, version: string,
  signal: AbortSignal) => Promise<SessionVideoAnalysis>
type ProbeOutcome = { readonly ok: true; readonly value: SessionVideoAnalysis }
  | { readonly ok: false; readonly error: Error }
type Subscriber = (outcome: ProbeOutcome) => void

interface AnalysisRequest {
  readonly key: string
  readonly sessionId: SessionId
  readonly sourceId: SessionVideoSourceId
  readonly version: string
  readonly subscribers: Set<Subscriber>
}

function asError(reason: unknown, message: string): Error {
  return reason instanceof Error ? reason : new Error(message, { cause: reason })
}

/** Own one queue for a mounted presentation.
 * @param probe - Run one exact Host probe until it settles or presentation disposal aborts it.
 * @returns A subscriber-aware detection function and asynchronous disposer.
 */
export function createVideoAnalysisBroker(probe: ProbeVideo): { readonly detect: ProbeVideo; dispose(): Promise<void> } {
  const lifetime = new AbortController()
  const closed = new DOMException('Video analysis was closed', 'AbortError')
  const pending = new Map<string, AnalysisRequest>()
  let running: { readonly request: AnalysisRequest; readonly settled: Promise<void> } | undefined

  function finish(request: AnalysisRequest, outcome: ProbeOutcome): void {
    for (const subscriber of request.subscribers) subscriber(outcome)
  }

  function startNext(): void {
    if (running !== undefined || lifetime.signal.aborted) return
    const request = pending.values().next().value
    if (request === undefined) return
    const done = Promise.withResolvers<void>()
    running = { request, settled: done.promise }
    void run(request, done.resolve)
  }

  async function run(request: AnalysisRequest, done: () => void): Promise<void> {
    try {
      const value = await probe(request.sessionId, request.sourceId, request.version, lifetime.signal)
      finish(request, { ok: true, value })
    } catch (error: unknown) {
      finish(request, { ok: false, error: asError(error, 'Video analysis failed') })
    } finally {
      pending.delete(request.key)
      running = undefined
      done()
      startNext()
    }
  }

  return {
    detect(sessionId, sourceId, version, signal) {
      if (signal.aborted) return Promise.reject(asError(signal.reason, 'Video analysis was canceled'))
      if (lifetime.signal.aborted) return Promise.reject(closed)
      const key = JSON.stringify([sessionId, sourceId, version])
      const request = pending.get(key) ?? { key, sessionId, sourceId, version, subscribers: new Set<Subscriber>() }
      pending.set(key, request)
      return new Promise<SessionVideoAnalysis>((resolve, reject) => {
        const complete: Subscriber = (outcome) => {
          signal.removeEventListener('abort', cancel)
          request.subscribers.delete(complete)
          if (outcome.ok) resolve(outcome.value)
          else reject(outcome.error)
        }
        const cancel = (): void => {
          complete({ ok: false, error: asError(signal.reason, 'Video analysis was canceled') })
          // A running probe keeps its slot until the Host settles, even if every card leaves.
          if (request.subscribers.size === 0 && running?.request !== request) pending.delete(key)
        }
        request.subscribers.add(complete)
        signal.addEventListener('abort', cancel, { once: true })
        startNext()
      })
    },
    async dispose() {
      if (!lifetime.signal.aborted) {
        lifetime.abort(closed)
        for (const request of pending.values()) finish(request, { ok: false, error: closed })
        pending.clear()
      }
      await running?.settled
    },
  }
}
