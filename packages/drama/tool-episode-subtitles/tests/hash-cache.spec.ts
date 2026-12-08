/** Digests are read again only after a file's stat changes, and probes of unchanged media start no process. */
import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as RenderSubtitles from '@deepseek-ai/dsh-tool-episode-render/subtitles'
import { afterEach, expect, it, vi } from 'vitest'
import { HASH_CACHE_FILE, HashCache } from '../src/hash-cache.ts'

const roots: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'muse-hash-cache-'))
  roots.push(root)
  return root
}

it('persists digests by stat and memoizes probes by content', async () => {
  const root = await tempRoot()
  const file = join(root, 'shot.mp4')
  await writeFile(file, 'first')
  const cache = await HashCache.load(root)
  const first = await cache.sha256(file)
  const run = vi.fn(async () => ({ code: 0, stdout: '{"streams":[]}', stderr: '' }))
  const toolkit = cache.memoizeProbes({ ffmpeg: 'ffmpeg', ffprobe: 'ffprobe', channel: { run } })
  await toolkit.channel.run('ffprobe', ['-of', 'json', file])
  await toolkit.channel.run('ffprobe', ['-of', 'json', file])
  expect(run).toHaveBeenCalledTimes(1)
  await cache.save()

  const reloaded = await HashCache.load(root)
  await writeFile(file, 'lying')
  const stamp = new Date(Date.now() - 60_000)
  await utimes(file, stamp, stamp)
  expect(await reloaded.sha256(file)).not.toBe(first)
  await writeFile(file, 'first')
  const again = await HashCache.load(root)
  await expect(again.sha256(file)).resolves.toBe(first)
})

it.each(['{', 'null', '7', '{}', '{"files":null,"probes":null}'])('starts empty when the cache has no usable records: %s', async (text) => {
  const root = await tempRoot(), cachePath = join(root, HASH_CACHE_FILE)
  await writeFile(cachePath, text)
  const cache = await HashCache.load(root)
  await cache.save()
  expect(await readFile(cachePath, 'utf8')).toBe(text)

  const file = join(root, 'input')
  await writeFile(file, 'source')
  expect(await cache.sha256(file)).toBe(await RenderSubtitles.fileSha256(file))
})

it('reports filesystem errors reading the cache', async () => {
  const root = await tempRoot()
  await mkdir(join(root, HASH_CACHE_FILE))
  await expect(HashCache.load(root)).rejects.toMatchObject({ code: 'EISDIR' })
})

it('keeps valid rows and combines the entries of independently loaded writers', async () => {
  const root = await tempRoot(), cachePath = join(root, HASH_CACHE_FILE)
  const first = join(root, 'first'), second = join(root, 'second')
  await writeFile(first, 'one')
  await writeFile(second, 'two')
  const { size, mtimeMs, ino } = await stat(first)
  const firstDigest = await RenderSubtitles.fileSha256(first)
  await writeFile(cachePath, JSON.stringify({ files: { [first]: { size, mtimeMs, ino, sha256: firstDigest },
    malformed: { size, mtimeMs, ino, sha256: 'short' }, missing: null }, probes: { broken: 4 } }))
  const hash = vi.spyOn(RenderSubtitles, 'fileSha256')
  const [one, two] = await Promise.all([HashCache.load(root), HashCache.load(root)])
  expect(await one.sha256(first)).toBe(firstDigest)
  expect(hash).not.toHaveBeenCalled()
  const third = join(root, 'third')
  await writeFile(third, 'three')
  const secondDigest = await one.sha256(second), thirdDigest = await two.sha256(third)
  await one.save()
  await two.save()

  const combined = await HashCache.load(root)
  hash.mockClear()
  await expect(Promise.all([combined.sha256(first), combined.sha256(second), combined.sha256(third)]))
    .resolves.toEqual([firstDigest, secondDigest, thirdDigest])
  expect(hash).not.toHaveBeenCalled()
  const persisted: unknown = JSON.parse(await readFile(cachePath, 'utf8'))
  expect(persisted).toMatchObject({ probes: {} })
  expect(persisted).not.toHaveProperty('files.malformed')
  expect(persisted).not.toHaveProperty('files.missing')
})

it('shares an active hash, discards it after a concurrent file change, and accepts the next read', async () => {
  const root = await tempRoot(), file = join(root, 'growing')
  await writeFile(file, 'initial content')
  const cache = await HashCache.load(root)
  const original = RenderSubtitles.fileSha256
  const hash = vi.spyOn(RenderSubtitles, 'fileSha256').mockImplementationOnce(async (...args) => {
    const digest = await original(...args)
    await writeFile(file, 'appended content changes file size')
    return digest
  })
  const first = cache.sha256(file), second = cache.sha256(file)
  await expect(Promise.allSettled([first, second])).resolves.toEqual([
    { status: 'rejected', reason: expect.objectContaining({ message: expect.stringContaining('changed while it was being read') }) },
    { status: 'rejected', reason: expect.objectContaining({ message: expect.stringContaining('changed while it was being read') }) },
  ])
  expect(hash).toHaveBeenCalledTimes(1)
  await expect(cache.sha256(file)).resolves.toBe(await original(file))
})

it('memoizes successful probes, retries failed probes, and passes through other commands', async () => {
  const root = await tempRoot(), file = join(root, 'input')
  await writeFile(file, 'source')
  const cache = await HashCache.load(root)
  const success = { code: 0, stdout: 'metadata', stderr: '' }
  const failed = { code: 1, stdout: '', stderr: 'unavailable' }
  const run = vi.fn<RenderSubtitles.MediaToolkit['channel']['run']>().mockResolvedValue(success).mockResolvedValueOnce(failed)
  const toolkit = cache.memoizeProbes({ ffmpeg: 'ffmpeg', ffprobe: 'ffprobe', channel: { run } })
  await expect(toolkit.channel.run('ffprobe', [file])).resolves.toEqual(failed)
  await expect(toolkit.channel.run('ffprobe', [file])).resolves.toEqual(success)
  await expect(toolkit.channel.run('ffprobe', [file])).resolves.toEqual(success)
  expect(run).toHaveBeenCalledTimes(2)
  await toolkit.channel.run('ffmpeg', ['-version'])
  await toolkit.channel.run('ffprobe', [])
  expect(run.mock.calls.slice(2)).toEqual([['ffmpeg', ['-version']], ['ffprobe', []]])

  await cache.save()
  const reloaded = (await HashCache.load(root)).memoizeProbes({ ...toolkit, channel: { run } })
  await expect(reloaded.channel.run('ffprobe', [file])).resolves.toEqual(success)
  expect(run).toHaveBeenCalledTimes(4)
})
