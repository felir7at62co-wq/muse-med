/**
 * Failure traces. When an Agent fails, the newest tool calls of its Session are written as one JSON file in the Session
 * folder, and the failure text the client receives gains one line naming the last few calls. The trace holds tool
 * names, redacted argument summaries, result lengths and times: never a request body, message text or secret. Neither
 * the file nor the line is appended to the Session log or reaches a model request.
 */
import { createHash } from 'node:crypto'
import { readdir, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import { z } from 'zod'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { HarnessError, LlmError } from '@deepseek-ai/dsh-llm'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-persistence'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import { mountExitTrace } from './exit-trace.ts'
import { maskSecrets, redactDiagnosticText, SECRET_NAME } from './secret-redaction.ts'

/** Folder inside the Session folder that holds the trace files. */
export const FAILURE_TRACE_FOLDER = 'failure-traces'

/** Version of the trace file and of the projected call list it is written from. */
const TRACE_VERSION = 1
const DAY_MS = 86_400_000
// `2026-11-29T08-00-10-123Z-t3s2.json`: the failure time with `:` and `.` replaced, then its turn and step.
const TRACE_FILE = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z-t\d+s\d+\.json$/u

/** Failure trace bounds and retention. */
export interface FailureTraceConfig {
  /** Newest tool calls of a Session one trace keeps. */
  readonly calls: number
  /** Newest calls the client failure line names; 0 omits the line. At most `calls`. */
  readonly summaryCalls: number
  /** Characters of one redacted argument summary. */
  readonly argumentChars: number
  /** Trace files kept per Session; the oldest beyond this are deleted after each write. */
  readonly maxFiles: number
  /** Days a trace file is kept; older ones are deleted after each write. */
  readonly maxAgeDays: number
  /**
   * Interval of the exit trace's running file, in milliseconds: the tool calls running in every Session and the memory
   * reading, which the next start turns into an exit trace when this process ended without a clean shutdown. Zero
   * turns exit traces and the fatal error report off. The exit trace folder keeps `maxFiles` traces for `maxAgeDays`.
   */
  readonly exitSampleMs: number
}

/** Validate trace bounds and retention at load. */
export const FailureTraceConfig: Schema<Partial<FailureTraceConfig>, FailureTraceConfig> = Schema.object({
  calls: Schema.natural().min(1).max(200).default(20),
  summaryCalls: Schema.natural().max(200).default(5),
  argumentChars: Schema.natural().min(20).max(2_000).default(160),
  maxFiles: Schema.natural().min(1).max(1_000).default(20),
  maxAgeDays: Schema.natural().min(1).max(3_650).default(14),
  exitSampleMs: Schema.natural().max(600_000).default(5_000),
})

/** Loader config of the stand-alone plugin: the same bounds and retention. */
export type Config = FailureTraceConfig
/** Loader schema of the stand-alone plugin. */
export const Config = FailureTraceConfig

const callSchema = z.object({
  callId: z.string(),
  name: z.string(),
  arguments: z.string(),
  at: z.number(),
  resultChars: z.number().optional(),
  resultAt: z.number().optional(),
  failed: z.literal(true).optional(),
})
const stateSchema = z.object({ calls: z.array(callSchema) })
type TracedCall = z.infer<typeof callSchema>
type TraceState = z.infer<typeof stateSchema>

/** One call as the trace file stores it. */
export interface FailureTraceCall {
  /** Call identity in the Session log. */
  readonly callId: string
  /** Tool name. */
  readonly name: string
  /** Redacted, bounded argument summary. */
  readonly arguments: string
  /** ISO time the call was logged. */
  readonly calledAt: string
  /** Characters of the result's text blocks; absent while the call has no result. */
  readonly resultChars?: number
  /** ISO time the result was logged. */
  readonly resultAt?: string
  /** Present when the result was a tool failure. */
  readonly failed?: true
}

/** The JSON content of one trace file. */
export interface FailureTrace {
  readonly version: typeof TRACE_VERSION
  readonly sessionId: string
  /** ISO time of the failure. */
  readonly failedAt: string
  readonly turn: number
  readonly step: number
  /** Failure class only; the failure message can quote a provider body and is not stored. */
  readonly error: { readonly name: string; readonly code?: string; readonly status?: number; readonly requestId?: string }
  /** Newest calls of the Session, oldest first. */
  readonly calls: readonly FailureTraceCall[]
}

/** One argument value as a summary shows it: scalars as text, containers by size. */
function describeValue(value: unknown): string {
  if (typeof value === 'string') return value.replace(/\s+/gu, ' ')
  if (Array.isArray(value)) return `[${value.length} items]`
  if (value !== null && typeof value === 'object') return `{${Object.keys(value).length} keys}`
  return String(value)
}

/** Cut a summary without leaving part of a word, so no fragment of a value survives the cut. */
function bound(text: string, limit: number): string {
  if (text.length <= limit) return text
  return `${text.slice(0, limit).replace(/[^\s=,]+$/u, '')}…`
}

/**
 * Summarize one tool call's raw argument JSON: top-level `name=value` pairs, the value behind a credential name removed,
 * and the text redacted before it is cut.
 * @param text - The raw argument string the model produced.
 * @param limit - Maximum characters of the summary, excluding the final ellipsis.
 * @returns The bounded, redacted summary.
 */
export function summarizeArguments(text: string, limit: number): string {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (_error) {
    // The model's text is not JSON; only its length is kept.
    return `<${text.length} characters, not JSON>`
  }
  const summary = value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.entries(value).map(([key, item]) => `${key}=${SECRET_NAME.test(key) ? '[redacted]' : describeValue(item)}`).join(' ')
    : describeValue(value)
  return bound(redactDiagnosticText(summary, []), limit)
}

/** Characters of the text blocks of one result. */
function resultChars(event: SessionEvent<'tool/result'>): number {
  return event.data.message.content.reduce((sum, block) => sum + (block.type === 'text' ? block.text.length : 0), 0)
}

/** Fold the newest `calls` tool calls and their results; other events return the same state. */
function foldCalls(state: TraceState, event: SessionEvent, calls: number, argumentChars: number): TraceState {
  if (event.type === 'tool/call') {
    const entry: TracedCall = { callId: event.data.callId, name: event.data.name,
      arguments: summarizeArguments(event.data.arguments, argumentChars), at: event.time }
    return { calls: [...state.calls, entry].slice(-calls) }
  }
  if (event.type !== 'tool/result') return state
  const callId: string = event.data.message.toolCallId
  const traced = state.calls.find(call => call.callId === callId)
  if (traced === undefined) return state
  const answered: TracedCall = { ...traced, resultChars: resultChars(event), resultAt: event.time,
    ...event.data.message.isError === true ? { failed: true as const } : {} }
  return { calls: state.calls.map(call => (call === traced ? answered : call)) }
}

/** `HH:MM:SS` of one time in UTC. */
function clock(time: number): string {
  return new Date(time).toISOString().slice(11, 19)
}

/**
 * The one line the client failure text gains.
 * @param calls - Traced calls, oldest first.
 * @param count - Newest calls to name.
 * @returns `Last tool calls (UTC): read 08:00:01, bash 08:00:05 (failed), web_fetch 08:00:09 (no result)`, or
 *   `Last tool calls: none` for a Session without calls.
 */
export function lastCallsLine(calls: readonly TracedCall[], count: number): string {
  if (calls.length === 0) return 'Last tool calls: none'
  const named = calls.slice(-count).map((call) => {
    const outcome = call.resultAt === undefined ? ' (no result)' : call.failed === true ? ' (failed)' : ''
    return `${call.name} ${clock(call.at)}${outcome}`
  })
  return `Last tool calls (UTC): ${named.join(', ')}`
}

/** The failure class a trace may store. */
function errorClass(error: unknown): FailureTrace['error'] {
  const name = error instanceof Error ? error.name : typeof error
  if (error instanceof LlmError) {
    const { code, status, requestId } = error.failure
    return { name, code, ...status === undefined ? {} : { status }, ...requestId === undefined ? {} : { requestId } }
  }
  return error instanceof HarnessError ? { name, code: error.code } : { name }
}

/** File name of one trace; names sort in failure-time order. */
function traceFileName(failedAt: string, turn: number, step: number): string {
  return `${failedAt.replace(/[:.]/gu, '-')}-t${turn}s${step}.json`
}

/** Failure time a trace file name carries, or undefined for a file this plugin did not write. */
function traceFileTime(name: string): number | undefined {
  const match = TRACE_FILE.exec(name)
  if (match === null) return undefined
  const [, date, hours, minutes, seconds, millis] = match
  return Date.parse(`${date}T${hours}:${minutes}:${seconds}.${millis}Z`)
}

/**
 * Delete trace files beyond the newest `maxFiles` and those older than `maxAgeDays`. Files whose names this plugin
 * does not write are left alone.
 * @param folder - The Session's trace folder.
 * @param config - Retention bounds.
 * @param now - Current time in milliseconds.
 */
export async function pruneFailureTraces(folder: string, config: Pick<FailureTraceConfig, 'maxFiles' | 'maxAgeDays'>, now: number): Promise<void> {
  // Trace names sort in failure-time order; newest first.
  const traces = (await readdir(folder)).sort().reverse()
    .map(name => ({ name, time: traceFileTime(name) }))
    .filter((trace): trace is { name: string; time: number } => trace.time !== undefined)
  const oldest = now - config.maxAgeDays * DAY_MS
  const stale = traces.filter((trace, index) => index >= config.maxFiles || trace.time < oldest)
  await Promise.all(stale.map(async (trace) => { await rm(join(folder, trace.name), { force: true }) }))
}

/** Options only a Host mounting the traces in code can supply. */
export interface FailureTraceOptions {
  /** Reader of the secret values this Host knows; each is masked in argument summaries before a file is written. */
  readonly secrets?: () => Promise<readonly string[]>
  /** Absolute folder of exit traces; omitted, no exit trace is kept. */
  readonly exitFolder?: string
}

/**
 * Register the call projection, the file writer on `agent/error` and the client failure line. Every registration
 * belongs to `ctx`; disposing it removes the listeners and awaits trace writes already started.
 * @param ctx - Host context with `sessionProjections` and `sessions`; `sessionPersistence` is read at each failure.
 * @param config - Validated bounds and retention.
 * @param options - Known secret values to mask.
 */
export async function mountFailureTrace(ctx: Context, config: FailureTraceConfig, options: FailureTraceOptions = {}): Promise<void> {
  if (config.summaryCalls > config.calls) {
    throw new Error(`muse failure trace: summaryCalls (${config.summaryCalls}) exceeds calls (${config.calls})`)
  }
  const empty: TraceState = Object.freeze({ calls: [] })
  // Stored summaries depend on both bounds, so a changed bound folds the log again instead of reusing a checkpoint.
  const stateVersion = Number.parseInt(createHash('sha256')
    .update(JSON.stringify([TRACE_VERSION, config.calls, config.argumentChars])).digest('hex').slice(0, 12), 16)
  const handle: ProjectionHandle<TraceState> = await ctx.sessionProjections.register({
    key: 'museFailureTraceCalls', stateSchema, stateVersion,
    init: () => empty,
    apply: (state, event) => foldCalls(state, event, config.calls, config.argumentChars),
  })
  const writes = new Set<Promise<void>>()
  ctx.effect(() => async () => { await Promise.allSettled([...writes]) }, 'muse failure trace: settle trace writes')

  const write = async (agent: Agent, trace: FailureTrace): Promise<void> => {
    const persistence = ctx.get('sessionPersistence')
    if (persistence === undefined) {
      ctx.logger.warn(`muse failure trace for Session "${agent.id}" not written: no Session storage is mounted`)
      return
    }
    await ctx.sessions.flush(agent.session)
    const location = (await persistence.stat(agent.id))?.location
    if (location?.kind !== 'jsonl') {
      ctx.logger.warn(`muse failure trace for Session "${agent.id}" not written: its storage keeps no Session folder`)
      return
    }
    const secrets = options.secrets === undefined ? [] : await options.secrets()
    const calls = trace.calls.map(call => ({ ...call, arguments: maskSecrets(call.arguments, secrets) }))
    const folder = join(dirname(location.path), FAILURE_TRACE_FOLDER)
    const file = join(folder, traceFileName(trace.failedAt, trace.turn, trace.step))
    await writeFileAtomic(file, `${JSON.stringify({ ...trace, calls }, null, 2)}\n`, { mode: 0o600, dirMode: 0o700 })
    await pruneFailureTraces(folder, config, Date.now())
  }

  ctx.on('agent/error', ({ agent, turn, step, error }) => {
    const failedAt = new Date().toISOString()
    const calls = handle.stateOf(agent.session).calls.map((call): FailureTraceCall => ({
      callId: call.callId, name: call.name, arguments: call.arguments, calledAt: new Date(call.at).toISOString(),
      ...call.resultChars === undefined ? {} : { resultChars: call.resultChars },
      ...call.resultAt === undefined ? {} : { resultAt: new Date(call.resultAt).toISOString() },
      ...call.failed === undefined ? {} : { failed: call.failed },
    }))
    const trace: FailureTrace = { version: TRACE_VERSION, sessionId: agent.id, failedAt, turn, step, error: errorClass(error), calls }
    const task = write(agent, trace).catch((cause: unknown) => {
      ctx.logger.warn(`muse failure trace for Session "${agent.id}" could not be written`, cause)
    })
    writes.add(task)
    void task.finally(() => { writes.delete(task) })
  })

  if (config.exitSampleMs > 0 && options.exitFolder !== undefined) {
    await mountExitTrace(ctx, { folder: options.exitFolder, sampleMs: config.exitSampleMs, argumentChars: config.argumentChars,
      maxFiles: config.maxFiles, maxAgeDays: config.maxAgeDays, summarize: summarizeArguments,
      ...options.secrets === undefined ? {} : { secrets: options.secrets } })
  }

  if (config.summaryCalls > 0) {
    ctx.on('api-session/error-message', ({ agent }, next) => {
      const text = next()
      return `${text}\n${lastCallsLine(handle.stateOf(agent.session).calls, config.summaryCalls)}`
    })
  }
}

/** Cordis plugin name used by Loader diagnostics. */
export const name = 'muse-failure-trace'

/** The call projection and the Session store; Session storage is read at each failure. */
export const inject = ['sessionProjections', 'sessions']

/** Exit trace folder of a Host whose account home is `accountHome`. */
export const EXIT_TRACE_FOLDER = 'exit-traces'

/**
 * Mount failure traces without Host secret values; argument summaries keep the pattern redaction only. Exit traces go
 * to `exit-traces` in the default Muse account home.
 * @param ctx - Host context.
 * @param config - Validated bounds and retention.
 * @returns Completion after the call projection is registered.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  await mountFailureTrace(ctx, config, { exitFolder: dshHomePath('muse-account', EXIT_TRACE_FOLDER) })
}
