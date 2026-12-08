/** Exit traces: the running file of a live Host, its collection after an unclean exit, retention and disposal. */
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir, totalmem } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { ToolCallId, createToolResultMessage } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { collectExitTraces, mountExitTrace, readExitTraceMemory, type ExitTrace, type ExitTraceOptions } from '../src/exit-trace.ts'
import { summarizeArguments } from '../src/failure-trace.ts'

const contexts: Context[] = []
const directories: string[] = []

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(async context => context.fiber.dispose()))
  await Promise.all(directories.splice(0).map(async directory => rm(directory, { recursive: true, force: true })))
})

const GIB = 1024 ** 3
const memory = { heapUsed: 3.9 * GIB, heapLimit: 4 * GIB, external: 2.6 * GIB, arrayBuffers: 2.5 * GIB, rss: 7 * GIB, total: 16 * GIB }

async function temporary(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'muse-exit-trace-'))
  directories.push(directory)
  return directory
}

async function host(): Promise<Context> {
  const ctx = new Context()
  contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  return ctx
}

function options(folder: string, extra: Partial<ExitTraceOptions> = {}): ExitTraceOptions {
  return { folder, sampleMs: 20, argumentChars: 160, maxFiles: 20, maxAgeDays: 14, summarize: summarizeArguments,
    memory: () => memory, ...extra }
}

/** The id of a process that has exited. */
function deadPid(): number {
  const child = spawnSync(process.execPath, ['-e', ''])
  return child.pid ?? 0
}

function runningFile(pid: number, sampledAt: string, extra: object = {}) {
  return JSON.stringify({ version: 1, pid, startedAt: '2026-11-29T08:00:00.000Z', sampledAt, memory,
    running: [{ sessionId: 'bot-3', callId: 'c-7', name: 'video_review', arguments: 'method=next', calledAt: '2026-11-29T08:59:58.000Z' }], ...extra })
}

it('keeps the calls still running in every Session and the memory reading in the running file, masked', async () => {
  const folder = await temporary()
  const ctx = await host()
  await mountExitTrace(ctx, options(folder, { secrets: async () => ['s3cr3t-value'] }))
  const first = ctx.sessions.create(SessionId('bot-1'), { meta: { cwd: folder } })
  const second = ctx.sessions.create(SessionId('bot-2'), { meta: { cwd: folder } })
  first.append('turn/start', { turn: 1 })
  first.append('tool/call', { turn: 1, step: 1, callId: ToolCallId('a'), name: 'video_review', arguments: JSON.stringify({ method: 'next' }) })
  first.append('tool/call', { turn: 1, step: 2, callId: ToolCallId('b'), name: 'read', arguments: JSON.stringify({ path: 'notes.md' }) })
  first.append('tool/result', { turn: 1, step: 2,
    message: createToolResultMessage({ callId: ToolCallId('b'), content: [{ type: 'text', text: 'ok' }], isError: false }) }, { surfaceOp: 'append' })
  second.append('tool/call', { turn: 1, step: 1, callId: ToolCallId('c'), name: 'bash', arguments: JSON.stringify({ command: 'echo s3cr3t-value' }) })
  const file = join(folder, `running-p${process.pid}.json`)
  await vi.waitFor(async () => {
    const record = JSON.parse(await readFile(file, 'utf8')) as { running: { sessionId: string; name: string; arguments: string }[] }
    expect(record).toMatchObject({ version: 1, pid: process.pid, memory })
    expect(record.running.map(({ sessionId, name, arguments: args }) => ({ sessionId, name, args }))).toEqual([
      { sessionId: 'bot-1', name: 'video_review', args: 'method=next' },
      { sessionId: 'bot-2', name: 'bash', args: 'command=echo [redacted secret]' },
    ])
  })
  expect(process.report).toMatchObject({ directory: folder, filename: `fatal-p${process.pid}.json`, reportOnFatalError: true,
    excludeEnv: true, excludeNetwork: true })
})

it('reports the process memory limit when it is below machine memory', () => {
  const limit = 128 * 1024 ** 2
  const constrained = vi.spyOn(process, 'constrainedMemory').mockReturnValue(limit)
  try { expect(readExitTraceMemory()).toMatchObject({ total: limit }) }
  finally { constrained.mockRestore() }
})

it('leaves a successful trace when the previous process had no active calls or fatal report', async () => {
  const folder = await temporary()
  const dead = deadPid(), sampledAt = new Date().toISOString()
  await writeFile(join(folder, `running-p${dead}.json`), runningFile(dead, sampledAt, { running: [] }))
  const ctx = await host()
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => undefined)
  await mountExitTrace(ctx, options(folder))
  const file = `${sampledAt.replace(/[:.]/gu, '-')}-exit-p${dead}.json`
  expect(JSON.parse(await readFile(join(folder, file), 'utf8'))).toMatchObject({ kind: 'exit', running: [] })
  expect(warn.mock.calls[0]?.[0]).toBe(`Muse's previous run (process ${dead}) ended without a clean shutdown after ${sampledAt}`
    + `; no tool call was running; JavaScript memory 3.9 GB of 4.0 GB, buffers 2.5 GB, resident 7.0 GB of 16.0 GB. Trace: ${file}`)
})

it('skips a disappeared running file and reports other filesystem errors', async () => {
  const folder = await temporary()
  const path = join(folder, `running-p${deadPid()}.json`)
  const keep = { maxFiles: 10, maxAgeDays: 14 }
  await symlink(join(folder, 'disappeared.json'), path, 'file')
  await expect(collectExitTraces(folder, keep, Date.now())).resolves.toEqual([])
  expect(await readdir(folder)).toEqual([])
  await mkdir(path)
  await expect(collectExitTraces(folder, keep, Date.now())).rejects.toMatchObject({ code: 'EISDIR' })
  const file = join(folder, 'file.json')
  await writeFile(file, '{}')
  await expect(collectExitTraces(file, keep, Date.now())).rejects.toMatchObject({ code: 'ENOTDIR' })
})

it('starts a native memory trace when an earlier record cannot be read', async () => {
  const folder = await temporary()
  await mkdir(join(folder, `running-p${deadPid()}.json`))
  const ctx = await host()
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => undefined)
  const constrained = vi.spyOn(process, 'constrainedMemory').mockReturnValue(0)
  const { memory: _memory, ...config } = options(folder, { sampleMs: 600_000 })
  try { await mountExitTrace(ctx, config) }
  finally { constrained.mockRestore() }
  expect(warn.mock.calls[0]?.[0]).toBe('muse exit trace: earlier exit traces could not be collected')
  expect(JSON.parse(await readFile(join(folder, `running-p${process.pid}.json`), 'utf8')))
    .toMatchObject({ memory: { total: totalmem() } })
})

it('reports a failed sample and keeps the Host running', async () => {
  const folder = await temporary()
  const ctx = await host()
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => undefined)
  const failure = new Error('secret reader closed')
  const secrets = vi.fn(async () => []).mockResolvedValueOnce([]).mockRejectedValueOnce(failure)
  await mountExitTrace(ctx, options(folder, { sampleMs: 600_000, secrets }))
  expect(warn).toHaveBeenCalledExactlyOnceWith('muse exit trace: the running file could not be written', failure)
  expect(await readdir(folder)).toEqual([])
})

it('waits for the active sample on disposal and skips overlapping samples', async () => {
  const folder = await temporary()
  const ctx = await host()
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  onTestFinished(() => { vi.useRealTimers() })
  const release = Promise.withResolvers<readonly string[]>()
  const secrets = vi.fn<() => Promise<readonly string[]>>(async () => [])
    .mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockImplementationOnce(async () => await release.promise)
  await mountExitTrace(ctx, options(folder, { secrets }))
  try {
    await vi.advanceTimersByTimeAsync(80)
    expect(secrets).toHaveBeenCalledTimes(3)
  } finally {
    release.resolve([])
    await ctx.fiber.dispose()
  }
  expect(await readdir(folder)).toEqual([])
})

it('removes the running file and restores the diagnostic report settings on disposal, and keeps an unclean exit code', async () => {
  const folder = await temporary()
  const { directory, reportOnFatalError, excludeEnv } = process.report
  const before = { directory, reportOnFatalError, excludeEnv }
  const listeners = process.listeners('exit')
  const ctx = await host()
  await mountExitTrace(ctx, options(folder, { sampleMs: 600_000 }))
  const onExit = process.listeners('exit').find(listener => !listeners.includes(listener))
  expect(onExit).toBeDefined()
  void ctx
  onExit?.(3)
  expect(JSON.parse(await readFile(join(folder, `running-p${process.pid}.json`), 'utf8'))).toMatchObject({ exitCode: 3 })
  onExit?.(0)
  expect(await readdir(folder)).toEqual([])
  await mountExitTrace(await host(), options(folder, { sampleMs: 600_000 }))
  for (const context of contexts.splice(0).reverse()) await context.fiber.dispose()
  expect(await readdir(folder)).toEqual([])
  expect(process.listeners('exit')).toEqual(listeners)
  expect(process.report).toMatchObject(before)
})

it('turns the running file of a process that no longer runs into an exit trace naming its fatal report, and logs it', async () => {
  const folder = await temporary()
  const dead = deadPid(), gone = deadPid()
  await writeFile(join(folder, `running-p${dead}.json`), runningFile(dead, '2026-11-29T09:00:00.000Z', { exitCode: 134 }))
  await writeFile(join(folder, `fatal-p${dead}.json`), '{}')
  await writeFile(join(folder, `running-p${gone}.json`), '{"cut sh')
  await writeFile(join(folder, `running-p${process.ppid}.json`), runningFile(process.ppid, '2026-11-29T09:00:00.000Z'))
  const ctx = await host()
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => undefined)
  await mountExitTrace(ctx, options(folder))
  const exitName = `2026-11-29T09-00-00-000Z-exit-p${dead}.json`
  expect((await readdir(folder)).sort()).toEqual([exitName, `fatal-p${dead}.json`, `running-p${process.ppid}.json`, `running-p${process.pid}.json`].sort())
  const trace = JSON.parse(await readFile(join(folder, exitName), 'utf8')) as ExitTrace
  expect(trace).toEqual({ version: 1, kind: 'exit', pid: dead, startedAt: '2026-11-29T08:00:00.000Z', lastSeenAt: '2026-11-29T09:00:00.000Z',
    exitCode: 134, memory, fatalReport: `fatal-p${dead}.json`,
    running: [{ sessionId: 'bot-3', callId: 'c-7', name: 'video_review', arguments: 'method=next', calledAt: '2026-11-29T08:59:58.000Z' }] })
  expect(warn).toHaveBeenCalledWith(`Muse's previous run (process ${dead}) ended without a clean shutdown after 2026-11-29T09:00:00.000Z `
    + 'with exit code 134; running tool calls: video_review; JavaScript memory 3.9 GB of 4.0 GB, buffers 2.5 GB, resident 7.0 GB of 16.0 GB; '
    + `fatal error report fatal-p${dead}.json. Trace: ${exitName}`)
})

it('keeps the newest exit traces within the count and age limits and drops fatal reports no kept trace names', async () => {
  const folder = await temporary()
  const pids = [deadPid(), deadPid(), deadPid()]
  const times = ['2026-11-27T01:00:00.000Z', '2026-11-28T01:00:00.000Z', '2026-11-29T01:00:00.000Z']
  for (const [index, pid] of pids.entries()) {
    await writeFile(join(folder, `running-p${pid}.json`), runningFile(pid, times[index] as string))
    await writeFile(join(folder, `fatal-p${pid}.json`), '{}')
  }
  await writeFile(join(folder, 'notes.txt'), 'kept')
  const written = await collectExitTraces(folder, { maxFiles: 2, maxAgeDays: 14 }, Date.parse('2026-11-29T02:00:00.000Z'))
  expect(written.map(entry => entry.trace.pid)).toEqual(expect.arrayContaining(pids))
  expect((await readdir(folder)).sort()).toEqual([
    `2026-11-28T01-00-00-000Z-exit-p${pids[1]}.json`, `2026-11-29T01-00-00-000Z-exit-p${pids[2]}.json`,
    `fatal-p${pids[1]}.json`, `fatal-p${pids[2]}.json`, 'notes.txt'].sort())
  await collectExitTraces(folder, { maxFiles: 20, maxAgeDays: 1 }, Date.parse('2026-11-30T12:00:00.000Z'))
  expect(await readdir(folder)).toEqual(['notes.txt'])
  expect(await collectExitTraces(join(folder, 'missing'), { maxFiles: 1, maxAgeDays: 1 }, 0)).toEqual([])
})
