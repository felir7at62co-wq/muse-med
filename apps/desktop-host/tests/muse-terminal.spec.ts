/** Exercise real Node readline controls with a local keyboard and a deterministic turn driver. */
import { getEventListeners } from 'node:events'
import { PassThrough } from 'node:stream'
import { setImmediate } from 'node:timers/promises'
import { stripVTControlCharacters } from 'node:util'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { runMuseTerminal, type MuseTerminalOptions, type MuseTerminalTurn } from '../src/muse-terminal.ts'

class Keyboard extends PassThrough {
  isTTY = true
  raw = false
  setRawMode(value: boolean): this {
    this.raw = value
    return this
  }
}

function display() {
  const output = Object.assign(new PassThrough(), { isTTY: true, columns: 100 })
  let transcript = ''
  output.on('data', (chunk: Buffer) => { transcript += chunk.toString() })
  return { output, read: () => stripVTControlCharacters(transcript).replaceAll('\r', ''), raw: () => transcript }
}

function start(turn: MuseTerminalOptions['turn'], defaults: Pick<MuseTerminalOptions, 'model' | 'sessionId' | 'signal'> = {}) {
  const input = new Keyboard()
  const screen = display()
  const done = runMuseTerminal({ cwd: '/作品/雾港', ...defaults, input, output: screen.output, turn })
  // Let the driver finish, including promise continuations that unlock the next prompt.
  const send = async (line: string): Promise<void> => {
    input.write(line + '\r')
    await setImmediate()
  }
  return { ...screen, input, done, send }
}

describe('Muse interactive terminal', () => {
  it.each(['input', 'output'])('refuses a pipe on %s without consuming input or starting a run', async (side) => {
    const input = new Keyboard()
    const { output, read } = display()
    const error = display()
    const turn = vi.fn<MuseTerminalOptions['turn']>()
    if (side === 'input') input.isTTY = false
    else output.isTTY = false
    input.write('piped task\n')
    expect(await runMuseTerminal({ input, output, error: error.output, turn })).toBe(2)
    expect(read()).toBe('')
    expect(error.read()).toContain('muse run')
    expect(input.readableLength).toBeGreaterThan(0)
    expect(turn).not.toHaveBeenCalled()
  })

  it('keeps model and Session selections local until the next message, including after a reset', async () => {
    const requests: MuseTerminalTurn[] = []
    const ui = start(async (request) => {
      requests.push(request)
      request.onEvent({ type: 'session', sessionId: request.sessionId ?? 'new-session' })
      request.onEvent({ type: 'final', text: '本轮结束' })
      return 0
    }, { sessionId: 'selected', model: 'preset' })
    expect(ui.input.raw).toBe(true)
    await ui.send('/help')
    expect(ui.read()).toContain('工作区    /作品/雾港\n  会话      selected（下次发送时恢复）\n  模型选项  preset')
    expect(ui.read()).toContain('终端不会自动批准工具请求')
    expect(ui.read()).toContain('muse --help')
    await ui.send('第一句')
    await ui.send('/status')
    expect(ui.read()).toContain('会话      selected\n')
    await ui.send('/new')
    await ui.send('/model')
    await ui.send('/model local-model')
    await ui.send('第二句')
    await ui.send('  保留缩进')
    await ui.send('/resume saved')
    await ui.send('/model default')
    for (const line of ['', '/unknown', '/model two words', '/resume', '/resume two words']) await ui.send(line)
    await ui.send('//help')
    await ui.send('/exit')
    expect(await ui.done).toBe(0)
    expect(ui.input.raw).toBe(false)
    expect(requests.map(({ task, sessionId, model }) => [task, sessionId, model])).toEqual([
      ['第一句', 'selected', 'preset'],
      ['第二句', undefined, 'local-model'],
      ['  保留缩进', 'new-session', 'local-model'],
      ['/help', 'saved', undefined],
    ])
    expect(ui.read()).toContain('命令无法识别')
    expect(ui.read()).toContain('请输入一个模型标识')
    expect(ui.read()).toContain('请输入 /resume')
  })

  it('clears only the override with /model default and describes the native resumed selection', async () => {
    const turn = vi.fn<MuseTerminalOptions['turn']>(async ({ onEvent }) => {
      onEvent({ type: 'final', text: '完成' })
      return 0
    })
    const ui = start(turn, { sessionId: 'saved', model: 'override' })
    await ui.send('/help')
    expect(ui.read()).toContain('已有会话沿用会话模型，新会话使用默认模型')
    await ui.send('/model default')
    expect(ui.read()).toContain('会话      saved（下次发送时恢复）\n  模型选项  沿用会话模型')
    await ui.send('继续')
    await ui.send('/new')
    expect(ui.read()).toContain('会话      新会话\n  模型选项  使用默认模型')
    await ui.send('开始')
    await ui.send('/exit')
    expect(await ui.done).toBe(0)
    expect(turn.mock.calls.map(([request]) => [request.sessionId, request.model])).toEqual([['saved', undefined], [undefined, undefined]])
  })

  it('prints only visible committed events and reconstructs the final answer once after a cut block', async () => {
    const ui = start(async ({ onEvent }) => {
      onEvent(null)
      onEvent({ type: 'thinking', text: 'hidden reasoning' })
      onEvent({ type: 'text', text: '开始检查' })
      onEvent({ type: 'tool_call', tool: 'read_file', input: 'hidden arguments' })
      onEvent({ type: 'tool_result', status: 'error', result: 'hidden details' })
      onEvent({ type: 'status', phase: 'step_start' })
      onEvent({ type: 'text', text: '结果如下' })
      onEvent({ type: 'text', text: '正文', truncated: true })
      onEvent({ type: 'text', text: '尾段' })
      onEvent({ type: 'final', text: '结果如下正文全文\x1b[31m尾段\x1b[0m\x07' })
      onEvent({ type: 'text', text: 'hidden late event' })
      return 0
    })
    await ui.send('检查文件')
    await ui.send('/exit')
    expect(await ui.done).toBe(0)
    expect(ui.read()).toContain('开始检查\n  · 调用 read_file\n  · 工具执行失败\n结果如下\n正文全文尾段\n')
    expect(ui.read().match(/结果如下|尾段/gu)).toEqual(['结果如下', '尾段'])
    expect(ui.raw()).not.toMatch(/hidden|\x1b\[31m|\x07/u)
  })

  it('recovers from errors without leaking driver details, retrying or adopting a different Session', async () => {
    const requests: MuseTerminalTurn[] = []
    const ui = start(async (request) => {
      requests.push(request)
      if (request.task === '错误') throw new Error('hidden details')
      if (request.task === '拒绝') {
        request.onDiagnostic('请先登录')
        return 1
      }
      if (request.task === '缺失') { request.onEvent({ type: 'final' }); return 0 }
      if (request.task === '失败') return 1
      if (request.task === '切换') {
        request.onEvent({ type: 'session', sessionId: 'different' })
        request.onEvent({ type: 'text', text: 'hidden other session' })
        return 1
      }
      request.onEvent({ type: 'text', text: '已恢复' })
      request.onEvent({ type: 'final', text: '已恢复' })
      return 0
    }, { sessionId: 'original' })
    const tasks = ['错误', '拒绝', '缺失', '失败', '切换', '继续']
    for (const task of tasks) await ui.send(task)
    ui.input.write('\x04')
    expect(await ui.done).toBe(0)
    expect(requests.map(request => request.task)).toEqual(tasks)
    expect(requests.every(request => request.sessionId === 'original')).toBe(true)
    expect(requests[4]?.signal.aborted).toBe(true)
    expect(ui.read()).not.toContain('hidden')
    for (const message of ['任务没有自动重发', '请先登录', '未收到本轮结束记录', '本轮未完成', '会话 ID 与所选会话不符']) {
      expect(ui.read()).toContain(message)
    }
    expect(ui.read().match(/已恢复/gu)).toHaveLength(1)
  })

  it.each(['dumb', 'xterm'])('cancels one task, ignores input until cleanup, then accepts a new task with a fresh signal (TERM=%s)', async (term) => {
    vi.stubEnv('TERM', term)
    onTestFinished(() => { vi.unstubAllEnvs() })
    const cleanup = Promise.withResolvers<number>()
    const outer = new AbortController()
    const requests: MuseTerminalTurn[] = []
    const ui = start(async (request) => {
      requests.push(request)
      if (requests.length === 1) return cleanup.promise
      request.onEvent({ type: 'final', text: '下一轮完成' })
      return 0
    }, { signal: outer.signal })
    ui.input.write('清掉我\x03')
    await ui.send('长任务')
    ui.input.write('\x03\x03')
    await ui.send('取消未完成')
    expect(requests).toHaveLength(1)
    expect(requests[0]?.signal.aborted).toBe(true)
    expect(outer.signal.aborted).toBe(false)
    requests[0]?.onEvent({ type: 'text', text: 'hidden late event' })
    cleanup.resolve(130)
    await setImmediate()
    await ui.send('新任务')
    await ui.send('/exit')
    expect(await ui.done).toBe(0)
    expect(requests.map(request => request.task)).toEqual(['长任务', '新任务'])
    expect(requests[1]?.signal.aborted).toBe(false)
    expect(getEventListeners(outer.signal, 'abort')).toHaveLength(0)
    expect(ui.read().match(/已请求停止/gu)).toHaveLength(1)
    expect(ui.read()).toContain('刚才的输入未发送')
    expect(ui.read()).toContain('下一轮完成')
    expect(ui.read()).not.toContain('hidden')
  })

  it('does not open the keyboard when external cancellation precedes startup', async () => {
    const turn = vi.fn<MuseTerminalOptions['turn']>()
    const ui = start(turn, { signal: AbortSignal.abort() })
    expect(await ui.done).toBe(130)
    expect(ui.input.raw).toBe(false)
    expect(ui.read()).toBe('')
    expect(turn).not.toHaveBeenCalled()
  })

  it('closes an idle prompt on external cancellation without submitting the draft', async () => {
    const outer = new AbortController()
    const turn = vi.fn<MuseTerminalOptions['turn']>()
    const ui = start(turn, { signal: outer.signal })
    ui.input.write('未发送')
    expect(ui.input.raw).toBe(true)
    outer.abort()
    ui.input.write('\r')
    expect(await ui.done).toBe(130)
    expect(ui.input.raw).toBe(false)
    expect(turn).not.toHaveBeenCalled()
    expect(getEventListeners(outer.signal, 'abort')).toHaveLength(0)
  })

  it('propagates an external stop once and waits for cleanup without reopening the terminal', async () => {
    const outer = new AbortController()
    const cleanup = Promise.withResolvers<number>()
    const cancelled = vi.fn()
    const settled = vi.fn()
    const turn = vi.fn<MuseTerminalOptions['turn']>(({ signal }) => {
      signal.addEventListener('abort', cancelled)
      return cleanup.promise
    })
    const ui = start(turn, { signal: outer.signal })
    void ui.done.then(settled)
    await ui.send('长任务')
    outer.abort()
    await ui.send('不再接收')
    expect(cancelled).toHaveBeenCalledOnce()
    expect(ui.input.raw).toBe(false)
    expect(settled).not.toHaveBeenCalled()
    turn.mock.calls[0]?.[0].onEvent({ type: 'text', text: '迟到的回复' })
    cleanup.resolve(0)
    expect(await ui.done).toBe(130)
    expect(turn).toHaveBeenCalledOnce()
    expect(ui.read()).not.toContain('迟到的回复')
    expect(ui.read().match(/› /gu)).toHaveLength(1)
    expect(getEventListeners(outer.signal, 'abort')).toHaveLength(0)
  })

  it('waits for cancellation on Ctrl+D and restores the keyboard', async () => {
    const cleanup = Promise.withResolvers<number>()
    const cancelled = vi.fn()
    const ui = start(({ signal }) => {
      signal.addEventListener('abort', cancelled)
      return cleanup.promise
    })
    const settled = vi.fn()
    void ui.done.then(settled)
    await ui.send('长任务')
    ui.input.write('\x04')
    await setImmediate()
    expect(cancelled).toHaveBeenCalledOnce()
    expect(ui.input.raw).toBe(false)
    expect(settled).not.toHaveBeenCalled()
    cleanup.resolve(130)
    expect(await ui.done).toBe(0)
  })

  it.each(['dumb', 'xterm'])('discards type-ahead when cancelling, including text to the right of the cursor (TERM=%s)', async (term) => {
    vi.stubEnv('TERM', term)
    onTestFinished(() => { vi.unstubAllEnvs() })
    const tasks: string[] = []
    const ui = start(async ({ task, signal }) => {
      tasks.push(task)
      if (tasks.length === 1) {
        await new Promise<void>((resolve) => {
          signal.addEventListener('abort', () => { resolve() })
        })
      }
      return 130
    })
    await ui.send('上个任务')
    ui.input.write('未发送的内容\x1b[D\x03')
    await setImmediate()
    await ui.send('新的指令')
    await ui.send('/exit')
    expect(await ui.done).toBe(0)
    expect(tasks).toEqual(['上个任务', '新的指令'])
  })

  it.each(['input', 'output'] as const)('closes on %s failure without leaking stream errors', async (side) => {
    const ui = start(vi.fn())
    ui[side].emit('error', new Error('hidden details'))
    expect(await ui.done).toBe(1)
    expect(ui.input.raw).toBe(false)
    expect(ui.read()).not.toContain('hidden')
    expect(ui.output.listenerCount('error')).toBe(0)
  })
})
