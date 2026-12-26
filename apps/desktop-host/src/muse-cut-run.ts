/**
 * How the edit card runs ffmpeg and ffprobe. A run stops when its signal fires or its time is up, and it settles only once the
 * process has exited, so a caller that awaits a run, and a plugin that awaits all of its runs, knows that the process is gone and
 * writes nothing more.
 *
 * @module
 */
import { spawn } from 'node:child_process'
import { basename } from 'node:path'
import { HarnessError } from '@deepseek-ai/dsh-llm'

/** Why a run did not finish: the program failed or could not start, it was stopped, it ran too long, or it wrote too much. */
export type MediaRunCode = 'MUSE_CUT_MEDIA_FAILED' | 'MUSE_CUT_MEDIA_STOPPED' | 'MUSE_CUT_MEDIA_TIMEOUT' | 'MUSE_CUT_MEDIA_TOO_LARGE'

/** A run of ffmpeg or ffprobe that did not finish with exit code 0. The process has exited when this is thrown. */
export class MediaRunError extends HarnessError {
  declare readonly code: MediaRunCode

  /**
   * @param message - What went wrong, with the end of the program's messages when it failed.
   * @param code - Why the run did not finish.
   * @param options - The cause: the signal's reason or the spawn error.
   */
  constructor(message: string, code: MediaRunCode, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'MediaRunError'
  }
}

/** What stops a run and how long it may take. */
export interface RunBounds {
  /** A caller may restrict the decoder environment. Omission preserves the process environment. */
  readonly env?: NodeJS.ProcessEnv
  /** Stops the process; the run then rejects with `MUSE_CUT_MEDIA_STOPPED`. A signal that fired already starts nothing. */
  readonly signal?: AbortSignal | undefined
  /** Longest the process may run; past it the process is stopped and the run rejects with `MUSE_CUT_MEDIA_TIMEOUT`. */
  readonly timeoutMs: number
}

/** What one run may use. */
export interface RunLimits extends RunBounds {
  /**
   * Most bytes of standard output kept; past it the process is stopped and the run rejects with `MUSE_CUT_MEDIA_TOO_LARGE`.
   * Standard output is not read when 0 or not given.
   */
  readonly stdoutBytes?: number
}

const minutes = (ms: number): string => (ms >= 60_000 ? `${String(Math.round(ms / 60_000))} 分钟` : `${String(Math.round(ms / 1000))} 秒`)

/**
 * Run a program and wait until its process has exited.
 * @param program - The executable.
 * @param args - Its arguments; no shell reads them.
 * @param limits - The signal that stops it, its time limit and how much of its output to keep.
 * @returns Its standard output, empty when it is not read.
 * @throws {MediaRunError} When it exits with another code than 0, cannot start, is stopped, runs too long or writes too much; the process
 *   has exited by then.
 */
export async function runMedia(program: string, args: readonly string[], limits: RunLimits): Promise<Buffer<ArrayBuffer>> {
  const name = basename(program)
  if (limits.signal?.aborted === true) throw new MediaRunError(`${name} 没有开始：剪辑操作已停止`, 'MUSE_CUT_MEDIA_STOPPED', { cause: limits.signal.reason })
  const keep = limits.stdoutBytes ?? 0
  return await new Promise<Buffer<ArrayBuffer>>((resolve, reject) => {
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(program, [...args], {
        stdio: ['ignore', keep > 0 ? 'pipe' : 'ignore', 'pipe'],
        windowsHide: true,
        ...(limits.env === undefined ? {} : { env: limits.env }),
      })
    } catch (error) {
      reject(new MediaRunError(`${name} 没能运行：${error instanceof Error ? error.message : String(error)}`, 'MUSE_CUT_MEDIA_FAILED', { cause: error }))
      return
    }
    const out: Buffer[] = []
    let size = 0
    let tail = ''
    let failure: MediaRunError | undefined
    const halt = (reason: MediaRunError): void => {
      failure ??= reason
      child.kill('SIGKILL')
    }
    const onAbort = (): void => { halt(new MediaRunError(`${name} 被停下了`, 'MUSE_CUT_MEDIA_STOPPED', { cause: limits.signal?.reason })) }
    const timer = setTimeout(() => { halt(new MediaRunError(`${name} 超过 ${minutes(limits.timeoutMs)}没有做完，已停下`, 'MUSE_CUT_MEDIA_TIMEOUT')) }, limits.timeoutMs)
    limits.signal?.addEventListener('abort', onAbort, { once: true })
    child.stdout?.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > keep) halt(new MediaRunError(`${name} 的输出超过 ${String(keep)} 字节`, 'MUSE_CUT_MEDIA_TOO_LARGE'))
      else out.push(chunk)
    })
    child.stderr?.on('data', (chunk: Buffer) => { tail = (tail + chunk.toString()).slice(-2000) })
    // A process that cannot start, or cannot be killed, reports it here; 'close' still follows once it is gone.
    child.on('error', (error) => { failure ??= new MediaRunError(`${name} 没能运行：${error.message}`, 'MUSE_CUT_MEDIA_FAILED', { cause: error }) })
    child.on('close', (code, signal) => {
      clearTimeout(timer)
      limits.signal?.removeEventListener('abort', onAbort)
      if (failure !== undefined) reject(failure)
      else if (code === 0) resolve(Buffer.concat(out))
      else reject(new MediaRunError(`${name} 退出码 ${code === null ? String(signal) : String(code)}：${tail.split('\n').filter(line => line.trim() !== '').slice(-6).join(' | ')}`, 'MUSE_CUT_MEDIA_FAILED'))
    })
  })
}

/**
 * Whether a failure came from a run that was stopped or ran out of time, after which nothing else should be tried.
 * @param error - What a run threw.
 * @returns True for `MUSE_CUT_MEDIA_STOPPED` and `MUSE_CUT_MEDIA_TIMEOUT`.
 */
export function isStopOrTimeout(error: unknown): boolean {
  return error instanceof MediaRunError && (error.code === 'MUSE_CUT_MEDIA_STOPPED' || error.code === 'MUSE_CUT_MEDIA_TIMEOUT')
}
