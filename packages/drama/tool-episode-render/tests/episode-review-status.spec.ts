import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { episodeReviewDirectory, recordEpisodeReview } from '../src/episode-review-status.ts'

const paths: string[] = []
const alias = vi.hoisted(() => ({ under: '' }))
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>()
  return { ...fs, realpath: async (path: string) => path === alias.under ? join(path, 'redirected') : await fs.realpath(path) }
})
afterEach(async () => {
  alias.under = ''
  await Promise.all(paths.splice(0).map(path => rm(path, { recursive: true, force: true })))
})
async function project() {
  const path = await mkdtemp(join(tmpdir(), 'muse-review-'))
  paths.push(path)
  return path
}
const sha256 = 'a'.repeat(64)
const state = { episode: '26', sha256, status: 'verified', pending: [], working_output: 'working.mp4' } as const
it('records only valid episode and digest pairs, and reopens the existing report directory', async () => {
  const root = await project()
  await expect(episodeReviewDirectory(root, '../27')).rejects.toThrow('无效集号')
  await expect(recordEpisodeReview(root, { ...state, sha256: '../draft' })).rejects.toThrow('无效母版摘要')
  await recordEpisodeReview(root, state)
  const dir = await episodeReviewDirectory(root, '26')
  expect(JSON.parse(await readFile(join(dir, sha256 + '.json'), 'utf8'))).toEqual({ version: 1, ...state })
})
it('surfaces storage failure, conflicting entries and redirected review directories', async () => {
  const root = await project()
  await expect(episodeReviewDirectory(join(root, 'missing'), '01')).rejects.toMatchObject({ code: 'ENOENT' })
  await writeFile(join(root, '_probe'), 'other')
  await expect(episodeReviewDirectory(root, '01')).rejects.toThrow('重定向')
  await rm(join(root, '_probe'))
  await mkdir(join(root, '_probe'))
  alias.under = join(root, '_probe')
  await expect(episodeReviewDirectory(root, '01')).rejects.toThrow('重定向')
})
