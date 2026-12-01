/**
 * Exit traces. While the Host runs, one file in the exit trace folder lists the tool calls still running in every
 * Session and the latest memory reading, rewritten every `exitSampleMs`. A clean shutdown removes it. The next start
 * that finds the file of a process that no longer runs turns it into an exit trace, so an exit the process could not
 * report itself (killed by the system for memory, a signal, a crash) still names the calls and the memory of its last
 * moments. A fatal JavaScript error, such as running out of heap, also leaves the Node diagnostic report beside it,
 * written without environment variables or network interfaces. Nothing here is logged into a Session or reaches a
 * model request.
 */
import { rmSync, writeFileSync } from 'node:fs'
import { readdir, readFile, rm } from 'node:fs/promises'
import { totalmem } from 'node:os'
import { join } from 'node:path'
import { getHeapStatistics } from 'node:v8'
import type { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { maskSecrets } from './secret-redaction.ts'

/** Version of the running file and of the exit trace written from it. */
const EXIT_TRACE_VERSION = 1
const DAY_MS = 86_400_000
const RUNNING_FILE = /^running-p(\d+)\.json$/u
// `2026-11-29T08-00-10-123Z-exit-p4242.json`: the last reading's time with `:` and `.` replaced, then the process id.
const EXIT_FILE = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z-exit-p\d+\.json$/u
const FATAL_FILE = /^fatal-p(\d+)\.json$/u

const memorySchema = z.object({
  heapUsed: z.number(), heapLimit: z.number(), external: z.number(), arrayBuffers: z.number(), rss: z.number(), total: z.number(),
})
const runningCallSchema = z.object({
  sessionId: z.string(), callId: z.string(), name: z.string(), arguments: z.string(), calledAt: z.string(),
})
const runningSchema = z.object({
  version: z.literal(EXIT_TRACE_VERSION),
  pid: z.number(),
  startedAt: z.string(),
  sampledAt: z.string(),
  exitCode: z.number().optional(),
  memory: memorySchema,
  running: z.array(runningCallSchema),
})

/** Process and machine memory of one reading, in bytes. */
export type ExitTraceMemory = z.infer<typeof memorySchema>
/** One tool call that had no result yet. */
export type ExitTraceCall = z.infer<typeof runningCallSchema>
/** The running file of one live process. */
export type RunningFile = z.infer<typeof runningSchema>

/** The JSON content of one exit trace. */
export interface ExitTrace {
  readonly version: typeof EXIT_TRACE_VERSION
  readonly kind: 'exit'
  readonly pid: number
  /** ISO time the process started writing traces. */
  readonly startedAt: string
  /** ISO time of its last reading; the process ended after it, within one sampling interval when it was not stuck. */
  readonly lastSeenAt: string
  /** Exit code of an exit the process saw itself; absent when it was ended without running its exit handlers. */
  readonly exitCode?: number
  /** Memory at the last reading. */
  readonly memory: ExitTraceMemory
  /** Tool calls running at the last reading, oldest first. */
  readonly running: readonly ExitTraceCall[]
  /** File name of the Node diagnostic report of a fatal JavaScript error, when the process wrote one. */
  readonly fatalReport?: string
}

/** Exit trace sampling and retention. */
export interface ExitTraceOptions {
  /** Absolute folder holding the running file, exit traces and fatal reports. */
  readonly folder: string
  /** Interval of the running file's rewrite, in milliseconds. */
  readonly sampleMs: number
  /** Characters kept of one argument summary. */
  readonly argumentChars: number
  /** Exit traces and fatal reports kept; the oldest beyond this are deleted at start. */
  readonly maxFiles: number
  /** Days an exit trace or fatal report is kept. */
  readonly maxAgeDays: number
  /** Turn one call's raw argument JSON into its redacted summary. */
  readonly summarize: (text: string, limit: number) => string
  /** Reader of the secret values this Host knows; each is masked in argument summaries before a file is written. */
  readonly secrets?: () => Promise<readonly string[]>
  /** Memory reader; replaced in tests. */
  readonly memory?: () => ExitTraceMemory
}

/**
 * Read the current process and machine memory.
 * @returns Heap use and limit, memory outside the heap (buffers such as decoded images among it), resident memory and
 *   the memory available to the process.
 */
export function readExitTraceMemory(): ExitTraceMemory {
  const usage = process.memoryUsage()
  const machine = totalmem(), limit = process.constrainedMemory()
  return { heapUsed: usage.heapUsed, heapLimit: getHeapStatistics().heap_size_limit, external: usage.external,
    arrayBuffers: usage.arrayBuffers, rss: usage.rss, total: limit > 0 ? Math.min(limit, machine) : machine }
}

/** Whether a process with this id runs; a process this user may not signal still runs. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // ESRCH: no such process. EPERM: it runs under another user.
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** The JSON value of a file, or undefined when it is gone or not JSON (an exit handler's write cut short). */
async function readJson(path: string): Promise<unknown> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    // Another Host collected the same file first.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
  try {
    return JSON.parse(text)
  } catch (_error) {
    // A cut-short file names nothing; it is removed like a collected one.
    return undefined
  }
}

function fileTime(name: string): number | undefined {
  const match = EXIT_FILE.exec(name)
  if (match === null) return undefined
  const [, date, hours, minutes, seconds, millis] = match
  return Date.parse(`${date}T${hours}:${minutes}:${seconds}.${millis}Z`)
}

/**
 * Turn the running files of processes that no longer run into exit traces, then delete exit traces and fatal reports
 * beyond `maxFiles` or older than `maxAgeDays`. Running files of live processes, including other Hosts sharing the
 * folder, are left alone.
 * @param folder - The exit trace folder.
 * @param options - Retention bounds.
 * @param now - Current time in milliseconds.
 * @returns The exit traces written, with their file names.
 */
export async function collectExitTraces(folder: string, options: Pick<ExitTraceOptions, 'maxFiles' | 'maxAgeDays'>,
  now: number): Promise<{ file: string; trace: ExitTrace }[]> {
  let names: string[]
  try {
    names = await readdir(folder)
  } catch (error) {
    // A folder that does not exist yet holds nothing to collect.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  const written: { file: string; trace: ExitTrace }[] = []
  for (const name of names) {
    const pid = Number(RUNNING_FILE.exec(name)?.[1] ?? Number.NaN)
    if (!Number.isInteger(pid) || pid === process.pid || alive(pid)) continue
    const path = join(folder, name)
    const parsed = runningSchema.safeParse(await readJson(path))
    if (parsed.success) {
      const record = parsed.data
      const fatal = `fatal-p${record.pid}.json`
      const trace: ExitTrace = { version: EXIT_TRACE_VERSION, kind: 'exit', pid: record.pid, startedAt: record.startedAt,
        lastSeenAt: record.sampledAt, ...record.exitCode === undefined ? {} : { exitCode: record.exitCode },
        memory: record.memory, running: record.running, ...names.includes(fatal) ? { fatalReport: fatal } : {} }
      const file = `${record.sampledAt.replace(/[:.]/gu, '-')}-exit-p${record.pid}.json`
      await writeFileAtomic(join(folder, file), `${JSON.stringify(trace, null, 2)}\n`, { mode: 0o600, dirMode: 0o700 })
      written.push({ file, trace })
    }
    await rm(path, { force: true })
  }
  const kept = (await readdir(folder)).sort().reverse()
  const oldest = now - options.maxAgeDays * DAY_MS
  const exits = kept.map(name => ({ name, time: fileTime(name) }))
    .filter((entry): entry is { name: string; time: number } => entry.time !== undefined)
  const stale = exits.filter((entry, index) => index >= options.maxFiles || entry.time < oldest).map(entry => entry.name)
  // A fatal report outlives no exit trace that names it.
  const named = new Set(exits.filter(entry => !stale.includes(entry.name)).map(entry => `fatal-p${/-exit-p(\d+)\.json$/u.exec(entry.name)?.[1]}.json`))
  for (const name of kept) {
    const pid = FATAL_FILE.exec(name)?.[1]
    if (pid !== undefined && !named.has(name) && Number(pid) !== process.pid && !alive(Number(pid))) stale.push(name)
  }
  await Promise.all(stale.map(async (name) => { await rm(join(folder, name), { force: true }) }))
  return written
}

function describe(entry: { file: string; trace: ExitTrace }): string {
  const { trace } = entry
  const calls = trace.running.length === 0 ? 'no tool call was running'
    : `running tool calls: ${trace.running.map(call => call.name).join(', ')}`
  const gib = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GB`
  return `Muse's previous run (process ${trace.pid}) ended without a clean shutdown after ${trace.lastSeenAt}`
    + `${trace.exitCode === undefined ? '' : ` with exit code ${trace.exitCode}`}; ${calls}; JavaScript memory `
    + `${gib(trace.memory.heapUsed)} of ${gib(trace.memory.heapLimit)}, buffers ${gib(trace.memory.arrayBuffers)}, `
    + `resident ${gib(trace.memory.rss)} of ${gib(trace.memory.total)}`
    + `${trace.fatalReport === undefined ? '' : `; fatal error report ${trace.fatalReport}`}. Trace: ${entry.file}`
}

/**
 * Collect the exit traces of earlier processes, then keep this process's running file and fatal error report. Every
 * registration belongs to `ctx`; disposing it stops the sampling, restores the earlier diagnostic report settings and
 * removes the running file.
 * @param ctx - Host context; `session/event` and `session/disposed` feed the running calls.
 * @param options - Folder, sampling and retention.
 */
export async function mountExitTrace(ctx: Context, options: ExitTraceOptions): Promise<void> {
  const memory = options.memory ?? readExitTraceMemory
  const running = new Map<string, Map<string, ExitTraceCall>>()
  // Earlier traces are diagnostics: a folder that cannot be read or written leaves them for the next start.
  const collected = await collectExitTraces(options.folder, options, Date.now()).catch((cause: unknown) => {
    ctx.logger.warn('muse exit trace: earlier exit traces could not be collected', cause)
    return []
  })
  for (const entry of collected) ctx.logger.warn(describe(entry))

  const file = join(options.folder, `running-p${process.pid}.json`)
  const startedAt = new Date().toISOString()
  let secrets: readonly string[] = options.secrets === undefined ? [] : await options.secrets()
  const record = (exitCode?: number): RunningFile => ({ version: EXIT_TRACE_VERSION, pid: process.pid, startedAt,
    sampledAt: new Date().toISOString(), ...exitCode === undefined ? {} : { exitCode }, memory: memory(),
    running: [...running.values()].flatMap(calls => [...calls.values()])
      .map(call => ({ ...call, arguments: maskSecrets(call.arguments, secrets) })) })

  ctx.on('session/event', (session, event) => {
    const sessionId = String(session.id)
    if (event.type === 'tool/call') {
      const calls = running.get(sessionId) ?? new Map<string, ExitTraceCall>()
      calls.set(event.data.callId, { sessionId, callId: event.data.callId, name: event.data.name,
        arguments: options.summarize(event.data.arguments, options.argumentChars), calledAt: new Date(event.time).toISOString() })
      running.set(sessionId, calls)
    } else if (event.type === 'tool/result') {
      running.get(sessionId)?.delete(event.data.message.toolCallId)
    }
  })
  ctx.on('session/disposed', (session) => { running.delete(String(session.id)) })

  let writing: Promise<void> | undefined
  const sample = () => {
    if (writing !== undefined) return
    writing = (async () => {
      if (options.secrets !== undefined) secrets = await options.secrets()
      await writeFileAtomic(file, `${JSON.stringify(record())}\n`, { mode: 0o600, dirMode: 0o700 })
    })().catch((cause: unknown) => { ctx.logger.warn('muse exit trace: the running file could not be written', cause) })
      .finally(() => { writing = undefined })
  }
  sample()
  await writing

  ctx.effect(() => {
    const timer = setInterval(sample, options.sampleMs)
    timer.unref()
    // An exit the process sees itself: a clean one removes the running file, any other keeps it with its exit code.
    const onExit = (code: number) => {
      try {
        if (code === 0) rmSync(file, { force: true })
        else writeFileSync(file, `${JSON.stringify(record(code))}\n`, { mode: 0o600 })
      } catch (_error) {
        // Nothing can report this failure while the process exits; the last sampled file stays.
      }
    }
    process.on('exit', onExit)
    const report = process.report
    // `excludeNetwork` exists since Node 22 but is missing from the Node typings.
    const networkBefore: unknown = Reflect.get(report, 'excludeNetwork')
    const before = { directory: report.directory, filename: report.filename, reportOnFatalError: report.reportOnFatalError,
      excludeEnv: report.excludeEnv, excludeNetwork: networkBefore }
    Object.assign(report, { directory: options.folder, filename: `fatal-p${process.pid}.json`, reportOnFatalError: true,
      excludeEnv: true, excludeNetwork: true })
    return async () => {
      clearInterval(timer)
      process.off('exit', onExit)
      Object.assign(report, before)
      await writing
      await rm(file, { force: true })
    }
  }, 'muse exit trace: sample running calls, keep the fatal error report, remove the running file on disposal')
}
