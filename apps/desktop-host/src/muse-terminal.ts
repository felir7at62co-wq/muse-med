/** Interactive Muse prompt. The injected driver owns execution, Session storage and approvals. */
import { createInterface, type Interface } from 'node:readline'
import { stripVTControlCharacters } from 'node:util'

/** One user submission. The driver settles only after the run and all cancellation work have ended. */
export interface MuseTerminalTurn {
  /** User text, with local commands already handled. */
  readonly task: string
  /** Resume this exact Session, or create a new one when omitted. */
  readonly sessionId?: string | undefined
  /** Omit to retain a resumed Session's model or use the profile default for a new Session. */
  readonly model?: string | undefined
  /** Cancels only this submission. */
  readonly signal: AbortSignal
  /** Deliver each parsed DSH JSON event in order. */
  readonly onEvent: (event: unknown) => void
  /** Deliver a user-facing message safe to print, never unfiltered process logs. */
  readonly onDiagnostic: (safeMessage: string) => void
}

/** Terminal defaults and the same task driver used for one-shot runs. */
export interface MuseTerminalOptions {
  /** Working directory used by the driver. Defaults to the current directory. */
  readonly cwd?: string | undefined
  /** Select a Session to resume on the first submission. By default start a new one. */
  readonly sessionId?: string | undefined
  /** Override the initial model. Without an override a resumed Session keeps its selection. */
  readonly model?: string | undefined
  /** End the entire prompt and cancel an active turn, independently of the keyboard's Ctrl+C. */
  readonly signal?: AbortSignal | undefined
  /** Interactive keyboard, defaulting to stdin. */
  readonly input?: (NodeJS.ReadableStream & { readonly isTTY?: boolean }) | undefined
  /** Interactive display, defaulting to stdout. */
  readonly output?: (NodeJS.WritableStream & { readonly isTTY?: boolean }) | undefined
  /** Usage diagnostics outside a terminal, defaulting to stderr. */
  readonly error?: NodeJS.WritableStream | undefined
  /** Run once, forwarding projected events and returning the driver's exit code. */
  readonly turn: (request: MuseTerminalTurn) => Promise<number>
}

/** Keep model and workspace text from changing terminal modes, titles or cursor position. */
function printable(value: string): string {
  return stripVTControlCharacters(value).replaceAll(/\p{Cc}/gu, char => char === '\n' || char === '\t' ? char : '')
}

const help = [
  '  /new             新建会话',
  '  /resume <ID>     继续指定会话',
  '  /model [模型]    查看或指定模型',
  '  /model default   取消指定，已有会话沿用会话模型，新会话使用默认模型',
  '  /status          查看工作区、会话和模型选项',
  '  /help            查看命令',
  '  /exit            退出终端',
  '',
  '  Ctrl+C 停止本轮并清空输入，空行按 Ctrl+D 退出。用 // 发送以 / 开头的内容。',
  '  退出后用 muse --help 查看所有命令，或用 muse run "任务" 执行单次任务。',
  '  终端不会自动批准工具请求。需要桌面确认的操作请在 Muse 客户端处理。',
].join('\n')

/**
 * Start a multi-turn session on a terminal. Ctrl+C aborts an active run without submitting again.
 * Closing the terminal awaits the driver, including any cancellation it must perform.
 * @param options - Terminal streams, initial selection and turn driver.
 * @returns Zero on normal exit, 130 on external cancellation, two for non-interactive use, or one on a terminal failure.
 */
export async function runMuseTerminal(options: MuseTerminalOptions): Promise<number> {
  if (options.signal?.aborted) return 130
  const { input = process.stdin, output = process.stdout, error = process.stderr, cwd = process.cwd() } = options
  if (!input.isTTY || !output.isTTY) {
    error.write('交互模式需要终端。请用 muse run "任务" 或 muse run --help。\n')
    return 2
  }
  let { sessionId, model } = options
  let confirmed = false
  const lifecycle = { closed: false, failed: false }
  const isOpen = (): boolean => !lifecycle.closed
  let active: AbortController | undefined
  let pending: Promise<void> | undefined
  // Node's runtime interface also exposes a buffer reset omitted from the readline types.
  const terminal: Interface & { clearLine?(): void } = createInterface({
    input, output, signal: options.signal, terminal: true, prompt: '› ', removeHistoryDuplicates: true,
  })
  const print = (text: string): void => { output.write(printable(text) + '\n') }
  const status = (): void => {
    print(`  工作区    ${cwd}`)
    print(`  会话      ${sessionId === undefined ? '新会话' : sessionId + (confirmed ? '' : '（下次发送时恢复）')}`)
    print(`  模型选项  ${model ?? (sessionId ? '沿用会话模型' : '使用默认模型')}`)
  }

  const command = (line: string): void => {
    const [name = ''] = line.split(/\s/u, 1)
    const value = line.slice(name.length).trim()
    if (name === '/resume') {
      if (!value || /\s/u.test(value)) { print('请输入 /resume <会话 ID>。'); return }
      sessionId = value
      confirmed = false
    } else if (name === '/model') {
      if (/\s/u.test(value)) { print('请输入一个模型标识，或用 /model default 取消指定。'); return }
      if (value) model = value === 'default' ? undefined : value
    } else if (line === '/new') {
      sessionId = undefined
      confirmed = false
    } else if (line === '/exit') {
      terminal.close()
      return
    } else if (line !== '/status' && line !== '/help') {
      print('命令无法识别。用 /help 查看命令，或用 // 发送以 / 开头的内容。')
      return
    }
    status()
    if (line === '/help') print('\n' + help)
  }

  const submit = async (task: string, controller: AbortController): Promise<void> => {
    const { signal } = controller
    const current = (): boolean => active === controller && isOpen() && !signal.aborted
    let answer = ''
    let message = ''
    let truncated = false
    const result = { final: false, diagnosed: false }
    const onEvent = (event: unknown): void => {
      if (!current() || result.final || !event || typeof event !== 'object' || !('type' in event)) return
      if ((event.type === 'session' || event.type === 'final')
          && 'sessionId' in event && typeof event.sessionId === 'string' && event.sessionId.trim()) {
        if (sessionId !== undefined && sessionId !== event.sessionId) {
          controller.abort()
          print('收到的会话 ID 与所选会话不符，已请求停止。请用 /status 核对会话。')
          return
        }
        sessionId = event.sessionId
        if (!confirmed) print(`  会话  ${sessionId}`)
        confirmed = true
      }
      switch (event.type) {
        case 'status':
          if ('phase' in event && event.phase === 'step_start') {
            message = ''
            truncated = false
          }
          break
        case 'tool_call':
          if ('tool' in event && typeof event.tool === 'string') print(`  · 调用 ${event.tool}`)
          break
        case 'tool_result':
          if ('status' in event && event.status === 'error') print('  · 工具执行失败')
          break
        case 'text':
          // After a cut block, wait for the complete answer so later blocks cannot jump ahead of it.
          if ('truncated' in event && event.truncated === true) truncated = true
          if (!truncated && 'text' in event && typeof event.text === 'string' && event.text) {
            print(event.text)
            message += event.text
            answer = message
          }
          break
        case 'final':
          // DSH repeats the last assistant text in full, even if an earlier event was truncated.
          if (!('text' in event) || typeof event.text !== 'string') return
          if (event.text && event.text !== answer) {
            print(event.text.startsWith(message) ? event.text.slice(message.length) : event.text)
          }
          result.final = true
          break
        default:
          // Reasoning, tool payloads and any future event types stay off the display.
          break
      }
    }
    print('  · 正在处理')
    if (!current()) return
    try {
      const code = await options.turn({
        task, sessionId, model, signal, onEvent,
        onDiagnostic: (text) => {
          if (!current() || !text.trim()) return
          result.diagnosed = true
          print(text)
        },
      })
      if (current() && !result.diagnosed) {
        if (code !== 0) print('本轮未完成。请检查会话状态和已有文件。')
        else if (!result.final) print('未收到本轮结束记录。请核对会话和已有文件。')
      }
    } catch {
      // Driver exceptions can contain private details. Only explicit diagnostics are safe to display.
      if (current() && !result.diagnosed) print('未能确认本轮结果。请核对会话和已有文件，任务没有自动重发。')
    }
  }

  const done = new Promise<void>((resolve) => {
    terminal.once('close', () => {
      lifecycle.closed = true
      active?.abort()
      resolve()
    })
  })
  const fail = (): void => {
    lifecycle.failed = true
    terminal.close()
  }
  terminal.on('error', fail)
  output.on('error', fail)
  terminal.on('SIGINT', () => {
    // Clear type-ahead at any cursor position before the next turn can be submitted.
    if (terminal.line) {
      terminal.write(null, { ctrl: true, name: 'e' })
      terminal.write(null, { ctrl: true, name: 'u' })
      // TERM=dumb ignores editing keys. Never submit the draft or add it to history to clear it.
      if (terminal.line) terminal.clearLine?.()
      if (terminal.line) { fail(); return }
    }
    if (active) {
      if (!active.signal.aborted) {
        active.abort()
        print('  · 已请求停止，请核对已经执行的操作。')
      }
    } else {
      print('')
      terminal.prompt()
    }
  })
  terminal.on('line', (line) => {
    if (!isOpen()) return
    if (active) {
      print('本轮仍在处理，刚才的输入未发送。按 Ctrl+C 可停止本轮。')
      return
    }
    const text = line.trim()
    if (!text || (text.startsWith('/') && !text.startsWith('//'))) {
      if (text) command(text)
      if (isOpen()) terminal.prompt()
      return
    }
    active = new AbortController()
    pending = submit(text.startsWith('//') ? text.slice(1) : line, active).then(() => {
      active = undefined
      if (isOpen()) {
        print('')
        terminal.prompt(true)
      }
    }).catch(fail)
  })
  try {
    print('\n  Muse\n')
    status()
    print('\n  /help 查看命令   Ctrl+C 停止本轮   Ctrl+D 退出\n')
    terminal.prompt()
    await done
    await pending
    if (!lifecycle.failed) print('')
    if (options.signal?.aborted) return 130
    return lifecycle.failed ? 1 : 0
  } finally {
    terminal.close()
    output.off('error', fail)
  }
}
