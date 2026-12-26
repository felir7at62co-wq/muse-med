/** Project one Muse run into a human answer, one JSON result or a stream of public events. */
import { stripVTControlCharacters } from 'node:util'

type Sink = Pick<NodeJS.WriteStream, 'write'>
type Tool = { name: string; status: 'started' | 'completed' | 'error' | 'unknown' }
type Failure = { code: string; message: string }

/** Output for one invocation, including errors that occur before a Session opens. */
export interface MuseOutput {
  /** Accept one projected Session event. Only public fields are forwarded. */
  onEvent(event: unknown): void
  /** Supply the driver's safe, user-facing diagnostic before its error event. */
  onDiagnostic(message: string): void
  /** Seal the output after driver and host teardown and return the effective exit code. */
  finish(code: number): number
  /** Seal a failed invocation with a safe diagnostic and return a nonzero exit code. */
  fail(code: string, message: string, status: number): number
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object'
}

function printable(text: string): string {
  return stripVTControlCharacters(text).replaceAll(/[^\P{Cc}\t\n]/gu, '')
}

function label(value: unknown): string | undefined {
  return typeof value === 'string' ? printable(value).replaceAll(/[\n\t]/gu, ' ') || undefined : undefined
}

/**
 * Buffer the terminal event until the host settles. A failed teardown must not follow a successful JSON result.
 * @param format - Output selected for the current invocation.
 * @param stdout - Destination for the final answer or machine-readable output.
 * @param stderr - Destination for human diagnostics in text mode.
 * @returns Event callbacks and idempotent completion methods for one invocation.
 */
export function createMuseOutput(format: 'text' | 'json' | 'jsonl', stdout: Sink, stderr: Sink): MuseOutput {
  let sessionId: string | undefined
  let preset: string | undefined
  let provider: string | undefined
  let model: string | undefined
  let answer: string | undefined
  let diagnostic = ''
  let failure: Failure | undefined
  let exitCode: number | undefined
  const tools: Tool[] = []
  const pending = new Map<string, Tool>()
  const write = (data: object): void => { stdout.write(JSON.stringify(data) + '\n') }
  const stream = (data: object): void => { if (format === 'jsonl') write(data) }
  const reject = (code?: unknown): void => {
    if (failure) return
    failure = {
      code: typeof code === 'string' && /^MUSE_[A-Z0-9_]{1,64}$/u.test(code) ? code : 'MUSE_CLI_UNCONFIRMED',
      message: diagnostic || '无法确认本轮结果。请核对会话和已有文件，任务没有自动重发。',
    }
    stream({ type: 'error', ...failure })
  }

  const onEvent = (event: unknown): void => {
    if (exitCode !== undefined || !record(event)) return
    if (event.type === 'session' || event.type === 'final') {
      const id = label(event.sessionId)
      if (id && sessionId && sessionId !== id) { reject('MUSE_CLI_SESSION'); return }
      sessionId ??= id
    }
    switch (event.type) {
      case 'session':
        preset = label(event.preset)
        provider = label(event.provider)
        model = label(event.model)
        stream({ type: 'session', sessionId, cwd: label(event.cwd), preset, provider, model })
        break
      case 'status':
        if (event.phase === 'turn_start' || event.phase === 'turn_end' || event.phase === 'step_start' || event.phase === 'step_end') {
          stream({ type: 'status', phase: event.phase,
            turn: Number.isSafeInteger(event.turn) ? event.turn : undefined,
            step: Number.isSafeInteger(event.step) ? event.step : undefined })
        }
        break
      case 'text':
        if (typeof event.text === 'string') stream({ type: 'text', text: event.text })
        break
      case 'tool_call': {
        const callId = label(event.callId)
        const tool: Tool = { name: label(event.tool) ?? 'unknown', status: 'started' }
        tools.push(tool)
        if (callId) pending.set(callId, tool)
        stream({ type: 'tool_call', callId, tool: tool.name })
        break
      }
      case 'tool_result': {
        const callId = label(event.callId)
        const tool = callId ? pending.get(callId) : undefined
        const status = event.status === 'completed' || event.status === 'error' ? event.status : 'unknown'
        if (tool) tool.status = status
        else tools.push({ name: label(event.tool) ?? 'unknown', status })
        if (callId) pending.delete(callId)
        stream({ type: 'tool_result', callId, status })
        break
      }
      case 'error':
        // A raw error can carry arguments, provider bodies or stack traces. Use the separate safe diagnostic.
        reject(event.code)
        break
      case 'final': {
        const reason = record(event.reason) ? event.reason : undefined
        if (reason?.kind === 'completed' && typeof event.text === 'string' && answer === undefined) answer = event.text
        else reject(record(reason?.error) ? reason.error.code : undefined)
        break
      }
      default:
        // A new event type is private until explicitly projected.
        break
    }
  }

  const finish = (code: number): number => {
    if (exitCode !== undefined) return exitCode
    if (code !== 0 || answer === undefined) reject(code === 130 ? 'MUSE_CLI_CANCELLED' : undefined)
    exitCode = failure ? code || 1 : 0
    const ok = !failure
    const text = ok ? answer ?? '' : ''
    if (format === 'json') {
      write({ ok, sessionId, preset, provider, model, text, tools, error: failure })
    } else if (format === 'jsonl') {
      const reason = failure ? { kind: 'error', error: failure } : { kind: 'completed' }
      write({ type: 'final', ok, sessionId, reason, text })
    } else {
      if (ok) stdout.write(printable(text) + '\n')
      if (sessionId) stderr.write('会话 ' + sessionId + '\n')
      if (failure) {
        for (const tool of tools) stderr.write(`工具 ${tool.name}  ${tool.status}\n`)
        stderr.write(failure.message + '\n')
      }
    }
    return exitCode
  }
  return {
    onEvent,
    onDiagnostic(message) {
      if (exitCode === undefined) diagnostic = printable(message).trim()
    },
    finish,
    fail(code, message, status) {
      if (exitCode !== undefined) return exitCode
      diagnostic = printable(message).trim()
      reject(code)
      return finish(status)
    },
  }
}
