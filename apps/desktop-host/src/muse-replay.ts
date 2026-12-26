/** Offline CLI acceptance through the same preset, Session driver and tools as an ordinary Muse task. */
import { randomUUID } from 'node:crypto'
import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ReadableStream } from 'node:stream/web'
import type { Context } from '@deepseek-ai/cordis'
import {
  type GenerateOptions, HarnessError, LlmAdapter, type LlmModelInfo, resolveRetryPolicy, type StreamChunk, ToolCallId,
} from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-muse-account'
import { museDefaultModel, runMuseTurn } from './muse-session.ts'

const provider = 'muse-replay'
const model = 'local'
const problems = {
  MUSE_REPLAY_ISOLATION: '离线环境未隔离。请检查回放专用配置、模型和临时工作区。',
  MUSE_REPLAY_REQUEST: '出现额外模型请求或会话不符。请检查回放配置和自动任务。',
  MUSE_REPLAY_WRITE: '未确认 write 写入成功。请检查 Muse 预设、工具和工作区权限。',
  MUSE_REPLAY_ARTIFACT: '临时文件缺失或字节不符。请检查工作区写入和文件系统。',
  MUSE_REPLAY_HISTORY: '没有恢复原会话及首轮答复。请检查会话保存与读取。',
  MUSE_REPLAY_READ: '未收到匹配的 read 结果。请检查读取工具和工作区权限。',
  MUSE_REPLAY_RELEASE: '无法确认离线适配器已释放。请检查测试宿主的关闭记录。',
  MUSE_REPLAY_CANCELLED: '离线自检已取消，未完成的检查不计通过。',
} as const
type Problem = keyof typeof problems
type Request = { cwd: string; preset: string; signal: AbortSignal }
type Report = { ok: boolean; lines: readonly string[]; data: object }

/** This adapter belongs to one isolated host. Only its four expected Agent requests may consume the script. */
class Replay extends LlmAdapter {
  readonly filename = `muse-${randomUUID()}.txt`
  readonly content = `Muse 离线自检 ${randomUUID()}`
  readonly receipt = `写入完成 ${randomUUID()}`
  readonly write = ToolCallId(`write-${randomUUID()}`)
  readonly read = ToolCallId(`read-${randomUUID()}`)
  sessionId: string | undefined
  requests = 0
  problem: Problem | undefined
  restored = false

  override providerRetryPolicy() {
    return resolveRetryPolicy({ mode: 'normal', maxRetries: 0 }, provider)
  }

  override listModels(): Promise<readonly LlmModelInfo[]> {
    return Promise.resolve([{ provider, id: model, name: 'Muse 离线自检' }])
  }

  private fail(code: Problem): never {
    this.problem = code
    throw new HarnessError(problems[code], code)
  }

  override stream(options: GenerateOptions<string>): AsyncIterable<StreamChunk> {
    return ReadableStream.from(this.chunks(options))
  }

  /** Count and validate a request only when its first chunk is pulled. */
  private *chunks(options: GenerateOptions<string>): Iterable<StreamChunk> {
    const { messages, tools, signal } = options
    signal?.throwIfAborted()
    const step = ++this.requests
    if (options.provider !== provider || options.model !== model || options.purpose !== undefined
      || !this.sessionId || options.sessionId !== this.sessionId || step > 4) this.fail('MUSE_REPLAY_REQUEST')
    const name = step <= 2 ? 'write' : 'read'
    const error = name === 'write' ? 'MUSE_REPLAY_WRITE' : 'MUSE_REPLAY_READ'
    const id = this[name]
    if (step === 1 || step === 3) {
      if (step === 3) {
        this.restored = messages.some(message => message.role === 'assistant'
          && message.content.some(block => block.type === 'text' && block.text === this.receipt))
        if (!this.restored) this.fail('MUSE_REPLAY_HISTORY')
      }
      if (!tools?.some(tool => tool.name === name)) this.fail(error)
      const args = JSON.stringify({ file_path: this.filename, ...name === 'write' ? { content: this.content } : {} })
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield { type: 'tool-call-delta', index: 0, id, name, argumentsDelta: args }
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name, arguments: args } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    }
    const result = messages.findLast(message => message.role === 'tool' && message.toolCallId === id)
    if (result?.role !== 'tool' || result.isError || (name === 'read'
      && !result.content.some(block => block.type === 'text' && block.text.includes(this.content)))) this.fail(error)
    const text = name === 'write' ? this.receipt : '读回完成'
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

/**
 * Exercise the installed write and read tools across two separately opened CLI turns.
 * @param ctx - Dedicated host without accounts, other providers or active Agents.
 * @param request - The caller supplies and later removes a fresh private directory, including any partial output.
 * @returns Sanitized per-stage evidence. No account or online provider is tested.
 */
export async function replayMuse(ctx: Context, request: Request): Promise<Report> {
  const adapter = new Replay()
  const checks = { write: false, artifact: false, resumed: false, read: false }
  let stage: Problem = 'MUSE_REPLAY_ISOLATION'
  let diagnostic: string | undefined
  const failure = (): Report => {
    const code = request.signal.aborted ? 'MUSE_REPLAY_CANCELLED' : adapter.problem ?? stage
    return {
      ok: false,
      lines: [problems[code], ...diagnostic ? [diagnostic] : []],
      data: { offline: true, code, checks, requests: adapter.requests },
    }
  }
  async function turn(name: 'write' | 'read'): Promise<boolean> {
    const previous = adapter.sessionId
    const id = adapter[name]
    const evidence = { called: false, completed: false, settled: false }
    const status = await runMuseTurn(ctx, {
      ...request, model: `${provider}/${model}`, owner: 'replay-isolated', sessionId: previous,
      task: name === 'write' ? `请创建 ${adapter.filename}，写入「${adapter.content}」。` : '请读回刚才创建的文件。',
      onDiagnostic: (message) => { diagnostic = message },
      onEvent(event) {
        if (!event || typeof event !== 'object' || !('type' in event)) return
        if (event.type === 'session' && 'sessionId' in event && typeof event.sessionId === 'string') {
          if (previous === undefined) adapter.sessionId = event.sessionId
          else checks.resumed = event.sessionId === previous
        }
        if (event.type === 'tool_call' && 'tool' in event && event.tool === name
          && 'callId' in event && event.callId === id) evidence.called = true
        if (event.type === 'tool_result' && 'callId' in event && event.callId === id
          && 'status' in event && event.status === 'completed') evidence.completed = evidence.called
        if (event.type === 'final' && 'sessionId' in event && event.sessionId === adapter.sessionId
          && 'text' in event && event.text === (name === 'write' ? adapter.receipt : '读回完成')) evidence.settled = true
      },
    })
    if (name === 'read') {
      checks.resumed &&= adapter.restored
      if (checks.resumed) stage = 'MUSE_REPLAY_READ'
    }
    checks[name] = status === 0 && evidence.completed && evidence.settled && adapter.requests === (name === 'write' ? 2 : 4)
    return checks[name]
  }
  try {
    request.signal.throwIfAborted()
    if (!(await lstat(request.cwd)).isDirectory()) return failure()
    const selected = museDefaultModel(ctx)
    if (selected.provider !== provider || selected.model !== model || ctx.get('museAccount')
      || ctx.llm.listProviders().length || ctx.agents.list().length) {
      return failure()
    }
    const dispose = ctx.effect(() => ctx.llm.registerAdapter([provider], adapter))
    try {
      stage = 'MUSE_REPLAY_WRITE'
      if (!await turn('write') || !adapter.sessionId) return failure()
      stage = 'MUSE_REPLAY_ARTIFACT'
      const path = join(request.cwd, adapter.filename)
      const expected = Buffer.from(adapter.content)
      const file = await lstat(path)
      if (!file.isFile() || file.size !== expected.length || !(await readFile(path)).equals(expected)) return failure()
      checks.artifact = true
      stage = 'MUSE_REPLAY_HISTORY'
      if (!await turn('read') || !checks.resumed || request.signal.aborted) return failure()
      return {
        ok: true,
        lines: ['离线自检通过', `write 已写入 ${expected.length} 字节，文件内容一致。`,
          '原会话已恢复，read 读回内容一致。', '使用本机模拟模型，未验证真实账号或付费服务。'],
        data: { offline: true, checks, requests: adapter.requests, bytes: expected.length },
      }
    } finally {
      const previousStage = stage
      stage = 'MUSE_REPLAY_RELEASE'
      await dispose()
      stage = previousStage
    }
  } catch {
    // This is the reporting boundary. Filesystem and host errors may contain private paths.
    return failure()
  }
}
