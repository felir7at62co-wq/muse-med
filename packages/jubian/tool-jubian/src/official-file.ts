/** Recover one file from a host-fetched official storyboard history, without exposing its signed URL. */
import { createHash, randomUUID } from 'node:crypto'
import type { Stats } from 'node:fs'
import { link, lstat, mkdir, open, realpath, unlink } from 'node:fs/promises'
import { isAbsolute, join, relative } from 'node:path'
import { withFileLock } from '@deepseek-ai/dsh-atomic-write'
import { downloadMedia, MEDIA_LIMITS, type DownloadedMedia } from '@deepseek-ai/dsh-jubian-api'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import { z } from 'zod'
import { assertEpisodeFileVersion, hashEpisodeFile } from './episode-delivery.ts'
import { OfficialFileError } from './official-file-error.ts'
import { decodeVideoFile, VideoMediaDrainError, type VideoMediaDecoder } from './video-media-check.ts'

interface Destination {
  readonly root: string
  readonly owner: string
  readonly scriptId: string
  readonly storyboardId: string
  readonly taskId: string
  /** Recheck the original login and the current write grant for root. Throw only redacted HarnessErrors. */
  readonly revalidate: () => Promise<void>
  readonly signal?: AbortSignal
  readonly decoder?: VideoMediaDecoder
}

// Only the Host supplies an exact result URL after the project, episode, task and child agree.
type Recovery = Destination & (
  | { readonly data: unknown; readonly verifiedResult?: never }
  | { readonly verifiedResult: string; readonly data?: never }
)

const id = z.union([z.int().positive(), z.string().regex(/^[1-9][0-9]{0,39}$/u)]).transform(String)

// Only the empty list has a captured reply. Accept a flat, fully identified history
// and stop on other layouts until an actual nonempty result establishes their fields.
const history = z.strictObject({
  scriptId: id, storyboardId: id, taskCount: z.int().positive(), resultCount: z.int().positive(),
  videos: z.array(z.strictObject({
    scriptId: id.optional(), storyboardId: id.optional(), taskId: id, resultId: id.optional(), subTaskId: id.optional(),
    taskStatus: z.string(), resultStatus: z.string().optional(), resultVideoUrl: z.string().max(16384).nullable(),
  })),
})

function validLink(value: string): string {
  const url = URL.parse(value)
  if (!url || url.pathname === '/'
    || /[\s\\]/u.test(value) || [...url.searchParams.keys()].some(key => /^(?:x-)?api[-_]?key$|^authorization$/iu.test(key))) {
    throw new OfficialFileError('JUBIAN_MCP_FILE_RECEIPT')
  }
  if (url.protocol !== 'https:' || url.username || url.password) throw new OfficialFileError('JUBIAN_MCP_FILE_TRANSFER')
  return value
}

function receiptUrl(input: Recovery): string {
  if (input.verifiedResult !== undefined) return validLink(input.verifiedResult)
  const { scriptId, storyboardId, taskId } = input
  const parsed = history.safeParse(input.data)
  const invalid = new OfficialFileError('JUBIAN_MCP_FILE_RECEIPT')
  if (!parsed.success || parsed.data.scriptId !== scriptId || parsed.data.storyboardId !== storyboardId) throw invalid
  const { videos, taskCount, resultCount } = parsed.data
  if (videos.length !== resultCount || new Set(videos.map(row => row.taskId)).size !== taskCount
    || videos.some(row => (row.scriptId !== undefined && row.scriptId !== scriptId)
      || (row.storyboardId !== undefined && row.storyboardId !== storyboardId))) throw invalid
  const matches = videos.filter(row => row.taskId === taskId)
  const row = matches[0]
  if (matches.length !== 1 || !row || row.taskStatus !== 'succeeded'
    || row.resultStatus !== 'succeeded' || !row.resultVideoUrl) throw invalid
  return validLink(row.resultVideoUrl)
}

async function transfer(url: string, signal: AbortSignal): Promise<DownloadedMedia> {
  let expected: number | undefined
  try {
    const media = await downloadMedia(url, {
      kind: 'video', signal,
      async fetch(target, options) {
        const response = await fetch(target, { ...options, cache: 'no-store' })
        const length = response.headers.get('content-length')
        const encoding = response.headers.get('content-encoding')
        if (response.status !== 200 || response.redirected || (response.url && response.url !== url)
          || response.headers.has('content-range') || (encoding && encoding.toLowerCase() !== 'identity')
          || (length !== null && (!/^[1-9][0-9]*$/u.test(length) || Number(length) > MEDIA_LIMITS.video))) {
          await response.body?.cancel()
          throw new OfficialFileError('JUBIAN_MCP_FILE_TRANSFER')
        }
        if (length !== null) expected = Number(length)
        return response
      },
    })
    if (expected !== undefined && media.bytes.byteLength !== expected) throw new OfficialFileError('JUBIAN_MCP_FILE_TRANSFER')
    return media
  } catch {
    throw new OfficialFileError('JUBIAN_MCP_FILE_TRANSFER')
  }
}

/** Require complete box lengths, a video track and media data even without a Host decoder. */
function checkContainer(bytes: Uint8Array): { hasAudio: boolean } {
  const invalid = new OfficialFileError('JUBIAN_MCP_FILE_VIDEO')
  const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let remaining = 65536
  function* boxes(parent: Buffer): Generator<{ type: string; body: Buffer }> {
    for (let start = 0; start < parent.length;) {
      if (--remaining < 0 || parent.length - start < 8) throw invalid
      const size = parent.readUInt32BE(start)
      // The shared byte limit is below 4 GiB. Require explicit sizes for every inspected box.
      if (size < 8 || size > parent.length - start) throw invalid
      yield { type: parent.toString('latin1', start + 4, start + 8), body: parent.subarray(start + 8, start + size) }
      start += size
    }
  }
  function children(parent: Buffer, ...names: string[]): Buffer[] {
    return names.reduce<Buffer[]>((parents, type) =>
      parents.flatMap(item => [...boxes(item)].filter(box => box.type === type).map(box => box.body)), [parent])
  }
  const movies = children(view, 'moov')
  const dataBytes = children(view, 'mdat').reduce((total, data) => total + data.length, 0)
  if (movies.length !== 1 || !movies[0] || !dataBytes) throw invalid
  let videoBytes = 0
  let hasAudio = false
  for (const media of children(movies[0], 'trak', 'mdia')) {
    const handlers = children(media, 'hdlr')
    if (handlers.length !== 1 || !handlers[0]) throw invalid
    const handler = handlers[0].toString('latin1', 8, 12)
    if (handler === 'soun') hasAudio = true
    if (handler !== 'vide') continue
    const tables = children(media, 'minf', 'stbl', 'stsz')
    const sizes = tables[0]
    if (tables.length !== 1 || !sizes || sizes.length < 12) throw invalid
    const count = sizes.readUInt32BE(8)
    const fixed = sizes.readUInt32BE(4)
    if (!count || count > dataBytes || sizes.length !== 12 + (fixed === 0 ? count * 4 : 0)) throw invalid
    if (fixed) videoBytes += count * fixed
    else {
      for (let pos = 12; pos < sizes.length; pos += 4) {
        const size = sizes.readUInt32BE(pos)
        if (!size) throw invalid
        videoBytes += size
      }
    }
  }
  if (!videoBytes || videoBytes > dataBytes) throw invalid
  return { hasAudio }
}

function exists(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'EEXIST'
}

function sameEntry(left: Stats, right: Pick<Stats, 'ino' | 'dev'>): boolean {
  return left.dev === right.dev && left.ino === right.ino
}

async function directory(path: string, original?: Stats): Promise<Stats> {
  const entry = await lstat(path)
  if (!entry.isDirectory() || (original && !sameEntry(entry, original)) || relative(path, await realpath(path)) !== '') {
    throw new OfficialFileError('JUBIAN_MCP_FILE_WORKSPACE')
  }
  return entry
}

async function save(input: Recovery, media: DownloadedMedia, workspace: Stats, signal: AbortSignal) {
  const { root, owner, scriptId, storyboardId, taskId, decoder } = input
  const { hasAudio } = checkContainer(media.bytes)
  const identity = createHash('sha256').update(JSON.stringify([owner, scriptId, storyboardId, taskId, media.sha256])).digest('hex')
  const name = 'video-' + identity + '.mp4'
  const folder = join(root, 'jubian-official')
  const path = join(folder, name)
  await input.revalidate()
  await directory(root, workspace)
  signal.throwIfAborted()
  try { await mkdir(folder, { mode: 0o700 }) }
  catch (error) { if (!exists(error)) throw error }
  const parent = await directory(folder)
  const temporary = join(folder, '.' + randomUUID() + '.part')
  signal.throwIfAborted()
  const handle = await open(temporary, 'wx', 0o600)
  let owned: Stats | undefined
  let cleanup = true
  async function discard(): Promise<void> {
    if (!cleanup) return
    cleanup = false
    try {
      await directory(folder, parent)
      if (!owned || !sameEntry(owned, await lstat(temporary))) throw new OfficialFileError('JUBIAN_MCP_FILE_RETAINED')
      await unlink(temporary)
    } catch {
      throw new OfficialFileError('JUBIAN_MCP_FILE_RETAINED')
    }
  }
  try {
    try {
      owned = await handle.stat()
      await handle.writeFile(media.bytes, { signal })
      await handle.sync()
    } finally { await handle.close() }
    await directory(folder, parent)
    const captured = await hashEpisodeFile(temporary, signal)
    if (!sameEntry(owned, captured) || captured.bytes !== media.bytes.byteLength || 'sha256:' + captured.sha256 !== media.sha256) {
      throw new OfficialFileError('JUBIAN_MCP_FILE_WORKSPACE')
    }
    let checks: { video: boolean; audio: boolean } | undefined
    if (decoder) {
      try { checks = await decodeVideoFile(temporary, decoder, signal) }
      catch (error) {
        cleanup = !(error instanceof VideoMediaDrainError)
        throw new OfficialFileError(cleanup ? 'JUBIAN_MCP_FILE_VIDEO' : 'JUBIAN_MCP_FILE_RETAINED')
      }
      if (!checks.video || (hasAudio && !checks.audio)) throw new OfficialFileError('JUBIAN_MCP_FILE_VIDEO')
    }
    await directory(folder, parent)
    // Unlinking the private name changes ctime. Finish it before another recovery hashes this target.
    const reused = await withFileLock(path, async () => {
      await input.revalidate()
      await directory(root, workspace)
      await directory(folder, parent)
      await assertEpisodeFileVersion(captured, signal)
      signal.throwIfAborted()
      let existing = false
      try { await link(temporary, path) }
      catch (error) {
        if (!exists(error)) throw error
        existing = true
      }
      await discard()
      return existing
    }, { signal })
    await directory(folder, parent)
    const saved = await lstat(path)
    if (!saved.isFile() || saved.nlink !== 1 || saved.size !== captured.bytes) throw new OfficialFileError('JUBIAN_MCP_FILE_WORKSPACE')
    if (reused) {
      if ((await hashEpisodeFile(path, signal)).sha256 !== captured.sha256) throw new OfficialFileError('JUBIAN_MCP_FILE_WORKSPACE')
    } else if (!sameEntry(owned, saved) || saved.mtimeMs !== captured.mtimeMs) {
      throw new OfficialFileError('JUBIAN_MCP_FILE_WORKSPACE')
    }
    signal.throwIfAborted()
    return {
      scriptId, storyboardId, taskId, path: 'jubian-official/' + name, media_type: 'video/mp4',
      bytes: saved.size, sha256: media.sha256, reused, fileVerification: 'container_checked',
      playback: checks?.video ? 'decoded' : 'unverified', audio: checks?.audio ? 'decoded' : 'unverified',
    } as const
  } finally {
    await discard()
  }
}

/**
 * Recover one official video in an existing canonical workspace. No prior file is replaced.
 * @param input - Verified owner, workspace, receipt IDs and either the unwrapped history or the verified result of resolveOfficialPackage
 *   from that login. The Host must revalidate the login and workspace grant before transfer, staging and publication.
 *   The optional signal cancels work up to publication. Without a decoder, playback stays unverified.
 *   A configured decoder must read the video and any declared audio track.
 * @returns Workspace-relative file identity and independent video and audio evidence. No approval or billing verdict.
 * @throws The Host's redacted HarnessError on denied access, or OfficialFileError if recovery fails. Cancellation after
 *   publication can leave a complete file. An unconfirmed decoder shutdown retains its private input.
 */
export async function recoverOfficialFile(input: Recovery): ReturnType<typeof save> {
  const { revalidate: checkAccess, ...details } = input
  const signal = details.signal ?? new AbortController().signal
  // The Host can abort and reject with the same denial. Only its explicit rejection is safe to report.
  let denial: HarnessError | undefined
  const request = {
    ...details,
    async revalidate() {
      signal.throwIfAborted()
      try { await checkAccess() }
      catch (error) {
        if (error instanceof HarnessError) denial = error
        throw error
      }
      signal.throwIfAborted()
    },
  }
  try {
    signal.throwIfAborted()
    const url = receiptUrl(request)
    if (!isAbsolute(request.root) || !/^[a-f0-9]{64}$/u.test(request.owner)) throw new OfficialFileError('JUBIAN_MCP_FILE_WORKSPACE')
    const workspace = await directory(request.root)
    await request.revalidate()
    const media = await transfer(url, signal)
    signal.throwIfAborted()
    return await save(request, media, workspace, signal)
  } catch (error) {
    if (error instanceof HarnessError && error === denial) throw error
    if (error instanceof OfficialFileError && error.code === 'JUBIAN_MCP_FILE_RETAINED') throw error
    if (signal.aborted) throw new OfficialFileError('ABORTED')
    if (error instanceof OfficialFileError) throw error
    throw new OfficialFileError('JUBIAN_MCP_FILE_WORKSPACE')
  }
}
