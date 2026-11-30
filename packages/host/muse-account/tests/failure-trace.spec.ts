/** Failure traces: the call list, its file in the Session folder, retention, the client failure line and disposal. */
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { HarnessError, LlmError, ProviderRequestId, ToolCallId, createToolResultMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId, type Session } from '@deepseek-ai/dsh-session'
import { afterEach, expect, it, vi } from 'vitest'
import * as FailureTrace from '../src/failure-trace.ts'
import { mountFailureTrace, pruneFailureTraces, summarizeArguments, type FailureTrace as Trace } from '../src/failure-trace.ts'

const contexts: Context[] = []
const directories: string[] = []

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(async context => context.fiber.dispose()))
  await Promise.all(directories.splice(0).map(async directory => rm(directory, { recursive: true, force: true })))
})

const defaults = FailureTrace.Config({})

/** A Host with the real Session store and projection registry, and storage that places Sessions under `root`. */
async function host(root: string): Promise<Context> {
  const ctx = new Context()
  contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  ctx.provide('sessionPersistence', {
    stat: async (id: SessionId) => ({ location: { kind: 'jsonl', path: join(root, String(id), 'session.v4.jsonl') } }),
  } as never)
  return ctx
}

async function temporary(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'muse-failure-trace-'))
  directories.push(directory)
  return directory
}

function agentOf(ctx: Context, session: Session): Agent {
  const partial: Partial<Agent> = { id: session.id, session, status: 'idle', ctx }
  return partial as Agent
}

/** Log one tool call and, unless `result` is null, its result. */
function call(session: Session, index: number, name: string, args: string, result: string | null = 'ok', failed = false): void {
  const callId = ToolCallId(`call-${index}`)
  session.append('tool/call', { turn: 1, step: index, callId, name, arguments: args })
  if (result === null) return
  session.append('tool/result', { turn: 1, step: index,
    message: createToolResultMessage({ callId, content: [{ type: 'text', text: result }], isError: failed }) }, { surfaceOp: 'append' })
}

async function traces(root: string, session: Session): Promise<Trace[]> {
  const folder = join(root, String(session.id), FailureTrace.FAILURE_TRACE_FOLDER)
  const names = (await readdir(folder)).sort()
  return Promise.all(names.map(async name => JSON.parse(await readFile(join(folder, name), 'utf8')) as Trace))
}

it('summarizes arguments as top-level pairs, removing credential values and cutting no word in half', () => {
  expect(summarizeArguments(JSON.stringify({ path: 'a/b.txt', limit: 20, deep: { x: 1 }, list: [1, 2] }), 160))
    .toBe('path=a/b.txt limit=20 deep={1 keys} list=[2 items]')
  expect(summarizeArguments(JSON.stringify({ api_key: 'short', Password: 'my pass word', command: 'curl -H "Authorization: Bearer abc.def"' }), 160))
    .toBe('api_key=[redacted] Password=[redacted] command=curl -H "Authorization: [redacted] [redacted]"')
  expect(summarizeArguments(JSON.stringify({ command: `echo ${'x'.repeat(40)}` }), 160)).toBe('command=echo [redacted]')
  expect(summarizeArguments(JSON.stringify({ content: 'alpha beta gamma delta' }), 24)).toBe('content=alpha beta …')
  expect(summarizeArguments('{"broken', 160)).toBe('<8 characters, not JSON>')
})

it('writes the newest 20 calls of the failed Session, in order, into its folder with no message text', async () => {
  const root = await temporary()
  const ctx = await host(root)
  await mountFailureTrace(ctx, defaults)
  const session = ctx.sessions.create(SessionId('failed-main'), { meta: { cwd: '/workspace' } })
  session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'private task text' }], source: { kind: 'user' } }),
    { surfaceOp: 'append' })
  for (let index = 1; index <= 23; index++) call(session, index, `tool_${index}`, JSON.stringify({ step: index }), `result text ${index}`)
  call(session, 24, 'bash', JSON.stringify({ command: 'ls', token_secret: 'hidden-value' }), 'denied', true)
  call(session, 25, 'web_fetch', JSON.stringify({ url: 'https://example.test/' }), null)
  // A late result for a call that fell out of the newest 20 changes nothing.
  session.append('tool/result', { turn: 1, step: 1, message: createToolResultMessage({ callId: ToolCallId('call-1'),
    content: [{ type: 'text', text: 'late' }], isError: false }) }, { surfaceOp: 'append' })
  session.append('tool/call', { turn: 1, step: 26, callId: ToolCallId('call-26'), name: 'read_image', arguments: '{}' })
  session.append('tool/result', { turn: 1, step: 26, message: createToolResultMessage({ callId: ToolCallId('call-26'),
    // The attachment id is a branded string owned by the attachment package; this test only needs the block type.
    content: [{ type: 'text', text: 'frame' }, { type: 'image', attachment: { attachmentId: 'att-1', mediaType: 'image/png',
      bytes: 1, width: 1, height: 1 } } as never], isError: false }) }, { surfaceOp: 'append' })
  ctx.emit('agent/error', { agent: agentOf(ctx, session), turn: 1, step: 27,
    error: new LlmError('400 upstream said: secret prompt text', 'HTTP_400', { status: 400, requestId: ProviderRequestId('req-400') }) })
  await ctx.fiber.dispose()

  const [trace, ...others] = await traces(root, session)
  expect(others).toEqual([])
  expect(trace).toMatchObject({ version: 1, sessionId: 'failed-main', turn: 1, step: 27,
    error: { name: 'LlmError', code: 'HTTP_400', status: 400, requestId: 'req-400' } })
  expect(trace!.calls).toHaveLength(20)
  expect(trace!.calls.map(entry => entry.name)).toEqual([
    ...Array.from({ length: 17 }, (_, offset) => `tool_${offset + 7}`), 'bash', 'web_fetch', 'read_image'])
  expect(trace!.calls[0]).toMatchObject({ callId: 'call-7', arguments: 'step=7', resultChars: 'result text 7'.length })
  expect(trace!.calls.at(-3)).toMatchObject({ arguments: 'command=ls token_secret=[redacted]', resultChars: 6, failed: true })
  expect(trace!.calls.at(-2)).not.toHaveProperty('resultAt')
  // Only text blocks count toward the result length.
  expect(trace!.calls.at(-1)).toMatchObject({ resultChars: 'frame'.length })
  const file = JSON.stringify(trace)
  expect(file).not.toContain('result text')
  expect(file).not.toContain('private task text')
  expect(file).not.toContain('secret prompt text')
  expect(file).not.toContain('hidden-value')
})

it('masks the Host secret values it is given before writing', async () => {
  const root = await temporary()
  const ctx = await host(root)
  const stored = 'Zq7-stored-key-01'
  await mountFailureTrace(ctx, defaults, { secrets: async () => [stored] })
  const session = ctx.sessions.create(SessionId('failed-secret'), { meta: { cwd: '/workspace' } })
  call(session, 1, 'bash', JSON.stringify({ command: `use ${stored}` }))
  ctx.emit('agent/error', { agent: agentOf(ctx, session), turn: 1, step: 2, error: new Error('boom') })
  await ctx.fiber.dispose()

  const [trace] = await traces(root, session)
  expect(trace!.calls[0]!.arguments).toBe('command=use [redacted secret]')
  expect(trace!.error).toEqual({ name: 'Error' })
})

it('keeps at most the newest maxFiles traces and none older than maxAgeDays, leaving other files', async () => {
  const folder = join(await temporary(), FailureTrace.FAILURE_TRACE_FOLDER)
  await mkdir(folder)
  const now = Date.parse('2026-11-29T12:00:00.000Z')
  const names = [
    '2026-11-10T08-00-00-000Z-t1s1.json', // 19 days old
    '2026-11-20T08-00-00-000Z-t1s1.json',
    '2026-11-25T08-00-00-000Z-t2s1.json',
    '2026-11-28T08-00-00-000Z-t3s1.json',
    '2026-11-29T08-00-00-000Z-t4s1.json',
    'notes.json',
  ]
  await Promise.all(names.map(async name => writeFile(join(folder, name), '{}')))
  await pruneFailureTraces(folder, { maxFiles: 3, maxAgeDays: 14 }, now)
  expect((await readdir(folder)).sort()).toEqual([
    '2026-11-25T08-00-00-000Z-t2s1.json', '2026-11-28T08-00-00-000Z-t3s1.json', '2026-11-29T08-00-00-000Z-t4s1.json', 'notes.json'])
  await pruneFailureTraces(folder, { maxFiles: 3, maxAgeDays: 2 }, now)
  expect((await readdir(folder)).sort()).toEqual([
    '2026-11-28T08-00-00-000Z-t3s1.json', '2026-11-29T08-00-00-000Z-t4s1.json', 'notes.json'])
})

it('prunes on each write, so repeated failures leave at most maxFiles traces', async () => {
  const root = await temporary()
  const ctx = await host(root)
  await mountFailureTrace(ctx, FailureTrace.Config({ maxFiles: 2 }))
  const session = ctx.sessions.create(SessionId('failed-often'), { meta: { cwd: '/workspace' } })
  const folder = join(root, String(session.id), FailureTrace.FAILURE_TRACE_FOLDER)
  for (let turn = 1; turn <= 4; turn++) {
    ctx.emit('agent/error', { agent: agentOf(ctx, session), turn, step: 1, error: new Error('boom') })
    // Each write prunes after it lands; the next failure follows that prune.
    await vi.waitFor(async () => {
      const names = await readdir(folder)
      expect(names.some(name => name.endsWith(`-t${turn}s1.json`)) && names.length === Math.min(turn, 2)).toBe(true)
    })
  }
  await ctx.fiber.dispose()
  expect((await traces(root, session)).map(trace => trace.turn)).toEqual([3, 4])
})

it('adds the last calls line to the client failure text and stops at disposal', async () => {
  const root = await temporary()
  const ctx = await host(root)
  const trace = ctx.plugin(FailureTrace, { summaryCalls: 2 })
  await trace.await()
  const session = ctx.sessions.create(SessionId('failed-line'), { meta: { cwd: '/workspace' } })
  const agent = agentOf(ctx, session)
  const compose = (): string => ctx.waterfall('api-session/error-message', { agent, turn: 1, step: 1, error: new Error('x') }, () => 'Bad request')
  expect(compose()).toBe('Bad request\nLast tool calls: none')
  call(session, 1, 'read', '{}')
  call(session, 2, 'bash', '{}', 'no', true)
  call(session, 3, 'web_fetch', '{}', null)
  expect(compose())
    .toMatch(/^Bad request\nLast tool calls \(UTC\): bash \d{2}:\d{2}:\d{2} \(failed\), web_fetch \d{2}:\d{2}:\d{2} \(no result\)$/u)
  const at = Date.parse('2026-11-29T08:00:01.000Z')
  expect(FailureTrace.lastCallsLine([
    { callId: 'a', name: 'read', arguments: '', at, resultAt: at, resultChars: 1 },
    { callId: 'b', name: 'bash', arguments: '', at: at + 4_000, resultAt: at + 5_000, resultChars: 0, failed: true },
    { callId: 'c', name: 'web_fetch', arguments: '', at: at + 8_000 },
  ], 5)).toBe('Last tool calls (UTC): read 08:00:01, bash 08:00:05 (failed), web_fetch 08:00:09 (no result)')

  await trace.dispose()
  expect(compose()).toBe('Bad request')
  ctx.emit('agent/error', { agent, turn: 1, step: 4, error: new Error('after disposal') })
  await expect(readdir(join(root, String(session.id)))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('omits the client line when summaryCalls is 0 and refuses more summary calls than traced calls', async () => {
  const ctx = await host(await temporary())
  await ctx.plugin(FailureTrace, { summaryCalls: 0 })
  const session = ctx.sessions.create(SessionId('quiet-line'), { meta: { cwd: '/workspace' } })
  expect(ctx.waterfall('api-session/error-message', { agent: agentOf(ctx, session), turn: 1, step: 1, error: 1 }, () => 'Bad request'))
    .toBe('Bad request')
  await expect(mountFailureTrace(ctx, FailureTrace.Config({ calls: 3, summaryCalls: 4 })))
    .rejects.toThrow('muse failure trace: summaryCalls (4) exceeds calls (3)')
})

it('records only the failure class, for coded and uncoded failures', async () => {
  const root = await temporary()
  const ctx = await host(root)
  await mountFailureTrace(ctx, defaults)
  const session = ctx.sessions.create(SessionId('failed-classes'), { meta: { cwd: '/workspace' } })
  const agent = agentOf(ctx, session)
  ctx.emit('agent/error', { agent, turn: 1, step: 1, error: new LlmError('quota text', 'RATE_LIMIT') })
  ctx.emit('agent/error', { agent, turn: 2, step: 1, error: new HarnessError('tool text', 'TOOL_ACTIVATION') })
  ctx.emit('agent/error', { agent, turn: 3, step: 1, error: 'plain text' })
  await ctx.fiber.dispose()
  expect((await traces(root, session)).map(trace => trace.error)).toEqual([
    { name: 'LlmError', code: 'RATE_LIMIT' }, { name: 'HarnessError', code: 'TOOL_ACTIVATION' }, { name: 'string' }])
  expect(summarizeArguments(JSON.stringify({ flag: true, empty: null }), 160)).toBe('flag=true empty=null')
  expect(summarizeArguments('"only text"', 160)).toBe('only text')
})

it('warns and writes nothing when Session storage keeps no Session folder or cannot be read', async () => {
  const root = await temporary()
  const cases: { readonly persistence: object | undefined; readonly warning: string }[] = [
    { persistence: undefined, warning: 'not written: no Session storage is mounted' },
    { persistence: { stat: async () => ({ location: { kind: 'sqlite', path: join(root, 'all.db') } }) },
      warning: 'not written: its storage keeps no Session folder' },
    { persistence: { stat: async () => undefined }, warning: 'not written: its storage keeps no Session folder' },
    { persistence: { stat: async () => { throw new Error('storage offline') } }, warning: 'could not be written' },
  ]
  for (const { persistence, warning } of cases) {
    const ctx = new Context()
    contexts.push(ctx)
    await mountAgentLoopTestDependencies(ctx)
    if (persistence !== undefined) ctx.provide('sessionPersistence', persistence as never)
    const warnings: string[] = []
    ctx.logger.warn = (message: unknown) => { warnings.push(String(message)) }
    await mountFailureTrace(ctx, defaults)
    const session = ctx.sessions.create(SessionId('unstored'), { meta: { cwd: '/workspace' } })
    ctx.emit('agent/error', { agent: agentOf(ctx, session), turn: 1, step: 1, error: new Error('boom') })
    await ctx.fiber.dispose()
    expect(warnings).toEqual([expect.stringContaining(warning)])
  }
  expect(await readdir(root)).toEqual([])
})
