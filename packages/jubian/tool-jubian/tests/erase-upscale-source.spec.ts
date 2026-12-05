/** Native Session and file checks for a downloaded Jubian erase-then-upscale chain. */
import { createHash } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, realpath, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { createToolResultMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import SessionStore, { Session, SessionId, SessionLogOffset, type SessionSeq } from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import { TOOL_BODY_META_KEY } from '@deepseek-ai/dsh-tools/pipeline'
import { expect, it, onTestFinished, vi } from 'vitest'
import * as episodeDelivery from '../src/episode-delivery.ts'
import { createJubianEraseUpscaleSourceProofs, JUBIAN_PROCESSING_SOURCE_META_KEY,
  type AcceptedJubianProcessingSource, type JubianEraseUpscaleSourceInput } from '../src/erase-upscale-source.ts'

vi.mock('node:fs/promises', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs/promises')>()
  return { ...original, realpath: vi.fn(original.realpath) }
})

const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const scriptId = 7241, storyboardId = 3202113
const rowKind = { generate: 1, erase_subtitle: 10, upscale: 20 } as const

function providerReadbackRow(binding: JubianEraseUpscaleSourceInput['original'], stage: keyof typeof rowKind,
  url: string, running: boolean) {
  const { taskId, subtaskId, resultId } = binding
  const status = running ? 'running' : 'succeeded'
  return {
    parent_task_id: taskId, subtask_id: subtaskId, first_result_id: resultId,
    ...(stage === 'generate' ? { storyboard_id: storyboardId } : {}),
    last_stage: stage, last_task_type: rowKind[stage], video_url: url, base_video_url: running ? null : url, status,
    subtitle_erased: stage === 'erase_subtitle' && !running, upscaled: stage === 'upscale',
    versions: [{ stage, task_type: rowKind[stage], result_id: resultId, status, video_url: running ? null : url }],
  }
}

type ReadbackBody = (row: ReturnType<typeof providerReadbackRow>) => string | object

async function fixture(options: { detached?: boolean; outsideMedia?: boolean; captureProjection?: boolean } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'muse-erase-upscale-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'project'))
  const projectDir = await realpath(join(root, 'project'))
  const config = join(projectDir, 'project_config.json')
  await writeFile(config, JSON.stringify({ jubian_script_id: scriptId }))
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjections)
  const register = options.captureProjection ? vi.spyOn(ctx.sessionProjections, 'register') : undefined
  const verifier = Promise.withResolvers<Awaited<ReturnType<typeof createJubianEraseUpscaleSourceProofs>>>()
  await ctx.plugin({ name: 'test-erase-upscale', inject: ['sessionProjections'], async apply(scope: Context) {
    verifier.resolve(await createJubianEraseUpscaleSourceProofs(scope))
  } }).await()
  const { verify, lookup } = await verifier.promise
  const projection = register?.mock.calls[0]?.[0]
  register?.mockRestore()
  const producer = options.detached ? Session.create(SessionId('archived-proof')) : ctx.sessions.create()
  const reviewer = ctx.sessions.create()
  const workspace = { id: 'source-workspace', createdAt: '2026-12-04', path: projectDir, sessionIds: [producer.id, reviewer.id] }
  const registry = { list: () => [workspace], get: vi.fn((): typeof workspace | undefined => workspace) }
  const removeRegistry = ctx.provide('workspaceRegistry', registry as never)
  const mediaDir = options.outsideMedia ? await realpath(root) : projectDir
  const file = async (name: string, taskId: number, subtaskId: number, resultId: number) => {
    const path = join(mediaDir, `${name}.mp4`), receiptPath = join(mediaDir, `${name}.receipt.json`)
    const url = `https://example.invalid/${name}.mp4?signature=test-only`
    const bytes = Buffer.byteLength(name), sha256 = hash(name), urlSha256 = hash(url)
    const receipt = { path, sha256: `sha256:${sha256}`, source_sha256: urlSha256, kind: 'video', media_type: 'video/mp4', bytes }
    await Promise.all([writeFile(path, name), writeFile(receiptPath, JSON.stringify({ version: 1, ...receipt }))])
    return { binding: { taskId, subtaskId, resultId, path, sha256, receiptPath, urlSha256 }, url,
      result: { ...receipt, download_receipt_path: receiptPath, reused: false } }
  }
  const [original, erasure, upscaled] = await Promise.all([
    file('original', 1131108, 1695751, 1704026), file('erasure', 1131909, 1696552, 1704827), file('hd', 1131912, 1696555, 1704830),
  ])
  const input: JubianEraseUpscaleSourceInput = { projectDir, scriptId, storyboardId, original: original.binding,
    erasure: erasure.binding, upscaled: upscaled.binding, evidenceSessionId: producer.id }
  let step = 0
  const record = (session: Session, name: string, args: object, result: object | string, opts: {
    isError?: boolean
    unlinked?: boolean
    processingSource?: AcceptedJubianProcessingSource | undefined
  } = {}) => {
    const address = { turn: 1, step: ++step }
    const callId = ToolCallId(`erase-upscale-${String(step)}`)
    const call = session.append('tool/call', { ...address, callId, name, arguments: JSON.stringify(args) })
    session.append('tool/result', { ...address, message: createToolResultMessage({ callId, isError: opts.isError ?? false,
      content: [{ type: 'text', text: typeof result === 'string' ? result : JSON.stringify(result) }] }),
    ...(opts.processingSource === undefined ? {} : { meta: {
      [TOOL_BODY_META_KEY]: { [JUBIAN_PROCESSING_SOURCE_META_KEY]: opts.processingSource },
    } }) }, {
      surfaceOp: 'append', ...(opts.unlinked ? {} : { sourceEventSeqs: [call.seq] }),
    })
  }
  const media = (file: typeof original, session: Session, opts?: Parameters<typeof record>[4], result = file.result) => {
    record(session, 'jubian_media', {
      method: 'download', media_kind: 'video', media_url: file.url, output_path: file.binding.path, resume: true,
    }, result, opts)
  }
  const query = (file: typeof original, stage: keyof typeof rowKind, session: Session, url = file.url, running = false,
    body?: ReadbackBody) => {
    const row = providerReadbackRow(file.binding, stage, url, running)
    record(session, 'jubian_video', { method: 'subtasks', script_id: scriptId, task_id: file.binding.taskId },
      body === undefined ? { subtasks: { rows: [row] } } : body(row))
  }
  const submit = (name: string, method: AcceptedJubianProcessingSource['stage'], source: typeof original,
    file: typeof original, session: Session, options: {
      protectedSource?: boolean
      wrongMetadata?: boolean
      replayed?: boolean
      includeLegacyData?: boolean
      wrongMetadataScript?: boolean
    }) => {
    const { taskId: inputTaskId, subtaskId, resultId, urlSha256 } = source.binding
    const { taskId } = file.binding
    const processingSource = options.protectedSource === true ? { stage: method,
      scriptId: options.wrongMetadataScript === true ? scriptId + 1 : scriptId, inputTaskId, taskId,
      source: { subtaskId, resultId: options.wrongMetadata === true ? resultId + 1 : resultId, urlSha256 } } : undefined
    const legacyData = processingSource === undefined || options.includeLegacyData === true
    record(session, name, { method, ...(legacyData ? { script_id: scriptId } : {}), task_id: inputTaskId }, {
      outcome: 'accepted', replayed: options.replayed === true, accepted_task_id: String(taskId),
      data: legacyData ? { taskId } : taskId,
    }, { processingSource })
  }
  const recordChain = (options: {
    wrongUpscaleTask?: boolean
    wrongInputUrl?: boolean
    conflictingReadback?: boolean
    terminalOnly?: boolean
    protectedSource?: boolean
    wrongMetadata?: boolean
    replayed?: boolean
    split?: boolean
    noNativeLink?: boolean
    failedDownload?: boolean
    wrongDownloadUrl?: boolean
    sharedStageUrl?: boolean
    lateDownloads?: boolean
    includeLegacyData?: boolean
    wrongMetadataScript?: boolean
    unrelatedDownloadWhileRunning?: boolean
    erasedReadback?: ReadbackBody
    upscaleRunningReadback?: ReadbackBody
  } = {}) => {
    query(original, 'generate', producer)
    if (!options.lateDownloads) media(original, producer)
    submit('jubian_storyboard', 'erase_subtitle', original, erasure, producer, options)
    if (options.unrelatedDownloadWhileRunning === true) media(original, producer)
    if (!options.terminalOnly) query(erasure, 'erase_subtitle', producer, original.url, true)
    query(erasure, 'erase_subtitle', producer, erasure.url, false, options.erasedReadback)
    if (!options.lateDownloads) media(erasure, producer)
    const upscaleRunner = options.split ? reviewer : producer
    submit('jubian_video', 'upscale', options.wrongUpscaleTask ? original : erasure, upscaled, upscaleRunner, options)
    if (!options.terminalOnly) query(upscaled, 'upscale', upscaleRunner, options.wrongInputUrl ? original.url : erasure.url, true,
      options.upscaleRunningReadback)
    if (options.conflictingReadback) query(upscaled, 'upscale', upscaleRunner, original.url, true)
    query(upscaled, 'upscale', upscaleRunner, options.sharedStageUrl ? erasure.url : upscaled.url)
    const download = options.wrongDownloadUrl === true
      ? { ...upscaled.result, source_sha256: erasure.result.source_sha256 } : upscaled.result
    media(upscaled, upscaleRunner, { unlinked: options.noNativeLink === true, isError: options.failedDownload === true }, download)
    if (options.lateDownloads) {
      media(original, producer)
      media(erasure, producer)
    }
  }
  const signal = new AbortController().signal
  const check = (binding = input) => verify(reviewer, binding, signal)
  const alternateDownload = async (name = 'other-authentic-hd') => {
    const path = join(projectDir, name + '.mp4'), receiptPath = join(projectDir, name + '.json')
    const result = { ...upscaled.result, path, download_receipt_path: receiptPath }
    await copyFile(upscaled.binding.path, path)
    await writeFile(receiptPath, JSON.stringify({ version: 1, ...result }))
    media({ ...upscaled, binding: { ...upscaled.binding, path, receiptPath }, result }, producer)
  }
  const discovery = { projectDir, scriptId, storyboardId, taskId: original.binding.taskId, episode: '10' }
  const packages = join(projectDir, 'episode_packages', '10')
  await mkdir(packages, { recursive: true })
  const manifest = join(packages, 'package.json')
  await writeFile(manifest, JSON.stringify({ episode: '10', script_id: scriptId,
    video_tasks: [{ storyboard_id: storyboardId, task_id: original.binding.taskId }] }))
  return { ctx, root, workspace, registry, removeRegistry, producer, reviewer, input, config, projection,
    record, recordChain, check, verify, signal, lookup, discovery, alternateDownload, manifest }
}

it('verifies an exact completed chain from the requesting or another ordinary Session in the same project', async () => {
  const f = await fixture()
  f.recordChain()
  await expect(f.check()).resolves.toBeUndefined()
  const { evidenceSessionId: _evidenceSession, ...sameSession } = f.input
  await expect(f.verify(f.producer, sameSession, f.signal)).resolves.toBeUndefined()
  await expect(f.check({ ...f.input, evidenceSessionId: f.reviewer.id })).rejects.toThrow('SOURCE_ERASE_UPSCALE_EVIDENCE')
})

it('accepts the exact raw downloads when they were saved after the upscale result', async () => {
  const f = await fixture()
  f.recordChain({ lateDownloads: true })
  await expect(f.check()).resolves.toBeUndefined()
})
it.each(['wrongUpscaleTask', 'wrongInputUrl', 'conflictingReadback', 'terminalOnly', 'split', 'noNativeLink',
  'failedDownload', 'wrongDownloadUrl'] as const)(
  'requires actual ordered native proof for every stage (%s)', async (option) => {
    const f = await fixture()
    f.recordChain({ [option]: true })
    await expect(f.check()).rejects.toThrow('SOURCE_ERASE_UPSCALE_EVIDENCE')
  },
)

it('accepts immediate completion when both native submits authenticate the exact chosen source media', async () => {
  const f = await fixture()
  f.recordChain({ terminalOnly: true, protectedSource: true })
  await expect(f.check()).resolves.toBeUndefined()
})

it.each(['conflictingReadback', 'wrongMetadata', 'replayed'] as const)(
  'rejects immediate completion even with native metadata if the source proof has %s', async (condition) => {
    const f = await fixture()
    f.recordChain({ terminalOnly: true, protectedSource: true, [condition]: true })
    await expect(f.check()).rejects.toThrow('SOURCE_ERASE_UPSCALE_EVIDENCE')
  },
)
it('requires current project ownership, exact media and receipt names, digests, and provider card', async () => {
  const f = await fixture()
  f.recordChain()
  const alias = join(f.input.projectDir, 'selected-copy.mp4')
  await copyFile(f.input.upscaled.path, alias)
  for (const binding of [
    { ...f.input, storyboardId: storyboardId + 1 },
    { ...f.input, upscaled: { ...f.input.upscaled, path: alias } },
    { ...f.input, upscaled: { ...f.input.upscaled, receiptPath: f.input.erasure.receiptPath + '.copy' } },
    { ...f.input, upscaled: { ...f.input.upscaled, resultId: f.input.upscaled.resultId + 1 } },
    { ...f.input, upscaled: { ...f.input.upscaled, urlSha256: hash('unregistered URL') } },
  ]) await expect(f.check(binding)).rejects.toThrow('SOURCE_ERASE_UPSCALE_EVIDENCE')
  await writeFile(f.config, JSON.stringify({ jubian_script_id: scriptId + 1 }))
  await expect(f.check()).rejects.toThrow('SOURCE_ERASE_UPSCALE_OWNER')
  await writeFile(f.config, JSON.stringify({ jubian_script_id: scriptId }))
  await writeFile(f.input.erasure.receiptPath, '{}')
  await expect(f.check()).rejects.toThrow('SOURCE_ERASE_UPSCALE_CHANGED')
})

it('rejects modified original audio media and denies a producer outside the current workspace', async () => {
  const f = await fixture()
  f.recordChain()
  await writeFile(f.input.original.path, 'original: changed')
  await expect(f.check()).rejects.toThrow('SOURCE_ERASE_UPSCALE_CHANGED')
  f.workspace.sessionIds = [f.reviewer.id]
  await expect(f.check()).rejects.toThrow('SOURCE_ERASE_UPSCALE_OWNER')
})

it('rejects a fork-inherited proof from another Session, even within the original workspace', async () => {
  const f = await fixture()
  f.recordChain()
  const seed = f.producer.snapshotEvents()
  const fork = f.ctx.sessions.create(undefined, { seed, inheritedEventCount: SessionLogOffset(seed.length), meta: { isSeeded: true } })
  f.workspace.sessionIds.push(fork.id)
  await expect(f.check({ ...f.input, evidenceSessionId: fork.id })).rejects.toThrow('SOURCE_ERASE_UPSCALE_EVIDENCE')
})

it('discovers the canonical source by exact workspace task and card without exposing URLs', async () => {
  const f = await fixture()
  f.recordChain()
  const unrelated = f.ctx.sessions.create()
  const searchSessions = vi.fn().mockResolvedValue({ items: [{ header: f.producer.header }, { header: unrelated.header }] })
  f.ctx.provide('sessionQuery', { searchSessions } as never)
  const found = await f.lookup(f.reviewer, f.discovery, f.signal)
  expect(found).toEqual({ status: 'found', chain: f.input })
  expect(JSON.stringify(found)).not.toContain('https://')
  expect(searchSessions).toHaveBeenCalledExactlyOnceWith({ query: String(f.discovery.taskId), limit: 16,
    sessionFilters: [{ kind: 'id', values: [f.producer.id, f.reviewer.id] }],
    eventFilters: [{ kind: 'type', values: ['tool/call'] }] }, { signal: f.signal })
  await expect(f.lookup(f.reviewer, { ...f.discovery, storyboardId: storyboardId + 1 }, f.signal)).rejects.toThrow('SOURCE_ERASE_UPSCALE_EPISODE')
  await expect(f.lookup(f.reviewer, { ...f.discovery, episode: '11' }, f.signal)).rejects.toThrow('SOURCE_ERASE_UPSCALE_EPISODE')
  await expect(f.lookup(f.reviewer, { ...f.discovery, evidenceSessionId: unrelated.id }, f.signal)).rejects.toThrow('SOURCE_ERASE_UPSCALE_OWNER')
})

it('can read an exact archived producer and withholds a later tampered receipt', async () => {
  const f = await fixture()
  f.recordChain()
  const archived = f.ctx.sessions.create(undefined, { seed: f.producer.snapshotEvents() })
  const reviewer = f.reviewer
  // Use a dedicated lookup id that has no live Session in this resolver.
  const originalSessions = f.ctx.sessions
  const get = vi.spyOn(originalSessions, 'get').mockImplementation(id => id === archived.id ? undefined : f.reviewer)
  onTestFinished(() => { get.mockRestore() })
  f.workspace.sessionIds.push(archived.id)
  const inspectSession = vi.fn((id: string, inspect: (session: Session) => unknown) => {
    expect(id).toBe(archived.id)
    return Promise.resolve(inspect(archived))
  })
  const searchSessions = vi.fn()
  f.ctx.provide('sessionQuery', { inspectSession, searchSessions } as never)
  const input = { ...f.discovery, evidenceSessionId: archived.id }
  await expect(f.lookup(reviewer, input, f.signal)).resolves.toEqual({ status: 'found', chain: { ...f.input, evidenceSessionId: archived.id } })
  expect(searchSessions).not.toHaveBeenCalled()
  await writeFile(f.input.upscaled.receiptPath, JSON.stringify({ path: f.input.original.path }))
  await expect(f.lookup(reviewer, input, f.signal)).resolves.toEqual({ status: 'not_found' })
})

it('does not select a source Session when the exact lookup is ambiguous or incomplete', async () => {
  const f = await fixture()
  f.recordChain()
  await f.alternateDownload()
  const searchSessions = vi.fn().mockResolvedValueOnce({ items: [{ header: f.producer.header }] })
    .mockResolvedValueOnce({ items: [{ header: f.producer.header }], nextCursor: 'continue' })
  f.ctx.provide('sessionQuery', { searchSessions } as never)
  await expect(f.lookup(f.reviewer, f.discovery, f.signal)).resolves.toEqual({ status: 'ambiguous' })
  await expect(f.lookup(f.reviewer, f.discovery, f.signal)).resolves.toEqual({ status: 'incomplete' })
})

it('verifies the explicit canonical local download when the session index is unavailable', async () => {
  const f = await fixture()
  f.recordChain()
  await expect(f.lookup(f.reviewer, f.discovery, f.signal)).resolves.toEqual({ status: 'search_unavailable' })
  const direct = { ...f.discovery, evidenceSessionId: f.producer.id }
  await expect(f.lookup(f.reviewer, direct, f.signal)).resolves.toEqual({ status: 'found', chain: f.input })
  await copyFile(f.input.upscaled.path, join(f.input.projectDir, 'same-bytes-alias.mp4'))
  await expect(f.lookup(f.reviewer, direct, f.signal)).resolves.toEqual({ status: 'found', chain: f.input })
  await expect(f.lookup(f.reviewer, { ...direct, scriptId: scriptId + 1 }, f.signal)).rejects.toThrow('SOURCE_ERASE_UPSCALE_OWNER')
})

it('requires a current native Session and a valid episode manifest before finding the source', async () => {
  const f = await fixture()
  const { realpath: resolvePath } = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  const denied = Object.assign(new Error('Episode manifest access denied'), { code: 'EACCES' })
  const path = vi.mocked(realpath)
  await expect(f.lookup(undefined, f.discovery, f.signal)).rejects.toThrow('SOURCE_ERASE_UPSCALE_OWNER')
  await path.withImplementation(file => String(file) === f.manifest ? Promise.reject(denied) : resolvePath(file), async () => {
    await expect(f.lookup(f.reviewer, f.discovery, f.signal)).rejects.toBe(denied)
  })
  await path.withImplementation(async (file) => {
    const resolved = await resolvePath(file)
    if (resolved === f.manifest) await unlink(resolved)
    return resolved
  }, async () => {
    await expect(f.lookup(f.reviewer, f.discovery, f.signal)).rejects.toThrow('SOURCE_ERASE_UPSCALE_EPISODE')
  })
  await writeFile(f.manifest, '{')
  await expect(f.lookup(f.reviewer, f.discovery, f.signal)).rejects.toThrow('SOURCE_ERASE_UPSCALE_EPISODE')
})

it('withholds a found chain if the episode manifest changes during Session discovery', async () => {
  const f = await fixture()
  f.recordChain()
  const searchSessions = vi.fn(async () => {
    await writeFile(f.manifest, JSON.stringify({ episode: '10', script_id: scriptId,
      video_tasks: [{ storyboard_id: storyboardId, task_id: f.discovery.taskId + 1 }] }))
    return { items: [{ header: f.producer.header }] }
  })
  f.ctx.provide('sessionQuery', { searchSessions } as never)
  await expect(f.lookup(f.reviewer, f.discovery, f.signal)).rejects.toThrow('SOURCE_ERASE_UPSCALE_EPISODE')
})

it.each(['failedDownload', 'sharedStageUrl', 'wrongInputUrl'] as const)('excludes a discovery candidate with %s', async (option) => {
  const f = await fixture()
  f.recordChain({ [option]: true })
  const input = { ...f.discovery, evidenceSessionId: f.producer.id }
  await expect(f.lookup(f.reviewer, input, f.signal)).resolves.toEqual({ status: 'not_found' })
})

it('reports incomplete discovery when one Session exceeds the candidate limit', async () => {
  const f = await fixture()
  f.recordChain()
  for (let i = 0; i < 32; i++) await f.alternateDownload('authentic-hd-' + String(i))
  const input = { ...f.discovery, evidenceSessionId: f.producer.id }
  await expect(f.lookup(f.reviewer, input, f.signal)).resolves.toEqual({ status: 'incomplete' })
})

it('reports a disabled search and propagates other Session index errors', async () => {
  const f = await fixture()
  const disabled = Object.assign(new Error('Search disabled'), { code: 'SESSION_QUERY_SEARCH_DISABLED' })
  const unexpected = new Error('Session search failed')
  const searchSessions = vi.fn().mockRejectedValueOnce(disabled).mockRejectedValueOnce(unexpected)
  f.ctx.provide('sessionQuery', { searchSessions } as never)
  await expect(f.lookup(f.reviewer, f.discovery, f.signal)).resolves.toEqual({ status: 'search_unavailable' })
  await expect(f.lookup(f.reviewer, f.discovery, f.signal)).rejects.toBe(unexpected)
})

it('rechecks workspace ownership after Session search and before reading evidence', async () => {
  const f = await fixture()
  const searchSessions = vi.fn(() => {
    f.workspace.sessionIds.splice(f.workspace.sessionIds.indexOf(f.reviewer.id), 1)
    return Promise.resolve({ items: [{ header: f.producer.header }] })
  })
  f.ctx.provide('sessionQuery', { searchSessions } as never)
  await expect(f.lookup(f.reviewer, f.discovery, f.signal)).rejects.toThrow('SOURCE_ERASE_UPSCALE_OWNER')
})

it('reports missing archived evidence and propagates other archive read failures', async () => {
  const f = await fixture({ detached: true })
  const missing = Object.assign(new Error('Session missing'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' })
  const unexpected = new Error('Session archive failed')
  const inspectSession = vi.fn().mockRejectedValueOnce(missing).mockRejectedValueOnce(unexpected)
  f.ctx.provide('sessionQuery', { inspectSession } as never)
  const input = { ...f.discovery, evidenceSessionId: f.producer.id }
  await expect(f.lookup(f.reviewer, input, f.signal)).resolves.toEqual({ status: 'not_found' })
  await expect(f.lookup(f.reviewer, input, f.signal)).rejects.toBe(unexpected)
})

it('propagates an unexpected download receipt I/O error', async () => {
  const f = await fixture()
  f.recordChain()
  const read = episodeDelivery.readEpisodeBytes
  const denied = Object.assign(new Error('Download receipt access denied'), { code: 'EACCES' })
  const readBytes = vi.spyOn(episodeDelivery, 'readEpisodeBytes')
  onTestFinished(() => { readBytes.mockRestore() })
  const input = { ...f.discovery, evidenceSessionId: f.producer.id }
  await readBytes.withImplementation((file, maxBytes, signal) => file === f.input.upscaled.receiptPath
    ? Promise.reject(denied) : read(file, maxBytes, signal), async () => {
    await expect(f.lookup(f.reviewer, input, f.signal)).rejects.toBe(denied)
  })
})

it('deduplicates identical evidence from owned Sessions and ignores an out-of-workspace hit', async () => {
  const f = await fixture()
  f.recordChain()
  const duplicate = f.ctx.sessions.create(undefined, { seed: f.producer.snapshotEvents() })
  const unrelated = f.ctx.sessions.create(undefined, { seed: f.producer.snapshotEvents() })
  f.workspace.sessionIds.push(duplicate.id)
  const items = [unrelated, f.producer, duplicate].map(session => ({ header: session.header }))
  const searchSessions = vi.fn().mockResolvedValue({ items })
  f.ctx.provide('sessionQuery', { searchSessions } as never)
  await expect(f.lookup(f.reviewer, f.discovery, f.signal)).resolves.toEqual({ status: 'found', chain: f.input })
})

const rows = (...values: unknown[]) => ({ subtasks: { rows: values } })
const invalidReadbacks: readonly { label: string; body: ReadbackBody }[] = [
  { label: 'malformed JSON', body: () => '{' },
  { label: 'oversized JSON', body: row => JSON.stringify({ ...rows(row), padding: 'x'.repeat(1024 * 1024) }) },
  { label: 'missing rows', body: () => ({ subtasks: {} }) },
  { label: 'a duplicate subtask identity', body: row => rows(row, { subtask_id: row.subtask_id }) },
  { label: 'a different parent task', body: row => rows({ ...row, parent_task_id: row.parent_task_id + 1 }) },
  { label: 'a different task type', body: row => rows({ ...row, last_task_type: rowKind.upscale }) },
  { label: 'duplicate result versions', body: row => rows({ ...row, versions: [...row.versions, ...row.versions] }) },
  { label: 'a different result URL', body: row => rows({
    ...row, versions: row.versions.map(version => ({ ...version, video_url: 'https://example.invalid/different.mp4' })),
  }) },
  { label: 'a successful row without erasure', body: row => rows({ ...row, subtitle_erased: false }) },
]

it.each(invalidReadbacks)('rejects an erasure readback with $label', async ({ body }) => {
  const f = await fixture()
  f.recordChain({ erasedReadback: body })
  await expect(f.check()).rejects.toThrow('SOURCE_ERASE_UPSCALE_EVIDENCE')
})

it('accepts a completed row on the current storyboard and ignores unrelated results inside the processing step', async () => {
  const f = await fixture()
  f.recordChain({ unrelatedDownloadWhileRunning: true, erasedReadback: row => rows(null, {
    ...row, storyboard_id: storyboardId, status: 'completed',
    versions: row.versions.map(version => ({ ...version, status: 'completed' })),
  }) })
  await expect(f.check()).resolves.toBeUndefined()
})

it('refuses a running upscale readback that assigns the source to a different storyboard', async () => {
  const f = await fixture()
  f.recordChain({ upscaleRunningReadback: row => rows({ ...row, storyboard_id: storyboardId + 1 }) })
  await expect(f.check()).rejects.toThrow('SOURCE_ERASE_UPSCALE_EVIDENCE')
})

it('binds a protected submit to the explicit script and refuses a fallback to legacy data on contradiction', async () => {
  const f = await fixture()
  f.recordChain({ protectedSource: true, includeLegacyData: true, wrongMetadataScript: true })
  await expect(f.check()).rejects.toThrow('SOURCE_ERASE_UPSCALE_EVIDENCE')
  f.recordChain({ protectedSource: true, includeLegacyData: true })
  await expect(f.check()).resolves.toBeUndefined()
})

it('rejects a request without a current owner or from a subagent, including a delegated producer', async () => {
  const f = await fixture()
  f.recordChain()
  const child = f.ctx.sessions.create(undefined, { meta: { origin: 'subagent', parentSession: f.reviewer.id } })
  f.workspace.sessionIds.push(child.id)
  await expect(f.verify(undefined, f.input, f.signal)).rejects.toThrow('SOURCE_ERASE_UPSCALE_OWNER')
  await expect(f.verify(child, f.input, f.signal)).rejects.toThrow('SOURCE_ERASE_UPSCALE_OWNER')
  await expect(f.check({ ...f.input, evidenceSessionId: child.id })).rejects.toThrow('SOURCE_ERASE_UPSCALE_EVIDENCE')
  f.removeRegistry()
  await expect(f.check()).rejects.toThrow('SOURCE_ERASE_UPSCALE_OWNER')
})

it('reads a detached producer through the authorized historical Session query and rechecks current project bytes', async () => {
  const f = await fixture({ detached: true })
  f.recordChain()
  await expect(f.check()).rejects.toThrow('SOURCE_ERASE_UPSCALE_EVIDENCE')
  let changeConfig = false
  const inspectSession = vi.fn(async (_id: SessionId, inspect: (saved: Session) => unknown) => {
    const proof = inspect(f.producer)
    if (changeConfig) await writeFile(f.config, JSON.stringify({ script_id: scriptId, changed: true }))
    return proof
  })
  f.ctx.provide('sessionQuery', { inspectSession } as never)
  await expect(f.check()).resolves.toBeUndefined()
  expect(inspectSession).toHaveBeenCalledOnce()
  expect(inspectSession.mock.calls[0]?.[0]).toBe(f.producer.id)
  changeConfig = true
  await expect(f.check()).rejects.toThrow('SOURCE_ERASE_UPSCALE_OWNER')
})

it('accepts a canonical nested project but rejects outside roots, missing configs and divergent script IDs', async () => {
  const f = await fixture()
  f.recordChain()
  f.workspace.path = await realpath(f.root)
  await writeFile(f.config, JSON.stringify({ script_id: scriptId }))
  await expect(f.check()).resolves.toBeUndefined()
  await writeFile(f.config, JSON.stringify({ script_id: scriptId, jubian_script_id: scriptId + 1 }))
  await expect(f.check()).rejects.toThrow('SOURCE_ERASE_UPSCALE_OWNER')
  await unlink(f.config)
  await expect(f.check()).rejects.toThrow('SOURCE_ERASE_UPSCALE_OWNER')
  await writeFile(f.config, JSON.stringify({ script_id: scriptId }))
  const outside = join(f.root, 'other-project')
  await mkdir(outside)
  f.workspace.path = await realpath(outside)
  await expect(f.check()).rejects.toThrow('SOURCE_ERASE_UPSCALE_OWNER')
})

it('rechecks workspace membership after verifying the three downloads', async () => {
  const f = await fixture()
  f.recordChain()
  f.registry.get.mockReturnValueOnce(f.workspace).mockReturnValueOnce(undefined)
  await expect(f.check()).rejects.toThrow('SOURCE_ERASE_UPSCALE_OWNER')
  expect(f.registry.get).toHaveBeenCalledTimes(2)
})

it('rejects downloads outside the project even if the workspace and native Session own them', async () => {
  const f = await fixture({ outsideMedia: true })
  f.workspace.path = await realpath(f.root)
  f.recordChain()
  await expect(f.check()).rejects.toThrow('SOURCE_ERASE_UPSCALE_CHANGED')
})

it('reports a changed receipt if it disappears after the real-path check', async () => {
  const f = await fixture()
  f.recordChain()
  const read = episodeDelivery.readEpisodeBytes
  const capture = vi.spyOn(episodeDelivery, 'readEpisodeBytes').mockImplementation(async (path, maxBytes, signal) => {
    if (path === f.input.erasure.receiptPath) await unlink(path)
    return read(path, maxBytes, signal)
  })
  onTestFinished(() => { capture.mockRestore() })
  await expect(f.check()).rejects.toThrow('SOURCE_ERASE_UPSCALE_CHANGED')
})

it('ignores linked results for unrelated tools, malformed calls and unsupported Jubian actions', async () => {
  const f = await fixture()
  f.record(f.producer, 'search', { query: 'example' }, {})
  f.record(f.producer, 'jubian_media', { method: 'download', media_kind: 'video' }, {})
  f.record(f.producer, 'jubian_video', { method: 'subtasks', task_id: 0, script_id: scriptId }, {})
  f.record(f.producer, 'jubian_storyboard', { method: 'subtasks', task_id: f.input.original.taskId, script_id: scriptId }, {})
  await expect(f.check()).rejects.toThrow('SOURCE_ERASE_UPSCALE_EVIDENCE')
  f.recordChain()
  await expect(f.check()).resolves.toBeUndefined()
})

it('disregards an incomplete result source sequence at the projection boundary', async () => {
  const f = await fixture({ captureProjection: true })
  f.recordChain()
  const result = f.producer.snapshotEvents().find(event => event.type === 'tool/result')
  const projection = f.projection
  if (projection === undefined || result === undefined) throw new Error('Missing registered projection or native result fixture')
  const state = projection.init(f.producer.header, SessionLogOffset(0))
  // Canonical Session replay rejects sparse source sequences before they reach this defensive guard.
  const sourceEventSeqs = new Array<SessionSeq>(1)
  expect(projection.apply(state, { ...result, sourceEventSeqs })).toBe(state)
})

it('rejects reused asset IDs and Windows case aliases as non-distinct sources', async () => {
  const f = await fixture()
  f.recordChain()
  await expect(f.check({ ...f.input, erasure: { ...f.input.erasure, taskId: f.input.original.taskId } }))
    .rejects.toThrow('SOURCE_ERASE_UPSCALE_CHANGED')
  const input = { ...f.input, erasure: { ...f.input.erasure, path: f.input.original.path.toUpperCase() } }
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')
  if (descriptor === undefined) throw new Error('Missing platform descriptor')
  const checkOn = (platform: 'linux' | 'win32') => {
    Object.defineProperty(process, 'platform', { ...descriptor, value: platform })
    try { return f.check(input) } finally { Object.defineProperty(process, 'platform', descriptor) }
  }
  await expect(checkOn('linux')).rejects.toThrow('SOURCE_ERASE_UPSCALE_EVIDENCE')
  await expect(checkOn('win32')).rejects.toThrow('SOURCE_ERASE_UPSCALE_CHANGED')
})
