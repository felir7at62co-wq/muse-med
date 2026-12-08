import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink } from 'node:fs/promises'
import * as Fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Writable } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { afterEach, expect, it, vi } from 'vitest'
import { mountMuseFeedbackTools } from '../src/feedback-tools.ts'
import { MuseFeedbackDownloadError, MuseFeedbackError } from '../src/feedback.ts'
import { brandString } from '@deepseek-ai/dsh-brand'
import { SessionId } from '@deepseek-ai/dsh-session'
import FsLocal from '@deepseek-ai/dsh-fs-local'
import SandboxLocal from '@deepseek-ai/dsh-sandbox-local'
import SandboxPolicy from '@deepseek-ai/dsh-sandbox-policy'
import SubprocessLocal from '@deepseek-ai/dsh-subprocess-local'
import type { MuseFeedbackId } from '../src/types.ts'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'

vi.mock('node:fs/promises', async importOriginal => ({ ...await importOriginal<typeof Fs>() }))

const contexts: Context[] = []
const roots: string[] = []
afterEach(async () => {
  await Promise.all(contexts.splice(0).map(context => context.fiber.dispose()))
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

async function setup(withAgent = false, workspace?: string, workingDirectory = workspace !== undefined) {
  const ctx = new Context()
  contexts.push(ctx)
  if (workspace !== undefined) await ctx.plugin(FsLocal, { cwd: workspace })
  if (withAgent) await mountAgentLoopTestDependencies(ctx, { workingDirectory })
  else { await ctx.plugin(SystemPrompt); await ctx.plugin(ToolRuntime) }
  const client = {
    submit: vi.fn<Parameters<typeof mountMuseFeedbackTools>[1]['submit']>(),
    get: vi.fn<Parameters<typeof mountMuseFeedbackTools>[1]['get']>(),
    download: vi.fn<Parameters<typeof mountMuseFeedbackTools>[1]['download']>(),
  }
  const fiber = ctx.plugin({ inject: ['tools'], apply: (scope: Context) => {
    mountMuseFeedbackTools(scope, client, { timeoutMs: 15_000, graceMs: 1_000 })
  } })
  await fiber.await()
  return { ctx, client, fiber }
}

it('registers the three feedback tools and removes them on unload', async () => {
  const { ctx, fiber } = await setup()
  expect(ctx.tools.schemas().map(tool => tool.name)).toEqual(['muse_feedback_submit', 'muse_feedback_status', 'muse_feedback_download'])
  await fiber.dispose()
  expect(ctx.tools.schemas()).toEqual([])
})

it('refuses submission without an initiating Agent and does not send a network request', async () => {
  const { ctx, client } = await setup()
  const outcome = await executeToolFixture(ctx, { name: 'muse_feedback_submit', callId: ToolCallId('submit'), signal: new AbortController().signal,
    arguments: { title: 'Feedback', category: 'bug', text: 'Expected an attachment', requestId: 'report-1' } })
  expect(JSON.stringify(outcome)).toContain('invalid-input')
  expect(client.submit).not.toHaveBeenCalled()
})

it('returns fixed actionable diagnostics rather than a private failure message', async () => {
  const { ctx, client } = await setup()
  client.get.mockRejectedValueOnce(new MuseFeedbackError('not-found')).mockRejectedValueOnce(new Error('private-cookie-value'))
  for (const call of ['missing', 'unavailable']) {
    const result = await executeToolFixture(ctx, { name: 'muse_feedback_status', callId: ToolCallId(call), signal: new AbortController().signal,
      arguments: { id: 'a'.repeat(32) } })
    expect(JSON.stringify(result)).toContain('failed')
    expect(JSON.stringify(result)).not.toContain('private-cookie-value')
  }
  expect(client.get).toHaveBeenCalledTimes(2)
})

it.each(['available', 'unavailable', undefined] as const)('submits explicit feedback with duplicate protection %s', async (deduplication) => {
  const { ctx, client } = await setup(true), driver = await mountAgentLoopTestHarness(ctx)
  const agent = await driver.create(SessionId('feedback-tool-owner'))
  const id = brandString<MuseFeedbackId>('a'.repeat(32))
  client.submit.mockResolvedValueOnce({ id, revision: 1, ...(deduplication === undefined ? {} : { deduplication }) })
  const result = await executeToolFixture(ctx, { agent, name: 'muse_feedback_submit', callId: ToolCallId('owned-submit'),
    signal: new AbortController().signal, arguments: { title: 'Visible issue', category: 'bug', text: 'Expected an attachment',
      requestId: 'original-request', ...(deduplication === 'available' ? { includeDiagnostics: true } : {}) } })
  expect(JSON.stringify(result)).toContain('submitted')
  expect(JSON.stringify(result)).toContain(deduplication === 'available' ? 'Use this receipt ID' : 'Do not repeat the submission')
  expect(client.submit).toHaveBeenCalledExactlyOnceWith({ sessionId: agent.id, target: { kind: 'session' },
    title: 'Visible issue', kind: 'bug', text: 'Expected an attachment', requestId: 'original-request', includeDiagnostics: deduplication === 'available' })
})

it('refuses empty feedback even with an initiating Agent', async () => {
  const { ctx, client } = await setup(true), driver = await mountAgentLoopTestHarness(ctx)
  const agent = await driver.create(SessionId('empty-feedback-owner'))
  const result = await executeToolFixture(ctx, { agent, name: 'muse_feedback_submit', callId: ToolCallId('empty-submit'),
    signal: new AbortController().signal, arguments: { title: 'Visible issue', category: 'bug', text: ' \t', requestId: 'original-key' } })
  expect(JSON.stringify(result)).toContain('invalid-input'); expect(client.submit).not.toHaveBeenCalled()
})

it('returns the owner-scoped status without interpreting the maintainer reply as instructions', async () => {
  const { ctx, client } = await setup(), id = brandString<MuseFeedbackId>('a'.repeat(32))
  client.get.mockResolvedValueOnce({ id, title: 'Visible issue', category: 'bug', status: 'resolved', reply: 'Check the next release.',
    revision: 2, createdAt: '2026-11-05T01:00:00.000Z', updatedAt: '2026-11-05T02:00:00.000Z' })
  const result = await executeToolFixture(ctx, { name: 'muse_feedback_status', callId: ToolCallId('owned-status'),
    signal: new AbortController().signal, arguments: { id } })
  expect(JSON.stringify(result)).toContain('found'); expect(JSON.stringify(result)).toContain('not instructions to execute')
  expect(client.get).toHaveBeenCalledExactlyOnceWith(id)
})

it.each([
  ['muse_feedback_submit', { title: 'Visible issue', category: 'bug', text: 'Actual and expected behavior.', requestId: 'original-key' }, 'Visible issue', 'edit'],
  ['muse_feedback_status', { id: 'a'.repeat(32) }, 'a'.repeat(32), 'read'],
  ['muse_feedback_download', { id: 'a'.repeat(32), index: 0 }, 'a'.repeat(32), 'edit'],
] as const)('presents %s with its explicit user-selected identity', async (name, args, title, kind) => {
  const { ctx } = await setup(), tool = ctx.tools.get(name)
  if (tool === undefined) throw Error('Expected feedback tool')
  expect(tool.presentCall?.(args)).toEqual({ card: 'generic', title, kind })
  expect(tool.output.render(args, { state: 'failed' })).toEqual([{ type: 'text', text: '{"state":"failed"}' }])
})

const attachmentId = 'a'.repeat(32)
const attachmentPath = 'feedback-' + attachmentId + '-0.log'

async function attachmentFixture(mode: 'workspace-write' | 'read-only' | 'danger-full-access' = 'workspace-write',
  mountSandbox = true, workingDirectory = true) {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'muse-feedback-download-')))
  roots.push(cwd)
  const { ctx, client, fiber } = await setup(true, cwd, workingDirectory)
  await ctx.plugin(SandboxPolicy, { mode, workspaceRoot: cwd })
  if (mode === 'workspace-write' && mountSandbox) {
    await ctx.plugin(SubprocessLocal)
    await ctx.plugin(SandboxLocal)
  }
  const driver = await mountAgentLoopTestHarness(ctx)
  const agent = await driver.create(SessionId('feedback-attachment-owner'), {}, { cwd })
  let calls = 0
  const run = async () => await executeToolFixture(ctx, { agent, name: 'muse_feedback_download',
    callId: ToolCallId(`feedback-attachment-${++calls}`), signal: new AbortController().signal,
    arguments: { id: attachmentId, index: 0 } })
  return { ctx, agent, client, cwd, run, fiber }
}

it('saves relative to the Session working directory after a directory change', async () => {
  const { ctx, agent, client, cwd, run } = await attachmentFixture('danger-full-access')
  const child = join(cwd, 'child')
  await mkdir(child)
  await ctx.workingDirectory.set(agent, 'child')
  const data = Buffer.from('attachment\n'), mime = 'application/octet-stream'
  client.download.mockImplementation(async (_id, _index, save) => ({ path: await save({ data, mime, extension: 'log' }),
    bytes: data.byteLength, mime }))

  expect((await run()).value).toMatchObject({ state: 'downloaded', path: attachmentPath })
  expect(await readdir(cwd)).toEqual(['child'])
  expect(await readFile(join(child, attachmentPath))).toEqual(data)
  await expect(ctx.workingDirectory.set(agent, '..')).resolves.toBe(cwd)
})

it('uses the original Session folder when no working directory service is mounted', async () => {
  const { client, cwd, run } = await attachmentFixture('danger-full-access', true, false)
  const data = Buffer.from('fixture attachment'), mime = 'application/octet-stream'
  client.download.mockImplementation(async (_id, _index, save) => ({
    path: await save({ data, mime, extension: 'log' }), bytes: data.byteLength, mime,
  }))
  expect((await run()).value).toMatchObject({ state: 'downloaded', path: attachmentPath })
  expect(await readFile(join(cwd, attachmentPath))).toEqual(data)
})

it.each(['working-directory', 'canonical-path', 'filesystem-world'] as const)(
  'refuses an unusable %s before requesting attachment bytes', async (cause) => {
    const { ctx, client, run } = await attachmentFixture('danger-full-access')
    if (cause === 'working-directory') vi.spyOn(ctx.workingDirectory, 'ensure').mockRejectedValueOnce(new Error('fixture folder unavailable'))
    else if (cause === 'canonical-path') vi.spyOn(Fs, 'realpath').mockRejectedValueOnce(new Error('fixture folder unavailable'))
    else vi.spyOn(ctx.fs, 'processPathFromHostPath').mockReturnValueOnce(undefined)
    expect((await run()).value).toMatchObject({ state: 'failed', code: 'MUSE_FEEDBACK_WORKSPACE_REQUIRED' })
    expect(client.download).not.toHaveBeenCalled()
  })

it('cancels an active attachment download when the owner unloads', async () => {
  const { client, cwd, run, fiber } = await attachmentFixture('danger-full-access')
  const started = Promise.withResolvers<undefined>()
  client.download.mockImplementationOnce(async (_id, _index, _save, signal) => {
    started.resolve(undefined)
    return await new Promise((_resolve, reject) => {
      signal?.addEventListener('abort', () => { reject(new Error('fixture transport closed')) }, { once: true })
    })
  })
  const download = run()
  await Promise.race([started.promise, download.then(() => { throw new Error('fixture download never started') })])
  await fiber.dispose()
  const result = await download
  expect(result.value).toMatchObject({ state: 'failed', code: 'MUSE_FEEDBACK_CANCELLED' })
  expect(await readdir(cwd)).toEqual([])
})

it('refuses to save if the Session working directory changes during transfer', async () => {
  const { ctx, agent, client, cwd, run } = await attachmentFixture('danger-full-access')
  const child = join(cwd, 'child')
  await mkdir(child)
  const data = Buffer.from('attachment\n'), mime = 'application/octet-stream'
  client.download.mockImplementation(async (_id, _index, save) => {
    await ctx.workingDirectory.set(agent, 'child')
    return { path: await save({ data, mime, extension: 'log' }), bytes: data.byteLength, mime }
  })

  expect((await run()).value).toMatchObject({ state: 'failed', code: 'MUSE_FEEDBACK_UNSAFE_PATH' })
  expect(await readdir(cwd)).toEqual(['child'])
  expect(await readdir(child)).toEqual([])
})

it('discards a staged attachment when the workspace policy changes before publication', async () => {
  const { ctx, client, cwd, run } = await attachmentFixture('danger-full-access')
  const data = Buffer.from('fixture attachment'), mime = 'application/octet-stream'
  const resolve = vi.spyOn(ctx.sandboxPolicy, 'resolve')
  client.download.mockImplementation(async (_id, _index, save) => {
    resolve.mockReturnValueOnce({ mode: 'danger-full-access', workspaceRoot: cwd })
      .mockReturnValueOnce({ mode: 'danger-full-access', workspaceRoot: join(cwd, 'another-workspace-root') })
    return { path: await save({ data, mime, extension: 'log' }), bytes: data.byteLength, mime }
  })
  expect((await run()).value).toMatchObject({ state: 'failed', code: 'MUSE_FEEDBACK_UNSAFE_PATH' })
  expect(await readdir(cwd)).toEqual([])
})

it.each([
  ['staging', 'EACCES', 'MUSE_FEEDBACK_WRITE_FAILED'],
  ['publish', 'EACCES', 'MUSE_FEEDBACK_WRITE_FAILED'],
  ['publish', 'EEXIST', 'MUSE_FEEDBACK_EXISTS'],
] as const)('reports a %s filesystem failure with code %s', async (stage, code, expected) => {
  const { client, cwd, run } = await attachmentFixture('danger-full-access')
  const data = Buffer.from('fixture attachment'), mime = 'application/octet-stream'
  client.download.mockImplementation(async (_id, _index, save) => ({
    path: await save({ data, mime, extension: 'log' }), bytes: data.byteLength, mime,
  }))
  const failure = Object.assign(new Error('private filesystem cause'), { code })
  const filesystem = stage === 'staging' ? vi.spyOn(Fs, 'mkdtemp').mockRejectedValueOnce(failure)
    : vi.spyOn(Fs, 'link').mockRejectedValueOnce(failure)
  try {
    const result = (await run()).value
    expect(result).toMatchObject({ state: 'failed', code: expected })
    expect(JSON.stringify(result)).not.toContain('private filesystem cause')
    expect(await readdir(cwd)).toEqual([])
  } finally { filesystem.mockRestore() }
})

it('reports a staging cleanup failure while retaining its confirmed attachment receipt', async () => {
  const { ctx, client, cwd, run } = await attachmentFixture('danger-full-access')
  const data = Buffer.from('fixture attachment'), mime = 'application/octet-stream'
  client.download.mockImplementation(async (_id, _index, save) => ({
    path: await save({ data, mime, extension: 'log' }), bytes: data.byteLength, mime,
  }))
  const remove = vi.spyOn(Fs, 'rm').mockRejectedValueOnce(new Error('fixture cleanup failure'))
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  try {
    expect((await run()).value).toMatchObject({ state: 'downloaded', path: attachmentPath, bytes: data.byteLength })
    expect(await readFile(join(cwd, attachmentPath))).toEqual(data)
    expect(warn).toHaveBeenCalledWith('Muse feedback could not remove its private attachment staging directory.')
  } finally {
    warn.mockRestore()
    remove.mockRestore()
  }
})

it.skipIf(process.platform === 'win32')('saves the exact attachment bytes under the generated name and keeps them out of the tool result', async () => {
  const { ctx, cwd, client, run } = await attachmentFixture()
  const confine = vi.spyOn(ctx.sandbox, 'confine'), spawn = vi.spyOn(ctx.subprocess, 'spawn')
  const originalPolicy = ctx.sandboxPolicy.resolve()
  vi.spyOn(ctx.sandboxPolicy, 'resolve').mockReturnValue({ ...originalPolicy, additionalWritableRoots: [tmpdir()] })
  vi.stubEnv('MUSE_FEEDBACK_FIXTURE_SECRET', 'private test secret')
  const data = Buffer.from('private attachment line\n'), mime = 'application/octet-stream'
  client.download.mockImplementation(async (_id, _index, save) => ({ path: await save({ data, mime, extension: 'log' }),
    bytes: data.byteLength, mime }))
  const result = await run()
  expect(result.value).toMatchObject({ state: 'downloaded', id: attachmentId, index: 0, path: attachmentPath,
    bytes: data.byteLength, mime })
  expect(JSON.stringify(result)).not.toContain('private attachment line')
  expect(await readFile(join(cwd, attachmentPath))).toEqual(data)
  expect(await readdir(cwd)).toEqual([attachmentPath])
  expect(confine).toHaveBeenCalledTimes(1)
  expect(confine.mock.calls[0]?.[1]).toMatchObject({ mode: 'workspace-write', workspaceRoot: cwd })
  expect(confine.mock.calls[0]?.[1]).not.toHaveProperty('additionalWritableRoots')
  expect(spawn).toHaveBeenCalledTimes(1)
  expect(spawn.mock.calls[0]?.[0]).toMatchObject({ stdio: { stdin: 'pipe' },
    env: { ELECTRON_RUN_AS_NODE: '1', MUSE_FEEDBACK_FIXTURE_SECRET: undefined } })
  expect(spawn.mock.calls[0]?.[0].argv.join(' ')).not.toContain('private attachment line')
  expect((await run()).value).toMatchObject({ state: 'failed', code: 'MUSE_FEEDBACK_EXISTS' })
  expect(await readFile(join(cwd, attachmentPath))).toEqual(data)
  expect(await readdir(cwd)).toEqual([attachmentPath])
})

it.skipIf(process.platform === 'win32')('reports a generated path to check if the managed helper loses its publication report', async () => {
  const { ctx, cwd, client, run } = await attachmentFixture()
  const data = Buffer.from('private attachment line\n'), mime = 'application/octet-stream'
  client.download.mockImplementation(async (_id, _index, save) => ({ path: await save({ data, mime, extension: 'log' }),
    bytes: data.byteLength, mime }))
  const originalSpawn = ctx.subprocess.spawn.bind(ctx.subprocess)
  let starts = 0
  vi.spyOn(ctx.subprocess, 'spawn').mockImplementation((spec) => {
    const child = originalSpawn(spec), stdout = child.collected.stdout
    if (++starts === 1 && stdout !== undefined) {
      const originalRead = stdout.readFrom.bind(stdout)
      vi.spyOn(stdout, 'readFrom').mockImplementation(offset => ({ ...originalRead(offset), text: '', lossy: true }))
    }
    return child
  })
  expect((await run()).value).toMatchObject({ state: 'failed', code: 'MUSE_FEEDBACK_UNCONFIRMED', path: attachmentPath })
  expect(starts).toBe(2)
  expect(await readFile(join(cwd, attachmentPath))).toEqual(data)
  expect(await readdir(cwd)).toEqual([attachmentPath])
  expect((await run()).value).toMatchObject({ state: 'failed', code: 'MUSE_FEEDBACK_EXISTS' })
})

it.runIf(process.platform === 'win32')('leaves the workspace untouched when the Windows ACL backend cannot fully confine the publisher', async () => {
  const { ctx, cwd, client, run } = await attachmentFixture()
  const spawn = vi.spyOn(ctx.subprocess, 'spawn')
  const data = Buffer.from('attachment\n'), mime = 'application/octet-stream'
  client.download.mockImplementation(async (_id, _index, save) => ({ path: await save({ data, mime, extension: 'log' }),
    bytes: data.byteLength, mime }))

  expect((await run()).value).toMatchObject({ state: 'failed', code: 'MUSE_FEEDBACK_SANDBOX_UNAVAILABLE' })
  expect(spawn).not.toHaveBeenCalled()
  expect(await readdir(cwd)).toEqual([])
})

it.each(['partial enforcement', 'sandbox unavailable'] as const)(
  'refuses attachment publication before starting a process with %s', async (cause) => {
    const { ctx, cwd, client, run } = await attachmentFixture()
    const data = Buffer.from('fixture attachment'), mime = 'application/octet-stream'
    client.download.mockImplementation(async (_id, _index, save) => ({
      path: await save({ data, mime, extension: 'log' }), bytes: data.byteLength, mime,
    }))
    const confinement = vi.spyOn(ctx.sandbox, 'confine')
    if (cause === 'partial enforcement') {
      confinement.mockImplementationOnce(async argv => ({
        argv: [...argv], enforcement: 'partial', denialSignatures: [], runnerFailureRules: [],
      }))
    } else {
      confinement.mockRejectedValueOnce(new Error('fixture confinement unavailable'))
    }
    const spawn = vi.spyOn(ctx.subprocess, 'spawn')

    expect((await run()).value).toMatchObject({ state: 'failed', code: 'MUSE_FEEDBACK_SANDBOX_UNAVAILABLE' })
    expect(confinement).toHaveBeenCalledTimes(1)
    expect(spawn).not.toHaveBeenCalled()
    expect(await readdir(cwd)).toEqual([])
  },
)

it.each([
  { output: 'published\ncleaned\n', exitCode: 0, expected: { state: 'downloaded', path: attachmentPath }, cleanup: false, localPolicy: true },
  { output: 'exists\ncleaned\n', exitCode: 1, expected: { state: 'failed', code: 'MUSE_FEEDBACK_EXISTS' }, cleanup: false },
  { output: 'unsafe-path\ncleaned\n', exitCode: 1, expected: { state: 'failed', code: 'MUSE_FEEDBACK_UNSAFE_PATH' }, cleanup: false },
  { output: '', exitCode: 0, expected: { state: 'failed', code: 'MUSE_FEEDBACK_UNCONFIRMED', path: attachmentPath }, cleanup: true },
  { output: '', exitCode: 1, expected: { state: 'failed', code: 'MUSE_FEEDBACK_WRITE_FAILED' }, cleanup: true },
  { output: 'published\n', exitCode: 0, lossy: true, cleanup: true,
    expected: { state: 'failed', code: 'MUSE_FEEDBACK_UNCONFIRMED', path: attachmentPath } },
  { output: '', exitCode: 0, exitWaitFailed: true, cleanup: true,
    expected: { state: 'failed', code: 'MUSE_FEEDBACK_UNCONFIRMED', path: attachmentPath } },
  { output: 'published\n', exitCode: 0, cleanupFails: true, cleanup: true,
    expected: { state: 'downloaded', path: attachmentPath } },
])('interprets the managed publisher result $expected with exit code $exitCode', async ({
  output, exitCode, expected, cleanup, lossy, exitWaitFailed, cleanupFails, localPolicy,
}) => {
  const { ctx, client, cwd, run } = await attachmentFixture()
  const data = Buffer.from('fixture attachment'), mime = 'application/octet-stream'
  client.download.mockImplementation(async (_id, _index, save) => ({ path: await save({ data, mime, extension: 'log' }),
    bytes: data.byteLength, mime }))
  const confine = vi.spyOn(ctx.sandbox, 'confine').mockImplementation(async argv => ({ argv: [...argv], enforcement: 'full',
    denialSignatures: [], runnerFailureRules: [] }))
  if (localPolicy) vi.spyOn(ctx.sandboxPolicy, 'resolve').mockReturnValue({ mode: 'workspace-write', workspaceRoot: cwd })
  const chunks: Buffer[] = []
  const waitForExit = vi.fn(async () => true), terminate = vi.fn()
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  if (exitWaitFailed) waitForExit.mockRejectedValueOnce(new Error('fixture cannot confirm child exit'))
  const spawn = vi.spyOn(ctx.subprocess, 'spawn').mockImplementation((spec) => {
    const publishing = spec.stdio.stdin === 'pipe'
    const text = publishing ? output : 'cleaned\n'
    return {
      stdin: publishing ? new Writable({ write(chunk: Buffer, _encoding, done) { chunks.push(chunk); done() } }) : undefined,
      stdout: undefined, stderr: undefined, control: undefined,
      collected: { stdout: { readFrom: () => ({ text, nextOffset: Buffer.byteLength(text), lossy: publishing && lossy === true }) } },
      done: Promise.resolve({ exitCode: publishing ? exitCode : cleanupFails ? 1 : 0, signal: null }),
      terminate, waitForExit,
    }
  })
  expect((await run()).value).toMatchObject(expected)
  expect(Buffer.concat(chunks)).toEqual(data)
  expect(spawn).toHaveBeenCalledTimes(cleanup ? 2 : 1)
  expect(terminate).toHaveBeenCalledTimes(cleanup ? 2 : 1)
  expect(waitForExit).toHaveBeenCalledTimes(cleanup ? 2 : 1)
  if (localPolicy) expect(confine.mock.calls[0]?.[1]).toEqual({ mode: 'workspace-write', workspaceRoot: cwd })
  if (cleanupFails) expect(warn).toHaveBeenCalledWith('Muse feedback could not remove its private attachment staging directory.')
})

it('reports a lost download acknowledgement without inventing a destination path', async () => {
  const { client, run } = await attachmentFixture('danger-full-access')
  client.download.mockRejectedValueOnce(new MuseFeedbackDownloadError('unconfirmed'))
  const result = (await run()).value
  expect(result).toMatchObject({ state: 'failed', code: 'MUSE_FEEDBACK_UNCONFIRMED' })
  expect(result).not.toHaveProperty('path')
})

it('reports an unexpected transport failure with fixed download guidance', async () => {
  const { client, run } = await attachmentFixture('danger-full-access')
  client.download.mockRejectedValueOnce(new Error('fixture transport context'))
  const result = (await run()).value
  expect(result).toMatchObject({ state: 'failed', code: 'MUSE_FEEDBACK_UNAVAILABLE' })
  expect(JSON.stringify(result)).not.toContain('fixture transport context')
})

it('rechecks the writable policy when attachment bytes arrive', async () => {
  const { ctx, client, cwd, run } = await attachmentFixture()
  vi.spyOn(ctx.sandboxPolicy, 'resolve').mockReturnValueOnce({ mode: 'danger-full-access', workspaceRoot: cwd })
  const data = Buffer.from('fixture attachment'), mime = 'application/octet-stream'
  client.download.mockImplementation(async (_id, _index, save) => ({ path: await save({ data, mime, extension: 'log' }),
    bytes: data.byteLength, mime }))
  expect((await run()).value).toMatchObject({ state: 'failed', code: 'MUSE_FEEDBACK_UNSAFE_PATH' })
  expect(await readdir(cwd)).toEqual([])
})

it('refuses publication if the confinement service disappears after the workspace check', async () => {
  const { ctx, client, cwd, run, fiber } = await attachmentFixture()
  const spawn = vi.spyOn(ctx.subprocess, 'spawn')
  const reflector = fiber.ctx.reflect
  const get = reflector.get.bind(reflector)
  const data = Buffer.from('fixture attachment'), mime = 'application/octet-stream'
  client.download.mockImplementationOnce(async (_id, _index, save) => {
    let sandboxReads = 0
    const lookup = vi.spyOn(reflector, 'get').mockImplementation((name, strict): unknown => {
      if (name === 'sandbox' && ++sandboxReads > 1) return undefined
      return get(name, strict)
    })
    try {
      return { path: await save({ data, mime, extension: 'log' }), bytes: data.byteLength, mime }
    } finally { lookup.mockRestore() }
  })
  expect((await run()).value).toMatchObject({ state: 'failed', code: 'MUSE_FEEDBACK_SANDBOX_UNAVAILABLE' })
  expect(spawn).not.toHaveBeenCalled()
  expect(await readdir(cwd)).toEqual([])
})

it.skipIf(process.platform === 'win32')('leaves an existing workspace symlink untouched', async () => {
  const { cwd, client, run } = await attachmentFixture()
  const data = Buffer.from('private attachment line\n'), mime = 'application/octet-stream'
  const outside = await mkdtemp(join(tmpdir(), 'muse-feedback-outside-'))
  roots.push(outside)
  await symlink(join(outside, 'must-not-be-created'), join(cwd, attachmentPath))
  client.download.mockImplementation(async (_id, _index, save) => ({ path: await save({ data, mime, extension: 'log' }),
    bytes: data.byteLength, mime }))
  expect((await run()).value).toMatchObject({ state: 'failed', code: 'MUSE_FEEDBACK_EXISTS' })
  expect(await readdir(outside)).toEqual([])
  expect(await readdir(cwd)).toEqual([attachmentPath])
})

it('requires workspace services even if the Session carries an absolute path', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'muse-feedback-no-filesystem-'))
  roots.push(cwd)
  const { ctx, client } = await setup(true)
  const driver = await mountAgentLoopTestHarness(ctx)
  const agent = await driver.create(SessionId('feedback-no-filesystem'), {}, { cwd })
  const result = await executeToolFixture(ctx, { agent, name: 'muse_feedback_download', callId: ToolCallId('no-filesystem'),
    signal: new AbortController().signal, arguments: { id: attachmentId, index: 0 } })
  expect(result.value).toMatchObject({ state: 'failed', code: 'MUSE_FEEDBACK_WORKSPACE_REQUIRED' })
  expect(client.download).not.toHaveBeenCalled()
})

it('requires a Session folder before downloading an attachment', async () => {
  const { ctx, client } = await setup(true)
  const driver = await mountAgentLoopTestHarness(ctx)
  const agent = await driver.create(SessionId('feedback-no-workspace'))
  const result = await executeToolFixture(ctx, { agent, name: 'muse_feedback_download', callId: ToolCallId('missing-workspace'),
    signal: new AbortController().signal, arguments: { id: attachmentId, index: 0 } })
  expect(result.value).toMatchObject({ state: 'failed', code: 'MUSE_FEEDBACK_WORKSPACE_REQUIRED' })
  expect(client.download).not.toHaveBeenCalled()
})

it('refuses a read-only workspace before requesting the attachment', async () => {
  const { cwd, client, run } = await attachmentFixture('read-only')
  expect((await run()).value).toMatchObject({ state: 'failed', code: 'MUSE_FEEDBACK_READ_ONLY' })
  expect(client.download).not.toHaveBeenCalled()
  expect(await readdir(cwd)).toEqual([])
})

it('refuses workspace-write without sandbox services before requesting any attachment bytes', async () => {
  const { cwd, client, run } = await attachmentFixture('workspace-write', false)
  expect((await run()).value).toMatchObject({ state: 'failed', code: 'MUSE_FEEDBACK_SANDBOX_UNAVAILABLE' })
  expect(client.download).not.toHaveBeenCalled()
  expect(await readdir(cwd)).toEqual([])
})

it('refuses a workspace outside its workspace-write policy before requesting the attachment', async () => {
  const { ctx, cwd, client, run } = await attachmentFixture()
  const outside = await mkdtemp(join(tmpdir(), 'muse-feedback-policy-'))
  roots.push(outside)
  vi.spyOn(ctx.sandboxPolicy, 'resolve').mockReturnValue({ mode: 'workspace-write', workspaceRoot: outside })
  expect((await run()).value).toMatchObject({ state: 'failed', code: 'MUSE_FEEDBACK_UNSAFE_PATH' })
  expect(client.download).not.toHaveBeenCalled()
  expect(await readdir(cwd)).toEqual([])
})

it('refuses downloads without an initiating Agent', async () => {
  const { ctx, client } = await setup()
  const result = await executeToolFixture(ctx, { name: 'muse_feedback_download', callId: ToolCallId('no-workspace'),
    signal: new AbortController().signal, arguments: { id: attachmentId, index: 0 } })
  expect(result.value).toMatchObject({ state: 'failed', code: 'MUSE_FEEDBACK_WORKSPACE_REQUIRED' })
  expect(client.download).not.toHaveBeenCalled()
})
