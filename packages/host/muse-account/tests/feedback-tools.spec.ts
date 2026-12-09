import * as files from 'node:fs/promises'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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

vi.mock('node:fs/promises', { spy: true })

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
  const run = async (signal = new AbortController().signal) => await executeToolFixture(ctx, { agent, name: 'muse_feedback_download',
    callId: ToolCallId(`feedback-attachment-${++calls}`), signal,
    arguments: { id: attachmentId, index: 0 } })
  return { ctx, agent, client, cwd, fiber, run }
}

/** The publication helper runs on each platform with test-owned data and a temporary workspace.
 * The native Windows backend reports partial enforcement, so Windows uses a full-provider stand-in for these orchestration cases.
 */
function useFullProviderFixture(ctx: Context): void {
  if (process.platform === 'win32') vi.spyOn(ctx.sandbox, 'confine').mockImplementation(async argv => ({
    argv: [...argv], enforcement: 'full', denialSignatures: [], runnerFailureRules: [],
  }))
}

it('saves relative to the Session working directory after a directory change', async () => {
  const { ctx, agent, client, cwd, run } = await attachmentFixture()
  useFullProviderFixture(ctx)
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

it('saves the exact attachment bytes under the generated name and keeps them out of the tool result', async () => {
  const { ctx, cwd, client, run } = await attachmentFixture()
  useFullProviderFixture(ctx)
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

it('reports a generated path to check if the managed helper loses its publication report', async () => {
  const { ctx, cwd, client, run } = await attachmentFixture()
  useFullProviderFixture(ctx)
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

it.runIf(process.platform === 'win32')('refuses to publish when the native Windows provider reports partial enforcement', async () => {
  const { ctx, cwd, client, run } = await attachmentFixture()
  const spawned = vi.spyOn(ctx.subprocess, 'spawn')
  const data = Buffer.from('attachment\n'), mime = 'application/octet-stream'
  client.download.mockImplementation(async (_id, _index, save) => ({ path: await save({ data, mime, extension: 'log' }),
    bytes: data.byteLength, mime }))
  expect((await run()).value).toMatchObject({ state: 'failed', code: 'MUSE_FEEDBACK_SANDBOX_UNAVAILABLE' })
  expect(spawned).not.toHaveBeenCalled()
  expect(await readdir(cwd)).toEqual([])
})

it.each(['partial enforcement', 'sandbox unavailable'] as const)(
  'refuses to write an attachment before starting a process with %s', async (cause) => {
    const { ctx, cwd, client, run } = await attachmentFixture()
    const data = Buffer.from('attachment\n'), mime = 'application/octet-stream'
    client.download.mockImplementation(async (_id, _index, save) => ({
      path: await save({ data, mime, extension: 'log' }), bytes: data.byteLength, mime,
    }))
    const confinement = vi.spyOn(ctx.sandbox, 'confine')
    if (cause === 'partial enforcement') {
      confinement.mockImplementationOnce(async argv => ({ argv: [...argv], enforcement: 'partial', denialSignatures: [], runnerFailureRules: [] }))
    } else {
      confinement.mockRejectedValueOnce(new Error('Fixture confinement unavailable'))
    }
    const spawn = vi.spyOn(ctx.subprocess, 'spawn')
    expect((await run()).value).toMatchObject({ state: 'failed', code: 'MUSE_FEEDBACK_SANDBOX_UNAVAILABLE' })
    expect(confinement).toHaveBeenCalledTimes(1)
    expect(spawn).not.toHaveBeenCalled()
    expect(await readdir(cwd)).toEqual([])
  },
)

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

it('refuses downloads when the initiating Session has no recorded workspace', async () => {
  const { ctx, client } = await setup(true)
  const driver = await mountAgentLoopTestHarness(ctx)
  const agent = await driver.create(SessionId('feedback-no-recorded-workspace'), {})
  const result = await executeToolFixture(ctx, { agent, name: 'muse_feedback_download', callId: ToolCallId('no-recorded-workspace'),
    signal: new AbortController().signal, arguments: { id: attachmentId, index: 0 } })
  expect(result.value).toMatchObject({ state: 'failed', code: 'MUSE_FEEDBACK_WORKSPACE_REQUIRED' })
  expect(client.download).not.toHaveBeenCalled()
})

it('publishes exact bytes in a fully writable workspace, preserving an existing attachment on retry', async () => {
  const { cwd, client, run } = await attachmentFixture('danger-full-access')
  const data = Buffer.from('feedback fixture\n')
  const mime = 'application/octet-stream'
  client.download.mockImplementation(async (_id, _index, save) => ({
    path: await save({ data, mime, extension: 'log' }), bytes: data.byteLength, mime,
  }))
  expect((await run()).value).toMatchObject({ state: 'downloaded', path: attachmentPath })
  expect((await run()).value).toMatchObject({ state: 'failed', code: 'MUSE_FEEDBACK_EXISTS' })
  expect(await readFile(join(cwd, attachmentPath))).toEqual(data)
  expect(await readdir(cwd)).toEqual([attachmentPath])
})

it('reports failure to create or write the temporary workspace file and leaves no partial attachment', async () => {
  const { cwd, client, run } = await attachmentFixture('danger-full-access')
  const data = Buffer.from('feedback fixture'), mime = 'application/octet-stream'
  client.download.mockImplementation(async (_id, _index, save) => ({
    path: await save({ data, mime, extension: 'log' }), bytes: data.byteLength, mime,
  }))
  const temporary = vi.spyOn(files, 'mkdtemp').mockRejectedValueOnce(new Error('Fixture cannot make temporary directory'))
  try {
    expect((await run()).value).toMatchObject({ state: 'failed', code: 'MUSE_FEEDBACK_WRITE_FAILED' })
  } finally { temporary.mockRestore() }
  const write = vi.spyOn(files, 'writeFile').mockRejectedValueOnce(new Error('Fixture cannot write temporary file'))
  try {
    expect((await run()).value).toMatchObject({ state: 'failed', code: 'MUSE_FEEDBACK_WRITE_FAILED' })
  } finally { write.mockRestore() }
  expect(await readdir(cwd)).toEqual([])
})

it('rejects an attachment if the workspace loses write permission while the bytes arrive', async () => {
  const { ctx, cwd, client, run } = await attachmentFixture('danger-full-access')
  const data = Buffer.from('feedback fixture'), mime = 'application/octet-stream'
  client.download.mockImplementation(async (_id, _index, save) => {
    const actual = ctx.sandboxPolicy.resolve()
    const policy = vi.spyOn(ctx.sandboxPolicy, 'resolve').mockReturnValue({ ...actual, mode: 'read-only' })
    try {
      return { path: await save({ data, mime, extension: 'log' }), bytes: data.byteLength, mime }
    } finally { policy.mockRestore() }
  })
  expect((await run()).value).toMatchObject({ state: 'failed', code: 'MUSE_FEEDBACK_READ_ONLY' })
  expect(await readdir(cwd)).toEqual([])
})

it('reports a missing, unreachable or nonlocal workspace before reading attachment bytes', async () => {
  const { ctx, cwd, client, run } = await attachmentFixture('danger-full-access')
  const ensure = vi.spyOn(ctx.workingDirectory, 'ensure')
    .mockRejectedValueOnce(new Error('Fixture working directory unavailable'))
    .mockResolvedValueOnce(join(cwd, 'no workspace'))
  for (const missing of [1, 2]) {
    expect((await run()).value, 'Missing workspace case ' + String(missing))
      .toMatchObject({ state: 'failed', code: 'MUSE_FEEDBACK_WORKSPACE_REQUIRED' })
  }
  ensure.mockRestore()
  const processPath = vi.spyOn(ctx.fs, 'processPathFromHostPath').mockReturnValue(join(cwd, 'other mapping'))
  expect((await run()).value).toMatchObject({ state: 'failed', code: 'MUSE_FEEDBACK_WORKSPACE_REQUIRED' })
  processPath.mockRestore()
  const knownDirectory = vi.spyOn(ctx.workingDirectory, 'ensure').mockResolvedValue(cwd)
  const nonlocalTarget = vi.spyOn(ctx.fs, 'processPath').mockReturnValue(join(cwd, 'other target'))
  expect((await run()).value).toMatchObject({ state: 'failed', code: 'MUSE_FEEDBACK_WORKSPACE_REQUIRED' })
  nonlocalTarget.mockRestore()
  const stat = vi.spyOn(ctx.fs, 'stat').mockResolvedValueOnce(undefined)
  expect((await run()).value).toMatchObject({ state: 'failed', code: 'MUSE_FEEDBACK_WORKSPACE_REQUIRED' })
  stat.mockRestore()
  knownDirectory.mockRestore()
  expect(client.download).not.toHaveBeenCalled()
})

it('returns a bounded download failure when the transport gives no safe path to inspect', async () => {
  const { cwd, client, run } = await attachmentFixture('danger-full-access')
  client.download.mockRejectedValueOnce(new MuseFeedbackDownloadError('unconfirmed'))
  const unknown = await run()
  expect(unknown.value).toMatchObject({ state: 'failed', code: 'MUSE_FEEDBACK_UNCONFIRMED' })
  expect(unknown.value).not.toHaveProperty('path')
  client.download.mockRejectedValueOnce(new Error('Fixture transport data'))
  const unavailable = await run()
  expect(unavailable.value).toMatchObject({ state: 'failed', code: 'MUSE_FEEDBACK_UNAVAILABLE' })
  expect(JSON.stringify(unavailable.value)).not.toContain('Fixture transport data')
  expect(await readdir(cwd)).toEqual([])
})

it('leaves no file when the save is cancelled by the initiating call', async () => {
  const { cwd, client, run } = await attachmentFixture('danger-full-access')
  const stop = new AbortController()
  client.download.mockImplementationOnce(async () => {
    stop.abort(new Error('User ended the download'))
    throw new Error('Fixture transport closed')
  })
  const result = await run(stop.signal)
  expect(result.isError).toBe(true)
  expect(await readdir(cwd)).toEqual([])
})

it('saves relative to the recorded workspace when no working-directory service is mounted', async () => {
  const { cwd, client, run } = await attachmentFixture('danger-full-access', true, false)
  const data = Buffer.from('feedback fixture'), mime = 'application/octet-stream'
  client.download.mockImplementation(async (_id, _index, save) => ({
    path: await save({ data, mime, extension: 'log' }), bytes: data.byteLength, mime,
  }))
  expect((await run()).value).toMatchObject({ state: 'downloaded', path: attachmentPath })
  expect(await readFile(join(cwd, attachmentPath))).toEqual(data)
})

it('refuses a valid workspace path when file or policy services are unavailable', async () => {
  const { ctx, client } = await setup(true)
  const cwd = await mkdtemp(join(tmpdir(), 'muse-feedback-workspace-'))
  roots.push(cwd)
  const driver = await mountAgentLoopTestHarness(ctx)
  const agent = await driver.create(SessionId('feedback-without-storage'), {}, { cwd })
  const result = await executeToolFixture(ctx, { agent, name: 'muse_feedback_download', callId: ToolCallId('missing-storage'),
    signal: new AbortController().signal, arguments: { id: attachmentId, index: 0 } })
  expect(result.value).toMatchObject({ state: 'failed', code: 'MUSE_FEEDBACK_WORKSPACE_REQUIRED' })
  expect(client.download).not.toHaveBeenCalled()
})

it('retains the read-only refusal and clears staging when policy changes during an unconfined write', async () => {
  const { ctx, cwd, client, run } = await attachmentFixture('danger-full-access')
  const { writeFile: actualWrite } = await vi.importActual<typeof files>('node:fs/promises')
  const original = ctx.sandboxPolicy.resolve()
  vi.spyOn(files, 'writeFile').mockImplementationOnce(async (...args) => {
    await actualWrite(...args)
    vi.spyOn(ctx.sandboxPolicy, 'resolve').mockReturnValue({ ...original, mode: 'read-only' })
  })
  const data = Buffer.from('fixture'), mime = 'application/octet-stream'
  client.download.mockImplementation(async (_id, _index, save) => ({
    path: await save({ data, mime, extension: 'log' }), bytes: data.byteLength, mime,
  }))
  expect((await run()).value).toMatchObject({ state: 'failed', code: 'MUSE_FEEDBACK_READ_ONLY' })
  expect(await readdir(cwd)).toEqual([])
})

it('warns when cleanup of the private staging directory fails after a complete file has landed', async () => {
  const { cwd, ctx, client, run } = await attachmentFixture('danger-full-access')
  const data = Buffer.from('fixture'), mime = 'application/octet-stream'
  client.download.mockImplementation(async (_id, _index, save) => ({
    path: await save({ data, mime, extension: 'log' }), bytes: data.byteLength, mime,
  }))
  const cleanup = vi.spyOn(files, 'rm').mockRejectedValueOnce(new Error('Fixture cleanup temporarily failed'))
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  try {
    expect((await run()).value).toMatchObject({ state: 'downloaded', path: attachmentPath })
    expect(warn).toHaveBeenCalledWith('Muse feedback could not remove its private attachment staging directory.')
    expect(await readFile(join(cwd, attachmentPath))).toEqual(data)
  } finally { cleanup.mockRestore() }
})

it('refuses to publish when the workspace policy root changes during transfer', async () => {
  const { ctx, cwd, client, run } = await attachmentFixture('danger-full-access')
  const otherRoot = join(cwd, 'other-policy-root')
  await mkdir(otherRoot)
  const original = ctx.sandboxPolicy.resolve()
  const data = Buffer.from('fixture'), mime = 'application/octet-stream'
  client.download.mockImplementationOnce(async (_id, _index, save) => {
    vi.spyOn(ctx.sandboxPolicy, 'resolve').mockReturnValue({ ...original, workspaceRoot: otherRoot })
    return { path: await save({ data, mime, extension: 'log' }), bytes: data.byteLength, mime }
  })
  expect((await run()).value).toMatchObject({ state: 'failed', code: 'MUSE_FEEDBACK_UNSAFE_PATH' })
  expect(await readdir(cwd)).toEqual(['other-policy-root'])
})

it('refuses to publish when sandbox service disappears after the workspace recheck', async () => {
  const { ctx, cwd, client, fiber, run } = await attachmentFixture()
  const spawn = vi.spyOn(ctx.subprocess, 'spawn')
  const scope = fiber.ctx
  const get: (name: string, strict?: boolean) => unknown = scope.get.bind(scope)
  const data = Buffer.from('fixture'), mime = 'application/octet-stream'
  client.download.mockImplementationOnce(async (_id, _index, save) => {
    let rechecked = false
    const lookup = vi.spyOn(scope, 'get').mockImplementation(function (name, strict) {
      if (name === 'sandbox') {
        if (rechecked) return undefined
        rechecked = true
      }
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

it('keeps a published file discoverable when waiting for the helper fails', async () => {
  const { ctx, cwd, client, run } = await attachmentFixture()
  useFullProviderFixture(ctx)
  const data = Buffer.from('fixture'), mime = 'application/octet-stream'
  client.download.mockImplementation(async (_id, _index, save) => ({
    path: await save({ data, mime, extension: 'log' }), bytes: data.byteLength, mime,
  }))
  const originalSpawn = ctx.subprocess.spawn.bind(ctx.subprocess)
  const spawn = vi.spyOn(ctx.subprocess, 'spawn').mockImplementationOnce((spec) => {
    const child = originalSpawn(spec)
    return { ...child, waitForExit: async () => {
      await child.waitForExit()
      throw new Error('Fixture lost the exit observation')
    } }
  })
  expect((await run()).value).toMatchObject({ state: 'failed', code: 'MUSE_FEEDBACK_UNCONFIRMED', path: attachmentPath })
  expect(spawn).toHaveBeenCalledTimes(2)
  expect(await readFile(join(cwd, attachmentPath))).toEqual(data)
  expect(await readdir(cwd)).toEqual([attachmentPath])
})

it.each([
  { report: 'unsafe-path\ncleaned\n', status: 1, cleanupStatus: undefined, code: 'MUSE_FEEDBACK_UNSAFE_PATH' },
  { report: '', status: 0, cleanupStatus: 0, code: 'MUSE_FEEDBACK_UNCONFIRMED' },
  { report: '', status: 2, cleanupStatus: 1, code: 'MUSE_FEEDBACK_WRITE_FAILED' },
])('preserves the publication outcome and cleanup behavior for $code', async ({ report, status, cleanupStatus, code }) => {
  const { ctx, cwd, client, run } = await attachmentFixture()
  useFullProviderFixture(ctx)
  const data = Buffer.from('fixture'), mime = 'application/octet-stream'
  client.download.mockImplementation(async (_id, _index, save) => ({
    path: await save({ data, mime, extension: 'log' }), bytes: data.byteLength, mime,
  }))
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  const originalSpawn = ctx.subprocess.spawn.bind(ctx.subprocess)
  const program = 'process.stdin.resume(); process.stdin.on("end", () => { process.stdout.write(process.argv[1]); process.exitCode = Number(process.argv[2]) })'
  const spawn = vi.spyOn(ctx.subprocess, 'spawn').mockImplementationOnce(spec =>
    originalSpawn({ ...spec, argv: [process.execPath, '-e', program, report, String(status)] }))
  if (cleanupStatus !== undefined) {
    spawn.mockImplementationOnce(spec => originalSpawn({ ...spec, argv: [process.execPath, '-e', 'process.exitCode = Number(process.argv[1])', String(cleanupStatus)] }))
  }
  const result = await run()
  expect(result.value).toMatchObject({ state: 'failed', code })
  if (status === 0) expect(result.value).toHaveProperty('path', attachmentPath)
  else expect(result.value).not.toHaveProperty('path')
  expect(spawn).toHaveBeenCalledTimes(cleanupStatus === undefined ? 1 : 2)
  if (cleanupStatus === 1) expect(warn).toHaveBeenCalledWith('Muse feedback could not remove its private attachment staging directory.')
  else expect(warn).not.toHaveBeenCalled()
  expect(await readdir(cwd)).toEqual([])
})
