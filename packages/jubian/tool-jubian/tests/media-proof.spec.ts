import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import Llm, { createUserMessage } from '@deepseek-ai/dsh-llm'
import SessionStore, { Session, SessionId } from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeExecutor from '@deepseek-ai/dsh-tool-executor-native'
import Tools from '@deepseek-ai/dsh-tools'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { upscaleBudgetReviewInstruction } from '../src/budget.ts'
import { videoBatchReport } from '../src/native.ts'
import { captureMediaOutputRoot, MediaDownloadBatch } from '../src/media-batch.ts'
import * as downloads from '../src/media-download.ts'
import { generationWorkspaceIdentitySchema } from '../src/generation-binding.ts'

let root: string
let batch: MediaDownloadBatch
const signal = new AbortController().signal
const session = Session.create(SessionId('local'))
const url = 'https://jubian-aigc.tos-cn-beijing.volces.com/offline/1.mp4'
const digest = createHash('sha256').update(url).digest('hex')
const source = { task_id: 10, subtask_id: 11, video_url: url, status: 'succeeded' }
const evidence = { sources: { script_id: 7, storyboard_id: 1, sources: [source] } }
const bind = async () => undefined
function request(output = join(root, 'result.mp4')) {
  return { method: 'download_batch', script_id: 7, project_dir: root,
    downloads: [{ storyboard_id: 1, media_url: url, output_path: output }] }
}

async function mediaOwner(withWorkingDirectory = false) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(Llm)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjections)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(Tools)
  await ctx.plugin(NativeExecutor)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, { agents: [] })
  if (withWorkingDirectory) {
    await ctx.plugin(LocalFileSystem, { cwd: root })
    await ctx.plugin(WorkingDirectory, { defaultDirectory: root })
  }
  const handle = await ctx.agents.create({
    sessionId: session.id, agentOptions: { provider: 'offline', model: 'offline' }, meta: { cwd: root },
  })
  const identity = generationWorkspaceIdentitySchema.parse({
    version: 1, authorityId: randomUUID(), workspaceId: 'media-proof', workspaceCreatedAt: new Date(0).toISOString(),
    workspacePath: root, membershipEpoch: randomUUID(), sessionId: handle.agent.session.id,
  })
  const capture = vi.fn(async () => identity)
  ctx.provide('generationWorkspaceAuthority', {
    capture, acquire: () => Promise.reject(new Error('Unexpected workspace lease')),
  })
  return { ctx, handle, capture }
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'media-proof-')))
  batch = new MediaDownloadBatch()
  batch.beginSourceRead(session, 7, 1)?.(evidence)
})

afterEach(async () => {
  vi.restoreAllMocks()
  await rm(root, { recursive: true, force: true })
})

it('checks workspace ownership and rejects stale, unavailable and cancelled captures', async () => {
  const { ctx, handle, capture } = await mediaOwner()
  const { agent } = handle
  expect(await captureMediaOutputRoot(ctx, undefined, signal)).toBeUndefined()
  capture.mockRejectedValueOnce(new Error('offline'))
  expect(await captureMediaOutputRoot(ctx, agent, signal)).toBeUndefined()
  capture.mockRejectedValueOnce(new Error('offline'))
  await expect(captureMediaOutputRoot(ctx, agent, AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' })
  const owned = await captureMediaOutputRoot(ctx, agent, signal)
  expect(owned?.path).toBe(root)
  await handle.dispose()
  await expect(owned?.verify()).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
})

it.each(['relative.mp4', 'bad.', 'part/../result.mp4', 'bad?/clip.mp4', 'bad//clip.mp4',
  ...(process.platform === 'win32' ? ['con.mp4', 'LPT1.txt', '/rooted.mp4'] : [])])('rejects unsafe output %s before transfer', async (name) => {
  const path = name === 'relative.mp4' || name.startsWith('/') ? name : root + sep + name
  await expect(batch.download(request(path), session, bind, signal)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
  expect(await readdir(root)).toEqual([])
})

it('rejects a changed working directory before issuing an owned transfer', async () => {
  const { ctx, handle: { agent } } = await mediaOwner(true)
  const owner = await captureMediaOutputRoot(ctx, agent, signal)
  expect(owner?.path).toBe(root)
  await ctx.workingDirectory.set(agent, join(root, '..'))
  await expect(owner?.verify()).rejects.toThrow('当前目录已改变')
  expect(await captureMediaOutputRoot(ctx, agent, signal)).toBeUndefined()
  expect(await readdir(root)).toEqual([])
})

it('never admits a source without its ordinary session and both original coordinates', async () => {
  expect(batch.beginSourceRead(undefined, 7, 1)).toBeUndefined()
  expect(batch.beginSourceRead(session, undefined, 1)).toBeUndefined()
  expect(batch.beginSourceRead(session, 7, undefined)).toBeUndefined()
  await expect(batch.download(request(), undefined, bind, signal)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
  expect(await readdir(root)).toEqual([])
})

it('rejects a directory at the download receipt without touching its contents', async () => {
  const path = join(root, 'clip.mp4')
  const receipt = downloads.mediaDownloadReceiptPath(path, 'video', digest)
  await mkdir(receipt, { recursive: true })
  await expect(batch.download(request(path), session, bind, signal)).rejects.toThrow('普通文件')
  expect(await readdir(receipt)).toEqual([])
})

it.each(['evicted', 'replaced', 'stale', 'duplicate', 'invalid', 'project', 'card'])('rejects %s source proof before downloading', async (reason) => {
  const complete = batch.beginSourceRead(session, 7, 1)!
  if (reason === 'evicted') {
    complete(evidence)
    for (let card = 2; card <= 257; card++) batch.beginSourceRead(session, 7, card)
  } else if (reason === 'replaced' || reason === 'stale') {
    batch.beginSourceRead(session, reason === 'replaced' ? 8 : 7, 1)
    complete(evidence)
  } else if (reason === 'invalid') complete(null)
  else complete({ sources: { script_id: reason === 'project' ? 8 : 7, storyboard_id: reason === 'card' ? 2 : 1,
    sources: reason === 'duplicate' ? [source, { ...source, task_id: 12 }] : [source] } })
  await expect(batch.download(request(), session, bind, signal)).rejects.toThrow('原卡来源')
  expect(await readdir(root)).toEqual([])
})

it.each([2, 3])('rechecks current evidence at project verification %i', async (phase) => {
  let checks = 0
  const verify = async () => {
    if (++checks === phase) batch.beginSourceRead(session, 7, 1)
  }
  const work = batch.download(request(), session, verify, signal)
  if (phase === 2) await expect(work).rejects.toThrow('预检期间')
  else await expect(work).resolves.toMatchObject({ results: [{ status: 'failed', error_code: 'INVALID_ARGUMENT' }] })
  expect(await readdir(root)).toEqual([])
})

it.each(['shape', 'digest', 'receipt', 'outside', 'valid'])('only attaches proof for a bound receipt: %s', async (variant) => {
  const path = join(root, 'clip.mp4')
  const receipt = downloads.mediaDownloadReceiptPath(path, 'video', digest)
  vi.spyOn(downloads, 'resumeMediaDownload').mockResolvedValue({
    path: variant === 'outside' ? join(root, '..', 'other.mp4') : path, kind: 'video', media_type: 'video/mp4',
    bytes: variant === 'shape' ? 0 : 10, sha256: 'sha256:' + 'a'.repeat(64), reused: true,
    source_sha256: variant === 'digest' ? '0'.repeat(64) : digest,
    download_receipt_path: variant === 'receipt' ? path : receipt,
  })
  const input = request(path)
  expect(batch.presentationMeta(null)).toBeUndefined()
  const result = await batch.download(input, session, bind, signal)
  expect(result).toMatchObject({ results: [{ storyboard_id: 1, status: 'downloaded' }] })
  const items = batch.presentationMeta(input)?.media_batch_downloads.items
  if (variant === 'valid') expect(items).toMatchObject([{ index: 0, task_id: 10, subtask_id: 11, requested_path: path }])
  else expect(items).toEqual([])
  batch.beginSourceRead(session, 7, 1)
  await expect(batch.download(input, session, bind, signal)).rejects.toThrow('原卡来源')
  expect(batch.presentationMeta(input)).toBeUndefined()
})

it('leaves unowned output for serial verification without starting a transfer', async () => {
  const transfer = vi.spyOn(downloads, 'resumeMediaDownload').mockRejectedValue(new Error('unexpected transfer'))
  await expect(batch.download(request(join(root, '..', 'other.mp4')), session, bind, signal)).resolves.toMatchObject({
    status: 'serial_fallback', downloaded: 0, reason: 'output_root_unverified',
    results: [{ storyboard_id: 1, index: 0, status: 'not_started' }],
    next: { method: 'download', entry_indices: [0], resume: true },
  })
  expect(transfer).not.toHaveBeenCalled()
})

it('keeps the second proof at its original index after a failed transfer', async () => {
  const input = request()
  const second = url.replace('1.mp4', '2.mp4')
  const path = join(root, 'second.mp4')
  input.downloads.push({ storyboard_id: 2, media_url: second, output_path: path })
  batch.beginSourceRead(session, 7, 2)!({ sources: { script_id: 7, storyboard_id: 2,
    sources: [{ ...source, video_url: second, task_id: 20, subtask_id: 21 }] } })
  const content = Buffer.from('000000106674797069736f6d0000000032', 'hex')
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (inputUrl) => {
    const href = typeof inputUrl === 'string' ? inputUrl : inputUrl instanceof URL ? inputUrl.href : inputUrl.url
    return href === second ? new Response(content) : new Response('unavailable', { status: 503 })
  })
  await expect(batch.download(input, session, bind, signal)).resolves.toMatchObject({
    results: [{ storyboard_id: 1, status: 'failed' }, { storyboard_id: 2, status: 'downloaded', path }],
  })
  expect(batch.presentationMeta(input)?.media_batch_downloads.items).toMatchObject([
    { index: 1, storyboard_id: 2, task_id: 20, subtask_id: 21, requested_path: path },
  ])
  expect(await readFile(path)).toEqual(content)
  await expect(readFile(join(root, 'result.mp4'))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('retains an exact upscale ceiling and refuses a one-cent excess', () => {
  const message = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '项目7高清最多1.01元' }] })
  expect(upscaleBudgetReviewInstruction([message], 7, 101)).toBe(message.id)
  expect(upscaleBudgetReviewInstruction([message], 7, 102)).toBeUndefined()
})

it.each(['项目8高清最多2元', '暂停项目7高清最多2元', '项目7高清最多2元，最高1.10元'])(
  'does not exceed the narrowest current upscale authority: %s', (text) => {
    const message = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })
    expect(upscaleBudgetReviewInstruction([message], 7, 111)).toBeUndefined()
  })

it('refuses an upscale budget proposal without any operator turn', () => {
  expect(upscaleBudgetReviewInstruction([], 7, 100)).toBeUndefined()
})

it('does not represent an empty batch as accepted', () => {
  expect(videoBatchReport([])).toMatchObject({ status: 'not_sent', total: 0, submitted: 0, results: [] })
})

it.each([null, 42, '', '   '])('requires reconciliation for a submitted claim without a usable task ID: %j', (task_id) => {
  const claim = { status: 'submitted', storyboard_id: 7, idempotency_key: 'original', task_id, result_urls: [url] }
  const report = videoBatchReport([claim, { status: 'submitted', task_id: '22' }])
  expect(report).toMatchObject({ status: 'reconcile_required', submitted: 1, reconcile_required: 1,
    results: [{ status: 'reconcile_required', storyboard_id: 7, idempotency_key: 'original', task_id: null, result_urls: [] },
      { status: 'submitted', task_id: '22' }] })
  expect(claim.result_urls).toEqual([url])
})

it('rejects null and primitive requests without a receipt', async () => {
  for (const value of [null, 'download']) {
    await expect(batch.download(value, session, bind, signal)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
    expect(batch.presentationMeta(value)).toBeUndefined()
  }
})
