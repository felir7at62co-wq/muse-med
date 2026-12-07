import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { episodeReviewDirectory, localTimingCorrection, recordEpisodeReview } from '../src/episode-review-status.ts'
import type { SpeechCoverageFinding, SpeechCoverageReport } from '../src/speech-coverage.ts'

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

const cue = { index: 1, text: '现在做饭', startSeconds: 1, endSeconds: 2 }
const clips = [{ shot: 1, startUs: 0, durationUs: 3_000_000 }]
const timing: SpeechCoverageFinding = {
  kind: 'timing_mismatch', id: 'first-cue', text: cue.text, start_seconds: 1, end_seconds: 2.1,
  word_ids: ['1:1', '1:2'], cue_indexes: [1],
}
const recognized = ['现在', '做饭'].map((text, index) => {
  const start = index === 0 ? 1.45 : 1.65
  const end = index === 0 ? 1.65 : 2.1
  return { id: `1:${index + 1}`, clip_index: 1, word_index: index + 1, shot: 1, text,
    source_start_seconds: start, source_end_seconds: end, start_seconds: start, end_seconds: end }
})
const coverage: SpeechCoverageReport = {
  schema_version: 1, assessment: 'asr_candidate_comparison', listening_verified: false, subtitle_path: 'subtitle.srt',
  subtitle_sha256: sha256, evidence_sha256: sha256, evidence_complete: true, sources: [], words: recognized,
  matches: [], findings: [timing], warnings: [],
}

it('preserves authored overlaps and excludes a proposed correction that would create a new overlap', () => {
  const neighbor = { index: 2, text: '等等', startSeconds: 2, endSeconds: 2.8 }
  expect(localTimingCorrection([cue, neighbor], coverage, clips)).toBeUndefined()
  const unaffectedEarlier = { index: 3, text: '出门了', startSeconds: 0, endSeconds: 0.8 }
  const overlappingEarlier = { index: 4, text: '回来吧', startSeconds: 0.7, endSeconds: 0.9 }
  expect(localTimingCorrection([unaffectedEarlier, overlappingEarlier, cue], coverage, clips)).toBeUndefined()
  const later = { ...neighbor, startSeconds: 2.1 }
  expect(localTimingCorrection([cue, later], coverage, clips)).toMatchObject({ findings: [timing] })
})

it('keeps slices that skip words, cross clips, share a word or disagree with its text pending', () => {
  const first = recognized[0]!, second = recognized[1]!
  const variants: SpeechCoverageReport[] = [
    { ...coverage, findings: [{ ...timing, word_ids: [first.id, 'missing-word'] }] },
    { ...coverage, words: [first, { ...second, clip_index: 2 }] },
    { ...coverage, matches: [{ word_id: second.id, cue_index: 2, text: '做饭', precision: 'word' }] },
    { ...coverage, words: [first, { ...second, text: '做菜' }] },
  ]
  for (const input of variants) expect(localTimingCorrection([cue], input, clips)).toBeUndefined()
})

it('retains a cue if separately normalized tokens do not contain the whole recognized phrase', () => {
  const composed = { ...cue, text: 'Á' }
  const words = [{ ...recognized[0]!, text: 'A' }, { ...recognized[1]!, text: '\u0301' }]
  const findings = [{ ...timing, text: composed.text }]
  expect(localTimingCorrection([composed], { ...coverage, words, findings }, clips)).toBeUndefined()
})
