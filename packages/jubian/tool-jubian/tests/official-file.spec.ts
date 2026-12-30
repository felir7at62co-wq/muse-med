/** Simulated official histories and HTTP transfers with a real local MP4, filesystem and managed decoder. */
import { createHash } from 'node:crypto'
import { link, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { MEDIA_ALLOWED_ORIGINS, MEDIA_LIMITS } from '@deepseek-ai/dsh-jubian-api'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import SubprocessLocal from '@deepseek-ai/dsh-subprocess-local'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { recoverOfficialFile } from '../src/official-file.ts'
import { OfficialFileError } from '../src/official-file-error.ts'
import type { VideoMediaDecoder } from '../src/video-media-check.ts'
import { offlineClip } from './fixtures/official-clip.ts'

const owner = 'a'.repeat(64)
const coordinate = { scriptId: '11', storyboardId: '22', taskId: '33' }
const origin = MEDIA_ALLOWED_ORIGINS[0]
const url = origin + '/test.mp4?signature=private-media-ticket'
const row = { taskId: 33, taskStatus: 'succeeded', resultStatus: 'succeeded', resultVideoUrl: url }
const history = { scriptId: 11, storyboardId: '22', taskCount: 1, resultCount: 1, videos: [row] }
const http = vi.fn<typeof fetch>()
const ctx = new Context()
let decoder: VideoMediaDecoder
let base: string
let root: string
let clip: Buffer<ArrayBuffer>

beforeAll(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'official-file-')))
  await ctx.plugin(SubprocessLocal)
  const configured = process.env.MUSE_RECOVERY_TEST_FFMPEG ?? process.env.DSH_FFMPEG_PATH ?? 'ffmpeg'
  const ffmpegPath = await ctx.subprocess.resolveExecutable(configured)
  decoder = { subprocess: ctx.subprocess, ffmpegPath, timeoutMs: 5000, graceMs: 100, maxOutputBytes: 4096 }
  clip = await offlineClip(ctx, base, decoder)
})

afterAll(async () => {
  try { await ctx.fiber.dispose() }
  finally { if (base) await rm(base, { recursive: true, force: true }) }
})

beforeEach(async () => {
  http.mockReset().mockImplementation(async () => new Response(clip, { headers: { 'content-length': String(clip.length) } }))
  vi.stubGlobal('fetch', http)
  root = await mkdtemp(join(base, 'work-'))
})

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

function request(data: unknown = history) {
  return { root, owner, ...coordinate, data, revalidate: async () => {} }
}

async function refusal(pending: ReturnType<typeof recoverOfficialFile>, code: string) {
  const error: unknown = await pending.catch((reason: unknown) => reason)
  expect(error).toBeInstanceOf(OfficialFileError)
  expect(error).toMatchObject({ name: code === 'ABORTED' ? 'AbortError' : 'OfficialFileError', code })
  expect(error).not.toHaveProperty('cause')
  expect(String(error)).not.toContain('private-media-ticket')
}

it('retrieves one signed URL without account headers and verifies the saved copy and both streams', async () => {
  const data = { ...history, taskCount: 2, resultCount: 2, videos: [
    { taskId: 14, taskStatus: 'failed', resultVideoUrl: null },
    { ...row, ...coordinate, resultStatus: 'succeeded' },
  ] }
  const revalidate = vi.fn(async () => {})
  const result = await recoverOfficialFile({ ...request(data), decoder, revalidate })
  expect(revalidate).toHaveBeenCalledTimes(3)
  const sha256 = 'sha256:' + createHash('sha256').update(clip).digest('hex')
  expect(result.path).toMatch(/^jubian-official\/video-[a-f0-9]{64}\.mp4$/u)
  expect(result).toEqual({
    ...coordinate, path: result.path, media_type: 'video/mp4',
    bytes: clip.length, sha256, reused: false, fileVerification: 'container_checked', playback: 'decoded', audio: 'decoded',
  })
  expect(JSON.stringify(result)).not.toContain(owner)
  const control = http.mock.calls[0]?.[1]?.signal
  expect(control).toBeInstanceOf(AbortSignal)
  expect(http).toHaveBeenCalledExactlyOnceWith(url, {
    method: 'GET', credentials: 'omit', cache: 'no-store', redirect: 'error', signal: control,
  })
  const saved = join(root, result.path)
  expect(await readFile(saved)).toEqual(clip)
  if (process.platform !== 'win32') expect((await lstat(saved)).mode & 0o777).toBe(0o600)
  expect(await readdir(join(root, 'jubian-official'))).toHaveLength(1)
})

it('keeps decode status unverified when no host decoder is available', async () => {
  const outcome = await recoverOfficialFile(request())
  expect(outcome).toMatchObject({ playback: 'unverified', audio: 'unverified', fileVerification: 'container_checked' })
  expect(await readFile(join(root, outcome.path))).toEqual(clip)
})

it.each([
  null, [], { ...history, scriptId: 13 }, { ...history, storyboardId: 24 }, { ...history, scriptId: '011' },
  { ...history, resultCount: 2 }, { ...history, taskCount: 2 }, { ...history, success: false },
  { ...history, taskCount: 0, resultCount: 0, videos: [] },
  { ...history, resultCount: 2, videos: [row, { ...row, resultId: '9' }] },
  ...[
    { taskId: 34 }, { taskId: Number.MAX_SAFE_INTEGER + 1 }, { scriptId: 12 }, { storyboardId: 24 },
    { taskStatus: 'running' }, { resultStatus: undefined }, { resultStatus: 'failed' }, { taskStatus: undefined },
    { resultVideoUrl: null }, { resultVideoUrl: '' }, { resultVideoUrl: 'bad' }, { resultVideoUrl: origin + '/' },
    { resultVideoUrl: url + '&x-api-key=hidden' }, { resultVideoUrl: url + '\\' },
    { resultVideoUrl: undefined, tosVideoUrl: url }, { results: [{ resultVideoUrl: url }] },
  ].map(change => ({ ...history, videos: [{ ...row, ...change }] })),
])('stops before transfer on incomplete, ambiguous or mismatched history %#', async (data) => {
  await refusal(recoverOfficialFile(request(data)), 'JUBIAN_MCP_FILE_RECEIPT')
  expect(http).not.toHaveBeenCalled()
  expect(await readdir(root)).toEqual([])
})

it.each(['https://unknown.invalid/out', 'http://101.aigc.jubianai.net/out', 'https://user@101.aigc.jubianai.net/out',
  'https://101.aigc.jubianai.net:8000/out', url + '#frag'])('refuses an unsupported media origin or credentials %#', async (value) => {
  await refusal(recoverOfficialFile(request({ ...history, videos: [{ ...row, resultVideoUrl: value }] })), 'JUBIAN_MCP_FILE_TRANSFER')
  expect(http).not.toHaveBeenCalled()
})

it.each([
  () => new Response('expired', { status: 403 }),
  () => new Response(null, { status: 302, headers: { location: url } }),
  () => new Response(clip, { status: 206 }),
  () => new Response(clip, { headers: { 'content-range': 'bytes 0-9/10' } }),
  () => new Response(clip, { headers: { 'content-encoding': 'gzip' } }),
  () => new Response(clip, { headers: { 'content-length': String(clip.length + 1) } }),
  () => new Response(clip, { headers: { 'content-length': String(MEDIA_LIMITS.video + 1) } }),
  () => new Response('not an MP4'),
  () => { throw new Error('private-media-ticket') },
])('stops after one failed or partial media transfer %#', async (response) => {
  http.mockImplementationOnce(async () => response())
  await refusal(recoverOfficialFile(request()), 'JUBIAN_MCP_FILE_TRANSFER')
  expect(http).toHaveBeenCalledTimes(1)
  expect(await readdir(root)).toEqual([])
})

it.each(['header', 'truncated', 'audio-only', 'no-samples', 'bad-sizes', 'damaged-data'])('refuses %s video data', async (kind) => {
  let body = Buffer.from(clip)
  if (kind === 'header') body = body.subarray(0, body.readUInt32BE(0))
  if (kind === 'truncated') body = body.subarray(0, -1)
  if (kind === 'audio-only') body.write('soun', body.indexOf('vide'))
  if (kind === 'no-samples') body.writeUInt32BE(0, body.indexOf('stsz') + 12)
  if (kind === 'bad-sizes') body.writeUInt32BE(clip.length, body.indexOf('stsz') + 16)
  if (kind === 'damaged-data') body.fill(0, body.indexOf('mdat') + 4)
  http.mockResolvedValueOnce(new Response(body))
  await refusal(recoverOfficialFile({ ...request(), ...(kind === 'damaged-data' ? { decoder } : {}) }), 'JUBIAN_MCP_FILE_VIDEO')
  expect(await readdir(root, { recursive: true })).not.toEqual(expect.arrayContaining([expect.stringMatching(/\.(part|mp4)$/u)]))
})

it('does not replace a concurrent or changed download and keeps different owners and tasks separate', async () => {
  const [left, right] = await Promise.all([recoverOfficialFile(request()), recoverOfficialFile(request())])
  expect(left.path).toBe(right.path)
  expect([left.reused, right.reused].sort()).toEqual([false, true])
  const other = await recoverOfficialFile({ ...request(), owner: 'b'.repeat(64) })
  const otherTask = await recoverOfficialFile({ ...request({ ...history, videos: [{ ...row, taskId: 44 }] }), taskId: '44' })
  expect(new Set([left.path, other.path, otherTask.path]).size).toBe(3)
  const target = join(root, left.path)
  const previous = Buffer.alloc(clip.length, 3)
  await writeFile(target, previous)
  await refusal(recoverOfficialFile(request()), 'JUBIAN_MCP_FILE_WORKSPACE')
  expect(await readFile(target)).toEqual(previous)
  expect(await readdir(join(root, 'jubian-official'))).toHaveLength(3)
})

it('refuses a linked workspace, a linked download folder and a linked existing file', async () => {
  const outside = await mkdtemp(join(base, 'outside-'))
  const alias = join(root, 'jubian-official')
  await symlink(outside, alias, 'junction')
  await refusal(recoverOfficialFile({ ...request(), root: alias }), 'JUBIAN_MCP_FILE_WORKSPACE')
  expect(http).not.toHaveBeenCalled()
  await refusal(recoverOfficialFile(request()), 'JUBIAN_MCP_FILE_WORKSPACE')
  expect(await readdir(outside)).toEqual([])
  await unlink(alias)
  const result = await recoverOfficialFile(request())
  const target = join(root, result.path)
  const original = join(outside, 'saved.mp4')
  await link(target, original)
  await refusal(recoverOfficialFile(request()), 'JUBIAN_MCP_FILE_WORKSPACE')
  await unlink(target)
  await symlink(original, target)
  await refusal(recoverOfficialFile(request()), 'JUBIAN_MCP_FILE_WORKSPACE')
  expect((await lstat(target)).isSymbolicLink()).toBe(true)
  expect(await readFile(original)).toEqual(clip)
})

it('rejects a declared audio track when the managed decoder cannot read it', async () => {
  const spawn = decoder.subprocess.spawn.bind(decoder.subprocess)
  const decode = vi.spyOn(decoder.subprocess, 'spawn').mockImplementation(spec =>
    spawn({ ...spec, argv: spec.argv.map(value => value === '0:a:0' ? '0:a:1' : value) }))
  await refusal(recoverOfficialFile({ ...request(), decoder }), 'JUBIAN_MCP_FILE_VIDEO')
  expect(decode).toHaveBeenCalledTimes(2)
  expect(await readdir(join(root, 'jubian-official'))).toEqual([])
})

it('pins the workspace across the transfer and never publishes into a replacement', async () => {
  http.mockImplementationOnce(async () => {
    await rename(root, root + '-before')
    await mkdir(root)
    return new Response(clip)
  })
  await refusal(recoverOfficialFile(request()), 'JUBIAN_MCP_FILE_WORKSPACE')
  expect(await readdir(root)).toEqual([])
})

it('checks the login of a late official receipt before requesting its media', async () => {
  const revoked = new HarnessError('The original login changed.', 'JUBIAN_MCP_OWNER_CHANGED')
  const revalidate = vi.fn<() => Promise<void>>().mockRejectedValue(revoked)
  await expect(recoverOfficialFile({ ...request(), revalidate })).rejects.toBe(revoked)
  expect(revalidate).toHaveBeenCalledTimes(1)
  expect(http).not.toHaveBeenCalled()
  expect(await readdir(root)).toEqual([])
})

it('rejects a late media response before creating a directory when write access was withdrawn in flight', async () => {
  const response = Promise.withResolvers<Response>()
  const sent = Promise.withResolvers<undefined>()
  http.mockImplementationOnce(() => { sent.resolve(undefined); return response.promise })
  const revoked = new OfficialFileError('JUBIAN_MCP_FILE_WORKSPACE')
  let writable = true
  const revalidate = vi.fn(async () => { if (!writable) throw revoked })
  const pending = recoverOfficialFile({ ...request(), revalidate })
  await Promise.race([sent.promise, pending])
  writable = false
  response.resolve(new Response(clip))
  await expect(pending).rejects.toBe(revoked)
  expect(revalidate).toHaveBeenCalledTimes(2)
  expect(http).toHaveBeenCalledTimes(1)
  expect(await readdir(root)).toEqual([])
})

it.each([false, true])('rechecks under the publication lock and removes private input on denial, existing file %s', async (existing) => {
  const prior = existing ? await recoverOfficialFile(request()) : undefined
  http.mockClear()
  const folder = join(root, 'jubian-official')
  const before = prior ? await readdir(folder) : []
  const revoked = new HarnessError('The original workspace grant changed.', 'JUBIAN_MCP_FILE_WORKSPACE')
  const revalidate = vi.fn<() => Promise<void>>().mockResolvedValueOnce().mockResolvedValueOnce().mockImplementationOnce(async () => {
    const files = await readdir(folder)
    expect(files.filter(file => file.endsWith('.mp4'))).toEqual(before)
    expect(files.filter(file => file.endsWith('.lock'))).toHaveLength(1)
    const inputs = files.filter(file => file.endsWith('.part'))
    expect(inputs).toHaveLength(1)
    expect(await readFile(join(folder, inputs[0]!))).toEqual(clip)
    throw revoked
  })
  await expect(recoverOfficialFile({ ...request(), decoder, revalidate })).rejects.toBe(revoked)
  expect(revalidate).toHaveBeenCalledTimes(3)
  expect(http).toHaveBeenCalledTimes(1)
  expect(await readdir(folder)).toEqual(before)
  if (prior) expect(await readFile(join(root, prior.path))).toEqual(clip)
})

it.each([1, 2, 3])('discards a grant that arrives after cancellation during check %i', async (stage) => {
  const entered = Promise.withResolvers<undefined>()
  const reply = Promise.withResolvers<undefined>()
  const controller = new AbortController()
  let attempts = 0
  const revalidate = async () => {
    if (++attempts !== stage) return
    entered.resolve(undefined)
    await reply.promise
  }
  const pending = recoverOfficialFile({ ...request(), revalidate, signal: controller.signal })
  await Promise.race([entered.promise, pending])
  controller.abort(new Error('private-media-ticket'))
  reply.resolve(undefined)
  await refusal(pending, 'ABORTED')
  expect(attempts).toBe(stage)
  expect(http).toHaveBeenCalledTimes(stage === 1 ? 0 : 1)
  expect(await readdir(root, { recursive: true })).toEqual(stage === 3 ? ['jubian-official'] : [])
})

it('redacts unstructured grant errors and never retries them', async () => {
  const revalidate = vi.fn<() => Promise<void>>().mockRejectedValue(new Error('private-media-ticket'))
  await refusal(recoverOfficialFile({ ...request(), revalidate }), 'JUBIAN_MCP_FILE_WORKSPACE')
  expect(revalidate).toHaveBeenCalledTimes(1)
  expect(http).not.toHaveBeenCalled()
})

it('preserves a trusted denial that also cancels the operation while keeping an external abort reason private', async () => {
  const privateReason = new HarnessError('private-media-ticket', 'JUBIAN_MCP_OWNER_CHANGED')
  await refusal(recoverOfficialFile({ ...request(), signal: AbortSignal.abort(privateReason) }), 'ABORTED')
  const controller = new AbortController()
  const denial = new HarnessError('The original login changed.', 'JUBIAN_MCP_OWNER_CHANGED')
  const revalidate = vi.fn<() => Promise<void>>().mockResolvedValueOnce().mockResolvedValueOnce().mockImplementationOnce(async () => {
    controller.abort(denial)
    throw denial
  })
  await expect(recoverOfficialFile({ ...request(), signal: controller.signal, revalidate })).rejects.toBe(denial)
  expect(revalidate).toHaveBeenCalledTimes(3)
  expect(http).toHaveBeenCalledTimes(1)
  expect(await readdir(join(root, 'jubian-official'))).toEqual([])
})

it('does not start a cancelled transfer or publish after an account change', async () => {
  const signal = AbortSignal.abort(new Error('private-media-ticket'))
  await refusal(recoverOfficialFile({ ...request(), signal }), 'ABORTED')
  expect(http).not.toHaveBeenCalled()
  const ownerChange = new AbortController()
  http.mockImplementationOnce(async () => {
    ownerChange.abort('private-media-ticket')
    return new Response(clip)
  })
  await refusal(recoverOfficialFile({ ...request(), signal: ownerChange.signal }), 'ABORTED')
  expect(http).toHaveBeenCalledTimes(1)
  expect(await readdir(root)).toEqual([])
})

it('retains only the temporary input if the decoder cannot confirm shutdown', async () => {
  const spawn = decoder.subprocess.spawn.bind(decoder.subprocess)
  vi.spyOn(decoder.subprocess, 'spawn').mockImplementationOnce((spec) => {
    const handle = spawn(spec)
    const wait = handle.waitForExit.bind(handle)
    handle.waitForExit = async () => { await wait(); return false }
    return handle
  })
  await refusal(recoverOfficialFile({ ...request(), decoder }), 'JUBIAN_MCP_FILE_RETAINED')
  const folder = join(root, 'jubian-official')
  const files = await readdir(folder)
  expect(files).toEqual([expect.stringMatching(/^\.[\da-f-]+\.part$/u)])
  expect(await readFile(join(folder, files[0]!))).toEqual(clip)
})
