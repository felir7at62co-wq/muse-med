type Span = [number, number]

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined
}

function elapsed(start: unknown, end: unknown): number | null {
  return typeof start === 'number' && typeof end === 'number'
    && Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0 && end >= start ? end - start : null
}

function total(values: (number | null)[]): number | null {
  if (!values.length) return null
  let sum = 0
  for (const value of values) {
    if (value === null) return null
    sum += value
  }
  return sum
}

function union(spans: Span[]): number | null {
  if (!spans.length) return null
  let end = 0
  let duration = 0
  for (const [begin, finish] of spans.sort((left, right) => left[0] - right[0])) {
    duration += Math.max(0, finish - Math.max(begin, end))
    end = Math.max(end, finish)
  }
  return duration
}

function timeoutStage(stream: unknown[]): 'timeoutBeforeContent' | 'timeoutAfterContent' | 'timeoutContentUnknown' {
  let unknown = false
  for (const item of stream) {
    const part = record(item)
    const kind = part?.type === 'chunk' ? record(part.chunk)?.type : undefined
    if (part?.type === 'text-chunks' || part?.type === 'reasoning-chunks' || part?.type === 'tool-call-chunks'
      || kind === 'text-delta' || kind === 'reasoning-delta' || kind === 'tool-call-delta') return 'timeoutAfterContent'
    if (kind !== 'usage' && kind !== 'finish' && kind !== 'block-start') unknown = true
  }
  return unknown ? 'timeoutContentUnknown' : 'timeoutBeforeContent'
}

function newTurn() {
  return {
    timeoutBeforeContent: 0, timeoutAfterContent: 0, timeoutContentUnknown: 0,
    attemptsMissingStream: 0, failedCompactions: 0,
    waits: [] as (number | null)[], streams: [] as (number | null)[],
    attempts: [] as (number | null)[], timeouts: [] as (number | null)[],
    tools: [] as Span[], questions: [] as Span[], compression: [] as Span[],
    calls: new Map<string, { start: number; question: boolean }>(),
    compactions: new Map<string, number>(),
    aborted: null as boolean | null,
  }
}

function summarize(turn: ReturnType<typeof newTurn>) {
  return {
    completedMessages: turn.waits.length,
    contextToFirstStreamMs: total(turn.waits),
    remainingStreamMs: total(turn.streams),
    interruptedOrFailedAttempts: turn.attempts.length,
    attemptMs: total(turn.attempts),
    timeoutAttempts: turn.timeouts.length,
    timeoutBeforeContent: turn.timeoutBeforeContent,
    timeoutAfterContent: turn.timeoutAfterContent,
    timeoutContentUnknown: turn.timeoutContentUnknown,
    attemptsMissingStream: turn.attemptsMissingStream,
    failedCompactions: turn.failedCompactions,
    timeoutMs: total(turn.timeouts),
    toolUnionMs: turn.calls.size ? null : union(turn.tools),
    askUserQuestionUnionMs: [...turn.calls.values()].some(call => call.question) ? null : union(turn.questions),
    compactionUnionMs: turn.compactions.size ? null : union(turn.compression),
    aborted: turn.aborted,
  }
}

/**
 * Collect phase observations for the exported session's timing report.
 * @returns An observer and a formatter that omits the report when no observations are available.
 */
export function phaseReport(): { observe(this: void, value: unknown): void; content(): string | undefined } {
  const turns: ReturnType<typeof summarize>[] = []
  let current: ReturnType<typeof newTurn> | undefined
  let step: Record<string, unknown> | undefined
  let context: number | undefined
  function finish() {
    if (current) turns.push(summarize(current))
    current = undefined
    step = undefined
    context = undefined
  }
  return {
    observe(this: void, value: unknown) {
      const row = record(value)
      const data = record(row?.data)
      const time = row?.time
      if (!row || !data || typeof time !== 'number' || !Number.isSafeInteger(time) || time < 0) return
      if (row.type === 'turn/start') {
        finish()
        current = newTurn()
      }
      if (!current) return
      switch (row.type) {
        case 'turn/end': {
          const reason = record(data.reason)?.kind
          current.aborted = typeof reason === 'string' ? reason === 'aborted' : null
          finish()
          break
        }
        case 'step/start':
        case 'step/end':
          step = row.type === 'step/start' ? { turn: data.turn, step: data.step } : undefined
          context = undefined
          break
        case 'request/context':
          if (step && typeof data.workingContextTokens === 'number') context = time
          break
        case 'assistant/message':
        case 'assistant/attempt': {
          const start = step && step.turn === data.turn && step.step === data.step ? context : undefined
          context = undefined
          const stream: unknown[] = Array.isArray(data.stream) ? data.stream : []
          if (row.type === 'assistant/attempt' || data.interrupted === true) {
            const duration = elapsed(start, time)
            current.attempts.push(duration)
            if (stream.length === 0) current.attemptsMissingStream++
            const last = record(record(stream.at(-1))?.chunk)
            if (last?.type === 'finish' && record(record(last.reason)?.failure)?.code === 'TIMEOUT') {
              current.timeouts.push(duration)
              current[timeoutStage(stream)]++
            }
            break
          }
          const first = record(stream.find((item) => {
            const part = record(item)
            const kind = record(part?.chunk)?.type
            return part?.type === 'chunk' ? typeof kind === 'string' && kind !== 'usage' && kind !== 'finish'
              : part?.type === 'text-chunks' || part?.type === 'reasoning-chunks' || part?.type === 'tool-call-chunks'
          }))
          const firstTime = first?.time ?? first?.time0
          const tail = elapsed(firstTime, time)
          current.waits.push(tail === null ? null : elapsed(start, firstTime))
          current.streams.push(tail)
          break
        }
        case 'tool/call':
          if (typeof data.callId === 'string') current.calls.set(data.callId, { start: time, question: data.name === 'ask_user_question' })
          break
        case 'tool/result': {
          const key = record(data.message)?.toolCallId
          if (typeof key !== 'string') break
          const call = current.calls.get(key)
          if (!call || time < call.start) break
          current.calls.delete(key)
          current.tools.push([call.start, time])
          if (call.question) current.questions.push([call.start, time])
          break
        }
        case 'compaction/start':
          if (typeof data.compactionId === 'string') current.compactions.set(data.compactionId, time)
          break
        case 'compaction/end': {
          if (typeof data.error === 'string' && data.error.length > 0) current.failedCompactions++
          const key = data.compactionId
          if (typeof key !== 'string') break
          const begin = current.compactions.get(key)
          if (begin === undefined || time < begin) break
          current.compactions.delete(key)
          current.compression.push([begin, time])
          break
        }
      }
    },
    content() {
      finish()
      if (!turns.some(turn => turn.completedMessages || turn.interruptedOrFailedAttempts
        || turn.failedCompactions || turn.toolUnionMs !== null || turn.compactionUnionMs !== null)) return undefined
      return JSON.stringify({
        independentOverlappingMetrics: true,
        firstStreamIsNotVisibleTextOrServerLatency: true,
        askUserQuestionIncludesToolOverhead: true,
        turns,
      }, null, 2)
    },
  }
}
