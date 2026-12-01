import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { episodeReviewDirectory, localTimingCorrection, recordEpisodeReview } from '../src/episode-review-status.ts'
import type { SpeechCoverageFinding, SpeechCoverageWord } from '../src/speech-coverage.ts'
import type { SubtitleCue } from '../src/types.ts'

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
const cue = (index: number, text: string, startSeconds: number, endSeconds: number): SubtitleCue =>
  ({ index, text, startSeconds, endSeconds })
const word = (id: string, text: string, start: number, end: number, clip = 0): SpeechCoverageWord =>
  ({ id, text, start_seconds: start, end_seconds: end, clip_index: clip, shot: 1, word_index: 1,
    source_start_seconds: start, source_end_seconds: end })
const issue = (cue_indexes: number[], word_ids: string[], kind: SpeechCoverageFinding['kind'] = 'timing_mismatch'): SpeechCoverageFinding =>
  ({ id: 'evidence', kind, text: '', start_seconds: 0, end_seconds: 1, word_ids, cue_indexes })
const a = word('a', '今', 1, 2), b = word('b', '天', 2, 3)
const c = cue(1, '今天', 0, 1)
it('requires a single complete, unambiguous, ordered recognition span in the same clip', () => {
  const inputs: [SpeechCoverageWord[], SpeechCoverageFinding[]][] = [
    [[a,b], [issue([1], ['a'], 'subtitle_without_recognition')]], [[a,b], [issue([1,2], ['a'])]],
    [[a,b], [issue([1], [])]], [[a,b], [issue([2], ['a'])]], [[a,b], [issue([1], ['a']),issue([1], ['b'])]],
    [[a,b], [issue([1], ['missing'])]], [[a], [issue([1], ['a','b'])]], [[a,b], [issue([1], ['a','c'])]],
    [[a,{ ...b,clip_index: 1 }], [issue([1], ['a','b'])]], [[a,{ ...b,start_seconds: 1.5 }], [issue([1], ['a','b'])]],
    [[a,b], [issue([1], ['a'])]], [[a,b,{ ...a,id: 'c' },{ ...b,id: 'd' }], [issue([1], ['a','b'])]],
    [[word('a','今天',1.00001,1.0001)], [issue([1], ['a'])]],
  ]
  for (const [words, findings] of inputs) expect(localTimingCorrection([c], { words }, findings)).toBeUndefined()
  const words = [a,b,{ ...a,id: 'c' },{ ...b,id: 'd',clip_index: 1 }]
  expect(localTimingCorrection([c], { words }, [issue([1], ['a','b'])])).toContain('00:00:01,000 --> 00:00:03,000')
})
it('withdraws only the repairs that would overlap their neighbours', () => {
  const second = cue(2,'好',3,4), third = cue(3,'走',5,6)
  const inputs: [SubtitleCue[], SpeechCoverageWord[], SpeechCoverageFinding[]][] = [
    [[c,second], [word('a','今天',2,3.5)], [issue([1],['a'])]],
    [[c,second], [word('b','好',0.9,2.5)], [issue([2],['b'])]],
    [[c,cue(2,'好',0.5,2),third], [word('c','走',6,7)], [issue([3],['c'])]],
  ]
  for (const [cues,words,findings] of inputs) expect(localTimingCorrection(cues,{ words },findings)).toBeUndefined()
  expect(localTimingCorrection([c,second,third], { words: [word('a','今天',2,3.5),word('c','走',6,7)] },
    [issue([1],['a']),issue([3],['c'])])).toContain('00:00:06,000 --> 00:00:07,000')
})
