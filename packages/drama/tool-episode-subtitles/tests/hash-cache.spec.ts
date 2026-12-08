/** Digests are read again only after a file's stat changes, and probes of unchanged media start no process. */
import { mkdir, mkdtemp, readFile, rm, rmdir, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileSha256 } from '@deepseek-ai/dsh-tool-episode-render/subtitles'
import { afterEach, expect, it, vi } from 'vitest'
import { HASH_CACHE_FILE, HashCache } from '../src/hash-cache.ts'

vi.mock('@deepseek-ai/dsh-tool-episode-render/subtitles', { spy: true })

const roots: string[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))) })

async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'muse-hash-cache-'))
  roots.push(root)
  return root
}

it('persists digests by stat and memoizes probes by content', async () => {
  const root = await temporaryRoot()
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

it('rebuilds an invalid cache, retaining valid rows when another writer adds a file', async () => {
  const root = await temporaryRoot()
  const storage = join(root, HASH_CACHE_FILE)
  await (await HashCache.load(root)).save()
  await expect(readFile(storage)).rejects.toMatchObject({ code: 'ENOENT' })
  await writeFile(storage, '{')
  await expect(HashCache.load(root)).resolves.toBeInstanceOf(HashCache)
  await writeFile(storage, 'null')
  await expect(HashCache.load(root)).resolves.toBeInstanceOf(HashCache)
  await writeFile(storage, '{}')
  await expect(HashCache.load(root)).resolves.toBeInstanceOf(HashCache)
  await rm(storage)
  await mkdir(storage)
  await expect(HashCache.load(root)).rejects.toMatchObject({ code: 'EISDIR' })
  await rmdir(storage)

  await writeFile(storage, JSON.stringify({ files: { 'bad-file': { sha256: 'invalid' } }, probes: { 'bad-probe': null } }))
  const [first, second] = await Promise.all([HashCache.load(root), HashCache.load(root)])
  const a = join(root, 'a.mp4'), b = join(root, 'b.mp4')
  await Promise.all([writeFile(a, 'first'), writeFile(b, 'second')])
  const [aDigest, bDigest] = await Promise.all([first.sha256(a), second.sha256(b)])
  await Promise.all([first.save(), second.save()])
  const saved = JSON.parse(await readFile(storage, 'utf8')) as { version: number; files: Record<string, { sha256: string }>; probes: object }
  expect(saved.version).toBe(1)
  expect(Object.keys(saved.files).sort()).toEqual([a, b].sort())
  expect(saved.files[a]?.sha256).toBe(aDigest)
  expect(saved.files[b]?.sha256).toBe(bDigest)
  expect(saved.probes).toEqual({})
})

it('joins reads of one file and retries after the file changes during hashing', async () => {
  const root = await temporaryRoot()
  const file = join(root, 'shot.mp4')
  await writeFile(file, 'first')
  const cache = await HashCache.load(root)
  const actual = await vi.importActual<typeof import('@deepseek-ai/dsh-tool-episode-render/subtitles')>(
    '@deepseek-ai/dsh-tool-episode-render/subtitles',
  )
  vi.mocked(fileSha256).mockImplementationOnce(async (path, signal) => {
    const digest = await actual.fileSha256(path, signal)
    await writeFile(path, 'new media')
    return digest
  })
  const results = await Promise.allSettled([cache.sha256(file), cache.sha256(file)])
  for (const result of results) {
    if (result.status !== 'rejected') throw new Error('expected the concurrent hash to reject')
    expect(result.reason).toHaveProperty('message', expect.stringContaining('changed while it was being read'))
  }
  await expect(cache.sha256(file)).resolves.toEqual(await actual.fileSha256(file))
})

it('lets non-probe commands through and retries a failed media probe', async () => {
  const root = await temporaryRoot()
  const file = join(root, 'shot.mp4')
  await writeFile(file, 'media')
  const failure = { code: 1, stdout: '', stderr: 'input unreadable' }
  const success = { code: 0, stdout: '{"streams":[]}', stderr: '' }
  const run = vi.fn(async () => success).mockResolvedValueOnce(failure)
  const toolkit = (await HashCache.load(root)).memoizeProbes({ ffmpeg: 'ffmpeg', ffprobe: 'ffprobe', channel: { run } })
  const args = ['-of', 'json', file]
  await expect(toolkit.channel.run('ffprobe', args)).resolves.toEqual(failure)
  await expect(toolkit.channel.run('ffprobe', args)).resolves.toEqual(success)
  await expect(toolkit.channel.run('ffprobe', args)).resolves.toEqual(success)
  await toolkit.channel.run('ffmpeg', ['-version'])
  await toolkit.channel.run('ffprobe', [])
  expect(run.mock.calls).toEqual([['ffprobe', args], ['ffprobe', args], ['ffmpeg', ['-version']], ['ffprobe', []]])
})
