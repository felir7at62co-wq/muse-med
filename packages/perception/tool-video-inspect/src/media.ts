/** Bounded media subprocesses in the same execution world as the filesystem. */
import type { Context } from '@deepseek-ai/cordis'
import type { SandboxExecutionPolicy } from '@deepseek-ai/dsh-sandbox'
import { SandboxUnavailableError } from '@deepseek-ai/dsh-sandbox'
import type {} from '@deepseek-ai/dsh-subprocess'
import { activityReporter, reportActivity } from './activity.ts'

/** Byte output and diagnostic text of one completed media operation. */
export interface MediaOutput {
  /** Complete bounded stdout bytes. */
  bytes: Uint8Array
  /** Bounded stderr, containing frame timestamps for extraction. */
  diagnostic: string
}

/**
 * Execute one media command with bounded output and awaited cancellation.
 * @param ctx - Registered subprocess runtime and optional confinement provider.
 * @param argv - Verified executable followed by non-shell arguments.
 * @param policy - Session-derived filesystem execution policy.
 * @param signal - Cancels the owned process range.
 * @param limits - Command duration, byte output and termination bounds.
 * @returns Complete stdout and bounded diagnostics from a successful command.
 */
export async function runMedia(ctx: Context, argv: readonly string[], policy: SandboxExecutionPolicy, signal: AbortSignal | undefined,
  limits: { timeoutMs: number; maxBytes: number; graceMs: number; maxDiagnosticBytes?: number; stdin?: string }): Promise<MediaOutput> {
  const controller = new AbortController()
  const timer = setTimeout(() => { controller.abort(new Error('Video inspection command timed out')) }, limits.timeoutMs)
  const operation = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal
  let child: ReturnType<Context['subprocess']['spawn']> | undefined
  try {
    operation.throwIfAborted()
    reportActivity()
    const command = await confinedCommand(ctx, argv, policy, operation)
    child = ctx.subprocess.spawn({ argv: command, cwd: policy.workspaceRoot, graceMs: limits.graceMs, signal: operation,
      stdio: { stdin: limits.stdin === undefined ? 'ignore' : { data: limits.stdin }, stdout: 'pipe',
        stderr: { maxBytes: limits.maxDiagnosticBytes ?? 32_768 } },
    })
    // Attach rejection handling before reading stdout; a spawn failure can settle first.
    const done = child.done.then(outcome => ({ outcome }), (error: unknown) => ({ error }))
    const chunks: Uint8Array[] = []
    let length = 0
    if (!child.stdout) throw new Error('Video subprocess did not provide an output stream')
    for await (const chunk of child.stdout) {
      if (!Buffer.isBuffer(chunk)) throw new Error('Video subprocess returned non-binary bytes')
      length += chunk.byteLength
      if (length > limits.maxBytes) throw new Error('Video inspection output exceeds its byte limit')
      chunks.push(chunk)
      reportActivity()
    }
    const result = await done
    reportActivity()
    operation.throwIfAborted()
    if ('error' in result) throw result.error
    const diagnostic = child.collected.stderr?.readFrom(0).text ?? ''
    if (result.outcome.exitCode !== 0) throw new Error(`Video media command failed (exit ${String(result.outcome.exitCode)}): ${diagnostic.slice(-2000)}`)
    return { bytes: Buffer.concat(chunks, length), diagnostic }
  } finally {
    clearTimeout(timer)
    if (child) {
      child.terminate()
      await child.waitForExit()
    }
  }
}

/**
 * The argv to spawn: the command itself under full access, otherwise the command the sandbox confines.
 * @throws SandboxUnavailableError when confinement is required and no sandbox is registered.
 */
async function confinedCommand(ctx: Context, argv: readonly string[], policy: SandboxExecutionPolicy,
  signal: AbortSignal): Promise<readonly string[]> {
  if (policy.mode === 'danger-full-access') return argv
  const sandbox = ctx.get('sandbox')
  if (!sandbox) throw new SandboxUnavailableError(policy.mode)
  return (await sandbox.confine(argv, { ...policy, mode: policy.mode }, signal)).argv
}

function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error(String(signal.reason))
}

/** A long-lived media helper that answers each JSON request line with one JSON response line. */
export interface MediaWorker {
  /**
   * Send one request line and wait for its one response line; a failed request ends the helper.
   * @param line - Request JSON without a line break.
   * @param limits - Deadline for this response and the most response bytes accepted.
   * @returns Response bytes without the line break.
   */
  request(line: string, limits: { timeoutMs: number; maxBytes: number }): Promise<Uint8Array>
  /** Close stdin, allow the helper its grace period to exit, then terminate and await its managed range. */
  close(): Promise<void>
}

/**
 * Start a media helper that stays alive across requests, with the confinement and cancellation of one command.
 * @param ctx - Registered subprocess runtime and optional confinement provider.
 * @param argv - Verified executable followed by non-shell arguments; the helper reads request lines from stdin.
 * @param policy - Session-derived filesystem execution policy.
 * @param signal - Ends the helper and its managed range.
 * @param limits - Termination grace and retained diagnostic bytes.
 * @returns A helper that serves requests one at a time until closed.
 */
export async function openMediaWorker(ctx: Context, argv: readonly string[], policy: SandboxExecutionPolicy,
  signal: AbortSignal | undefined, limits: { graceMs: number; maxDiagnosticBytes?: number }): Promise<MediaWorker> {
  const controller = new AbortController()
  const operation = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal
  operation.throwIfAborted()
  const command = await confinedCommand(ctx, argv, policy, operation)
  const child = ctx.subprocess.spawn({ argv: command, cwd: policy.workspaceRoot, graceMs: limits.graceMs, signal: operation,
    stdio: { stdin: 'pipe', stdout: 'pipe', stderr: { maxBytes: limits.maxDiagnosticBytes ?? 32_768 } } })
  // Attach rejection handling before reading stdout; a spawn failure can settle first.
  const done = child.done.then(outcome => ({ outcome }), (error: unknown) => ({ error }))
  const { stdin, stdout } = child
  const stop = (reason: Error) => { controller.abort(reason); child.terminate() }
  if (!stdin || !stdout) {
    stop(new Error('Video media worker did not provide its streams'))
    await child.waitForExit()
    throw new Error('Video media worker did not provide its streams')
  }
  let chunks: Buffer[] = [], size = 0, lineReady = false, ended = false, maxBytes = 0
  let failure: Error | undefined
  const listeners = new Set<() => void>()
  const wake = () => { for (const listener of [...listeners]) listener() }
  const report = activityReporter()
  stdout.on('data', (chunk: unknown) => {
    report()
    if (!Buffer.isBuffer(chunk)) failure ??= new Error('Video subprocess returned non-binary bytes')
    else {
      chunks.push(chunk)
      size += chunk.byteLength
      lineReady ||= chunk.includes(0x0a)
      if (!lineReady && size > maxBytes) failure ??= new Error('Video inspection output exceeds its byte limit')
    }
    wake()
  })
  stdout.once('close', () => { ended = true; wake() })
  // A write to an exited helper reports EPIPE here; the pending request then fails on the exit facts.
  stdin.on('error', (error: Error) => { failure ??= error; wake() })
  const until = (cancel: AbortSignal) => new Promise<void>((resolve, reject) => {
    const settle = () => { listeners.delete(settle); cancel.removeEventListener('abort', onAbort); resolve() }
    const onAbort = () => { listeners.delete(settle); reject(abortError(cancel)) }
    listeners.add(settle)
    cancel.addEventListener('abort', onAbort, { once: true })
  })
  const send = (line: string, cancel: AbortSignal) => new Promise<void>((resolve, reject) => {
    const onAbort = () => { reject(abortError(cancel)) }
    cancel.addEventListener('abort', onAbort, { once: true })
    stdin.write(`${line}\n`, (error) => {
      cancel.removeEventListener('abort', onAbort)
      if (error) reject(error)
      else resolve()
    })
  })
  const receive = async (cancel: AbortSignal): Promise<Uint8Array> => {
    while (!lineReady && !ended && failure === undefined) await until(cancel)
    if (failure !== undefined) throw failure
    if (!lineReady) {
      const result = await done
      if ('error' in result) throw result.error
      throw new Error(`Video media worker exited (exit ${String(result.outcome.exitCode)}) before answering: `
        + (child.collected.stderr?.readFrom(0).text ?? '').slice(-2000))
    }
    const joined = Buffer.concat(chunks, size), end = joined.indexOf(0x0a), rest = joined.subarray(end + 1)
    if (end > maxBytes) throw new Error('Video inspection output exceeds its byte limit')
    chunks = rest.byteLength === 0 ? [] : [rest]
    size = rest.byteLength
    lineReady = rest.includes(0x0a)
    return joined.subarray(0, end)
  }
  return {
    async request(line, limits) {
      const deadline = new AbortController()
      const timer = setTimeout(() => { deadline.abort(new Error('Video inspection command timed out')) }, limits.timeoutMs)
      const cancel = AbortSignal.any([operation, deadline.signal])
      maxBytes = limits.maxBytes
      report()
      try {
        cancel.throwIfAborted()
        await send(line, cancel)
        return await receive(cancel)
      } catch (error) {
        stop(error instanceof Error ? error : new Error(String(error)))
        throw error
      } finally { clearTimeout(timer) }
    },
    async close() {
      const grace = Promise.withResolvers<void>()
      const timer = setTimeout(grace.resolve, limits.graceMs)
      try {
        stdin.end()
        await Promise.race([done, grace.promise])
      } finally {
        clearTimeout(timer)
        child.terminate()
        await child.waitForExit()
      }
    },
  }
}

/** Probe a verified local media path within the calling session's subprocess limits.
 * @param ctx - Same-world subprocess and confinement services.
 * @param executable - Configured FFprobe executable name or path.
 * @param source - Filesystem-owned local process path.
 * @param policy - Calling session's execution policy.
 * @param signal - Cancels executable resolution and probing.
 * @param limits - Deployment timeout and termination grace period.
 * @param durationBasis - Container duration by default; video uses a known zero-origin video stream when available.
 * @returns Validated source metadata without inferred visual observations.
 */
export async function probeVideo(ctx: Context, executable: string, source: string, policy: SandboxExecutionPolicy,
  signal: AbortSignal, limits: { timeoutMs: number; graceMs: number }, durationBasis: 'container' | 'video' = 'container'): Promise<VideoMetadata> {
  const ffprobe = await ctx.subprocess.resolveExecutable(executable, undefined, signal)
  const probe = await runMedia(ctx, [ffprobe, '-v', 'error', '-protocol_whitelist', 'file,pipe', '-show_entries',
    'format=duration,start_time:stream=index,codec_type,codec_name,width,height,duration,start_time', '-of', 'json', source], policy, signal,
  { ...limits, maxBytes: 128 * 1024 })
  return parseVideoMetadata(probe.bytes, durationBasis)
}

/** Probed source facts; no observations of actions or speech are inferred. */
export interface VideoMetadata {
  /** Container duration unless explicitly selecting a known zero-origin video stream. */
  duration_seconds: number
  width: number
  height: number
  video_codec: string
  has_audio: boolean
}

function probeNumber(value: unknown): number | undefined {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return undefined
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

/**
 * Validate an FFprobe JSON report before accepting source metadata.
 * @param bytes - Complete bounded FFprobe stdout.
 * @param durationBasis - Container by default; video falls back when stream duration or zero-origin timestamps are unavailable.
 * @returns Duration, encoded dimensions, codec and audio-track presence.
 */
export function parseVideoMetadata(bytes: Uint8Array, durationBasis: 'container' | 'video' = 'container'): VideoMetadata {
  const raw: unknown = JSON.parse(Buffer.from(bytes).toString('utf8'))
  if (!raw || typeof raw !== 'object' || !('streams' in raw) || !Array.isArray(raw.streams) || !('format' in raw)
    || !raw.format || typeof raw.format !== 'object' || !('duration' in raw.format)) throw new Error('Media probe did not return video metadata')
  let duration = Number(raw.format.duration)
  const streams: readonly unknown[] = raw.streams
  const stream = streams.find(row => row && typeof row === 'object' && 'codec_type' in row && row.codec_type === 'video')
  if (!stream || typeof stream !== 'object' || !('width' in stream) || !('height' in stream) || !('codec_name' in stream)) throw new Error('Input has no decodable video track')
  const width = Number(stream.width), height = Number(stream.height)
  if (!Number.isFinite(duration) || duration <= 0 || !Number.isSafeInteger(width) || width <= 0
    || !Number.isSafeInteger(height) || height <= 0
    || typeof stream.codec_name !== 'string') throw new Error('Video metadata is invalid')
  if (durationBasis === 'video' && 'start_time' in raw.format && probeNumber(raw.format.start_time) === 0
    && 'start_time' in stream && probeNumber(stream.start_time) === 0 && 'duration' in stream) {
    const videoDuration = probeNumber(stream.duration)
    if (videoDuration !== undefined && videoDuration > 0) duration = videoDuration
  }
  return { duration_seconds: duration, width, height, video_codec: stream.codec_name,
    has_audio: streams.some(row => Boolean(row && typeof row === 'object' && 'codec_type' in row && row.codec_type === 'audio')) }
}
