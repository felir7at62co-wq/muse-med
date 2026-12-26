/** Public script output under synthetic Muse Session events, without a host, provider or credentials. */
import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { createMuseOutput, type MuseOutput } from '../src/muse-output.ts'

function sink() {
  const stream = new PassThrough()
  let contents = ''
  stream.on('data', (chunk: Buffer) => { contents += chunk.toString() })
  return { stream, read: () => contents }
}

function fixture(format: 'text' | 'json' | 'jsonl') {
  const out = sink()
  const err = sink()
  const output = createMuseOutput(format, out.stream, err.stream)
  const lines = (): unknown[] => out.read().trimEnd().split('\n').map((line): unknown => JSON.parse(line))
  return { ...output, stdout: out.read, stderr: err.read, lines }
}

const session = { sessionId: 'sample', preset: 'muse', provider: 'mock', model: 'example' }
const done = { type: 'final', sessionId: session.sessionId, text: '结果\n第二行', reason: { kind: 'completed' } }
const problem = { code: 'MUSE_CLI_INPUT_REQUIRED', message: '请在 Muse 确认操作。' }

function progress(output: MuseOutput): void {
  output.onEvent({ type: 'session', ...session, cwd: '/作品', owner: 'private' })
  output.onEvent({ type: 'status', phase: 'step_start', turn: 1, step: 1, details: 'private' })
  output.onEvent({ type: 'thinking', text: 'private' })
  output.onEvent({ type: 'text', text: '已读取', reasoning: 'private' })
  output.onEvent({ type: 'tool_call', callId: 'A', tool: 'read', input: { path: 'private' } })
  output.onEvent({ type: 'tool_call', callId: 'B', tool: 'save', arguments: 'private' })
  output.onEvent({ type: 'tool_result', callId: 'B', status: 'error', result: 'private', error: { message: 'private' } })
  output.onEvent({ type: 'tool_result', callId: 'A', status: 'completed', result: 'private' })
}

const tools = [{ name: 'read', status: 'completed' }, { name: 'save', status: 'error' }]

describe('Muse script output', () => {
  it('writes exactly one JSON result with the selected route and tools in call order', () => {
    const output = fixture('json')
    progress(output)
    output.onEvent({ ...done, usage: 'private' })
    expect(output.stdout()).toBe('')
    expect(output.finish(0)).toBe(0)
    expect(output.finish(1)).toBe(0)
    expect(output.fail('MUSE_HOST', 'private', 1)).toBe(0)
    output.onEvent({ type: 'text', text: 'private' })
    expect(output.lines()).toEqual([{ ok: true, ...session, text: done.text, tools }])
    expect(output.stderr()).toBe('')
  })

  it('streams only public JSONL fields and defers the unique final record until teardown succeeds', () => {
    const output = fixture('jsonl')
    progress(output)
    output.onEvent(done)
    const events = [
      { type: 'session', ...session, cwd: '/作品' },
      { type: 'status', phase: 'step_start', turn: 1, step: 1 },
      { type: 'text', text: '已读取' },
      { type: 'tool_call', callId: 'A', tool: 'read' },
      { type: 'tool_call', callId: 'B', tool: 'save' },
      { type: 'tool_result', callId: 'B', status: 'error' },
      { type: 'tool_result', callId: 'A', status: 'completed' },
    ]
    expect(output.lines()).toEqual(events)
    expect(output.finish(0)).toBe(0)
    output.onEvent({ type: 'error', message: 'private' })
    output.finish(0)
    expect(output.lines()).toEqual([...events, { ...done, ok: true }])
    expect(output.stderr()).toBe('')
  })

  it('shows the terminal-safe final text on stdout and the Session identifier on stderr', () => {
    const output = fixture('text')
    output.onEvent({ type: 'session', sessionId: '\x1b[31msample\x1b[0m\r' })
    output.onEvent({ type: 'text', text: '已读取' })
    output.onEvent({ ...done, text: '\x1b[32m结果\x1b[0m\t甲\n乙\r\u0007' })
    expect(output.finish(0)).toBe(0)
    expect(output.stdout()).toBe('结果\t甲\n乙\n')
    expect(output.stderr()).toBe('会话 sample\n')
  })

  it.each(['json', 'jsonl', 'text'] as const)('retains tool status on approval failure in %s', (format) => {
    const output = fixture(format)
    progress(output)
    output.onEvent({ type: 'tool_call', callId: 'C', tool: 'write', input: 'private' })
    output.onDiagnostic(problem.message)
    output.onEvent({ type: 'error', code: problem.code, message: 'private', cause: 'private' })
    output.onEvent({ type: 'final', sessionId: 'sample', text: 'private', reason: { kind: 'error', error: { ...problem, detail: 'private' } } })
    expect(output.finish(1)).toBe(1)
    expect(output.stdout() + output.stderr()).not.toContain('private')
    if (format === 'text') {
      expect(output.stdout()).toBe('')
      expect(output.stderr()).toBe('会话 sample\n工具 read  completed\n工具 save  error\n工具 write  started\n请在 Muse 确认操作。\n')
    } else if (format === 'json') {
      expect(output.lines()).toEqual([{ ok: false, ...session, text: '', tools: [...tools, { name: 'write', status: 'started' }], error: problem }])
    } else {
      expect(output.lines().slice(-3)).toEqual([
        { type: 'tool_call', tool: 'write', callId: 'C' },
        { type: 'error', ...problem },
        { type: 'final', ok: false, sessionId: 'sample', text: '', reason: { kind: 'error', error: problem } },
      ])
    }
  })

  it('emits a JSONL error and final even when the host cannot start', () => {
    const output = fixture('jsonl')
    expect(output.fail('MUSE_HOST', '宿主未就绪', 2)).toBe(2)
    expect(output.finish(0)).toBe(2)
    const error = { code: 'MUSE_HOST', message: '宿主未就绪' }
    expect(output.lines()).toEqual([
      { type: 'error', ...error },
      { type: 'final', ok: false, reason: { kind: 'error', error }, text: '' },
    ])
  })

  it('closes an authorization refusal without a driver final and never echoes its raw message', () => {
    const output = fixture('jsonl')
    output.onDiagnostic('请登录')
    output.onEvent({ type: 'error', code: 'MUSE_LOGIN', message: 'private' })
    expect(output.finish(0)).toBe(1)
    expect(output.lines()).toEqual([
      { type: 'error', code: 'MUSE_LOGIN', message: '请登录' },
      { type: 'final', ok: false, text: '', reason: { kind: 'error', error: { code: 'MUSE_LOGIN', message: '请登录' } } },
    ])
  })

  it('keeps completed tool effects and suppresses an apparent success when teardown fails', () => {
    const output = fixture('json')
    progress(output)
    output.onEvent(done)
    expect(output.fail('MUSE_HOST', '保存状态未知', 1)).toBe(1)
    expect(output.lines()).toEqual([{ ok: false, ...session, tools, text: '', error: { code: 'MUSE_HOST', message: '保存状态未知' } }])
  })

  it.each([
    { event: null, status: 0 },
    { event: { type: 'text', text: 'private' }, status: 0 },
    { event: { type: 'final', text: 'private' }, status: 0 },
    { event: { ...done, reason: { kind: 'error', error: { code: 'private', cause: 'private' } } }, status: 0 },
    { event: { ...done, sessionId: 'different' }, status: 0 },
    { event: done, status: 130 },
  ])('refuses an unconfirmed result %#', ({ event, status }) => {
    const output = fixture('json')
    output.onEvent({ type: 'session', ...session })
    output.onEvent(event)
    expect(output.finish(status)).toBe(status || 1)
    const lines = output.lines()
    expect(lines).toEqual([expect.objectContaining({ ok: false, text: '' })])
    expect(lines[0]).toHaveProperty('error', expect.any(Object))
    expect(output.stdout()).not.toContain('private')
  })
})
