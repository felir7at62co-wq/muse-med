/** Durable episode-scoped review state shared by staging and the final delivery assembler. */
import { lstat, mkdir, realpath } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { speechCoverageTextKey, type SpeechCoverageFinding, type SpeechCoverageReport } from './speech-coverage.ts'
import { formatSrtDocument } from './subtitles.ts'
import type { SubtitleCue } from './types.ts'

/** Identify the episode and exact version whose next action is recorded. */
export interface EpisodeReviewState {
  readonly episode: string
  readonly sha256: string
  readonly status: 'needs_review' | 'repair_required' | 'verified'
  readonly pending: readonly string[]
  readonly working_output: string
  readonly candidate_receipt?: string
  readonly repair_subtitle?: string
}

/** Create the episode-local report directory without following links out of the project. */
export async function episodeReviewDirectory(project: string, episode: string): Promise<string> {
  if (!/^\d{2,}$/u.test(episode)) throw Error('无效集号。')
  let path = project
  for (const part of ['_probe', 'delivery-config', 'episode-reviews', episode]) {
    path = join(path, part)
    try { await mkdir(path) } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
    const info = await lstat(path)
    if (!info.isDirectory() || info.isSymbolicLink() || relative(await realpath(dirname(path)), await realpath(path)) !== part) {
      throw Error('逐集复核目录发生重定向。')
    }
  }
  return path
}

/** Retain the current verdict for precisely one master version. */
export async function recordEpisodeReview(project: string, state: EpisodeReviewState): Promise<void> {
  if (!/^[a-f0-9]{64}$/u.test(state.sha256)) throw Error('无效母版摘要。')
  const directory = await episodeReviewDirectory(project, state.episode)
  await writeFileAtomic(resolve(directory, state.sha256 + '.json'), JSON.stringify({ version: 1, ...state }, null, 2) + '\n', { mode: 0o600 })
}

/** Shift only a uniquely recognized complete cue with real word boundaries from a single clip; keep other cues and all text. */
export function localTimingCorrection(cues: readonly SubtitleCue[], coverage: SpeechCoverageReport,
  findings: readonly SpeechCoverageFinding[]): string | undefined {
  const corrections = new Map<number, SubtitleCue>()
  for (const finding of findings) {
    if (finding.kind !== 'timing_mismatch' || finding.cue_indexes.length !== 1 || finding.word_ids.length === 0) continue
    const cue = cues.find(item => item.index === finding.cue_indexes[0])
    if (cue === undefined || findings.filter(item => item.kind === 'timing_mismatch' && item.cue_indexes.includes(cue.index)).length !== 1) continue
    const first = coverage.words.findIndex(word => word.id === finding.word_ids[0])
    if (first < 0) continue
    const words = coverage.words.slice(first, first + finding.word_ids.length)
    const firstWord = words[0], lastWord = words.at(-1)
    if (firstWord === undefined || lastWord === undefined || words.length !== finding.word_ids.length
      || words.some((word, index) => word.id !== finding.word_ids[index]
      || word.clip_index !== words[0]?.clip_index || (index > 0 && word.start_seconds < (words[index - 1]?.end_seconds ?? 0)))) continue
    if (speechCoverageTextKey(words.map(word => word.text).join('')) !== speechCoverageTextKey(cue.text)) continue
    const tokens = words.map(word => speechCoverageTextKey(word.text))
    const duplicate = coverage.words.some((word, index) => index !== first && word.clip_index === words[0]?.clip_index
      && tokens.every((token, offset) => token === speechCoverageTextKey(coverage.words[index + offset]?.text ?? '')))
    if (duplicate) continue
    const startSeconds = firstWord.start_seconds, endSeconds = lastWord.end_seconds
    if (Math.round(startSeconds * 1000) >= Math.round(endSeconds * 1000)) continue
    corrections.set(cue.index, { ...cue, startSeconds, endSeconds })
  }
  while (corrections.size > 0) {
    const corrected = cues.map(cue => corrections.get(cue.index) ?? cue)
    const overlap = corrected.findIndex((cue, index) => index > 0 && cue.startSeconds < (corrected[index - 1]?.endSeconds ?? 0))
    if (overlap < 0) return formatSrtDocument(corrected)
    const right = corrected[overlap], left = corrected[overlap - 1]
    if (right === undefined || left === undefined) break
    if (!corrections.has(right.index) && !corrections.has(left.index)) break
    corrections.delete(left.index)
    corrections.delete(right.index)
  }
  return undefined
}
