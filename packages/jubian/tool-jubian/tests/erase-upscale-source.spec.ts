/** Native Session and file checks for a downloaded Jubian erase-then-upscale chain. */
import { createHash } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { createToolResultMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import SessionStore, { SessionLogOffset, type Session } from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import { TOOL_BODY_META_KEY } from '@deepseek-ai/dsh-tools/pipeline'
import { expect, it, onTestFinished, vi } from 'vitest'
import { createJubianEraseUpscaleSourceProofs, JUBIAN_PROCESSING_SOURCE_META_KEY,
  type AcceptedJubianProcessingSource, type JubianEraseUpscaleSourceInput } from '../src/erase-upscale-source.ts'

const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const scriptId = 7241, storyboardId = 3202113
const rowKind = { generate: 1, erase_subtitle: 10, upscale: 20 } as const

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'muse-erase-upscale-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const projectDir = await realpath(root)
  const config = join(projectDir, 'project_config.json')
  await writeFile(config, JSON.stringify({ jubian_script_id: scriptId }))
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjections)
  const verifier = Promise.withResolvers<Awaited<ReturnType<typeof createJubianEraseUpscaleSourceProofs>>>()
  await ctx.plugin({ name: 'test-erase-upscale', inject: ['sessionProjections'], async apply(scope: Context) {
    verifier.resolve(await createJubianEraseUpscaleSourceProofs(scope))
  } }).await()
  const { verify, lookup } = await verifier.promise
  const producer = ctx.sessions.create(), reviewer = ctx.sessions.create()
  const workspace = { id: 'source-workspace', createdAt: '2026-12-04', path: projectDir, sessionIds: [producer.id, reviewer.id] }
  ctx.provide('workspaceRegistry', { list: () => [workspace], get: () => workspace } as never)
  const file = async (name: string, taskId: number, subtaskId: number, resultId: number) => {
    const path = join(projectDir, `${name}.mp4`), receiptPath = join(projectDir, `${name}.receipt.json`)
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
  const record = (session: Session, name: string, args: object, result: object, opts: {
    isError?: boolean
    unlinked?: boolean
    processingSource?: AcceptedJubianProcessingSource | undefined
  } = {}) => {
    const address = { turn: 1, step: ++step }
    const callId = ToolCallId(`erase-upscale-${String(step)}`)
    const call = session.append('tool/call', { ...address, callId, name, arguments: JSON.stringify(args) })
    session.append('tool/result', { ...address, message: createToolResultMessage({ callId, isError: opts.isError ?? false,
      content: [{ type: 'text', text: JSON.stringify(result) }] }),
    ...(opts.processingSource === undefined ? {} : { meta: {
      [TOOL_BODY_META_KEY]: { [JUBIAN_PROCESSING_SOURCE_META_KEY]: opts.processingSource },
    } }) }, {
      surfaceOp: 'append', ...(opts.unlinked ? {} : { sourceEventSeqs: [call.seq] }),
    })
  }
  const media = (file: typeof original, session: Session, opts?: Parameters<typeof record>[4]) => {
    record(session, 'jubian_media', {
      method: 'download', media_kind: 'video', media_url: file.url, output_path: file.binding.path, resume: true,
    }, file.result, opts)
  }
  const query = (file: typeof original, stage: keyof typeof rowKind, session: Session, url = file.url, running = false) => {
    const { taskId, subtaskId, resultId } = file.binding
    const status = running ? 'running' : 'succeeded'
    record(session, 'jubian_video', { method: 'subtasks', script_id: scriptId, task_id: taskId }, { subtasks: { rows: [{
      parent_task_id: taskId, subtask_id: subtaskId, first_result_id: resultId,
      ...(stage === 'generate' ? { storyboard_id: storyboardId } : {}), last_stage: stage, last_task_type: rowKind[stage],
      video_url: url, base_video_url: running ? null : url, status, subtitle_erased: stage === 'erase_subtitle' && !running,
      upscaled: stage === 'upscale', versions: [{ stage, task_type: rowKind[stage], result_id: resultId, status, video_url: running ? null : url }],
    }] } })
  }
  const submit = (name: string, method: AcceptedJubianProcessingSource['stage'], source: typeof original,
    file: typeof original, session: Session, options: { protectedSource?: boolean; wrongMetadata?: boolean; replayed?: boolean }) => {
    const { taskId: inputTaskId, subtaskId, resultId, urlSha256 } = source.binding
    const { taskId } = file.binding
    const processingSource = options.protectedSource === true ? { stage: method, scriptId, inputTaskId, taskId,
      source: { subtaskId, resultId: options.wrongMetadata === true ? resultId + 1 : resultId, urlSha256 } } : undefined
    record(session, name, { method, ...(processingSource === undefined ? { script_id: scriptId } : {}), task_id: inputTaskId }, {
      outcome: 'accepted', replayed: options.replayed === true, accepted_task_id: String(taskId),
      data: processingSource === undefined ? { taskId } : taskId,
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
    lateDownloads?: boolean
  } = {}) => {
    query(original, 'generate', producer)
    if (!options.lateDownloads) media(original, producer)
    submit('jubian_storyboard', 'erase_subtitle', original, erasure, producer, options)
    if (!options.terminalOnly) query(erasure, 'erase_subtitle', producer, original.url, true)
    query(erasure, 'erase_subtitle', producer)
    if (!options.lateDownloads) media(erasure, producer)
    const upscaleRunner = options.split ? reviewer : producer
    submit('jubian_video', 'upscale', options.wrongUpscaleTask ? original : erasure, upscaled, upscaleRunner, options)
    if (!options.terminalOnly) query(upscaled, 'upscale', upscaleRunner, options.wrongInputUrl ? original.url : erasure.url, true)
    if (options.conflictingReadback) query(upscaled, 'upscale', upscaleRunner, original.url, true)
    query(upscaled, 'upscale', upscaleRunner)
    media(upscaled, upscaleRunner, { unlinked: options.noNativeLink === true, isError: options.failedDownload === true })
    if (options.lateDownloads) {
      media(original, producer)
      media(erasure, producer)
    }
  }
  const signal = new AbortController().signal
  const check = (binding = input) => verify(reviewer, binding, signal)
  const alternateDownload = async () => {
    const path = join(projectDir, 'other-authentic-hd.mp4'), receiptPath = join(projectDir, 'other-authentic-hd.json')
    const result = { ...upscaled.result, path, download_receipt_path: receiptPath }
    await copyFile(upscaled.binding.path, path)
    await writeFile(receiptPath, JSON.stringify({ version: 1, ...result }))
    media({ ...upscaled, binding: { ...upscaled.binding, path, receiptPath }, result }, producer)
  }
  const discovery = { projectDir, scriptId, storyboardId, taskId: original.binding.taskId, episode: '10' }
  const packages = join(projectDir, 'episode_packages', '10')
  await mkdir(packages, { recursive: true })
  await writeFile(join(packages, 'package.json'), JSON.stringify({ episode: '10', script_id: scriptId,
    video_tasks: [{ storyboard_id: storyboardId, task_id: original.binding.taskId }] }))
  return { ctx, workspace, producer, reviewer, input, config, recordChain, check, verify, signal, lookup, discovery, alternateDownload }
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
it.each(['wrongUpscaleTask', 'wrongInputUrl', 'conflictingReadback', 'terminalOnly', 'split', 'noNativeLink', 'failedDownload'] as const)(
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

it('does not choose a provenance session when the exact lookup is ambiguous or incomplete', async () => {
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
