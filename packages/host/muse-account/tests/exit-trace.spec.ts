/** Exit traces: the running file of a live Host, its collection after an unclean exit, retention and disposal. */
import { spawnSync } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { ToolCallId, createToolResultMessage } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { afterEach, expect, it, vi } from 'vitest'
import { collectExitTraces, mountExitTrace, type ExitTrace, type ExitTraceOptions } from '../src/exit-trace.ts'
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
  return JSON.stringify({ version: 1, pid, startedAt: '2026-11-29T08:00:00.000Z', sampledAt, memory, ...extra,
    running: [{ sessionId: 'bot-3', callId: 'c-7', name: 'video_review', arguments: 'method=next', calledAt: '2026-11-29T08:59:58.000Z' }] })
}

it('keeps the calls still running in every Session and the memory reading in the running file, masked', async () => {
  const folder = await temporary()
  const ctx = await host()
  await mountExitTrace(ctx, options(folder, { secrets: async () => ['s3cr3t-value'] }))
  const first = ctx.sessions.create(SessionId('bot-1'), { meta: { cwd: folder } })
  const second = ctx.sessions.create(SessionId('bot-2'), { meta: { cwd: folder } })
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
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-11-29T09:01:00.000Z'))
  try {
    await mountExitTrace(ctx, options(folder))
  } finally {
    clock.mockRestore()
  }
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
