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

/**
 * Create or reopen the episode-local review directory.
 * @param project - Actual local project root.
 * @param episode - Zero-padded episode number used in the project.
 * @returns A verified directory below that root.
 */
export async function episodeReviewDirectory(project: string, episode: string): Promise<string> {
  if (!/^\d{2,}$/u.test(episode)) throw Error('无效集号。')
  let path = project
  for (const part of ['_probe', 'delivery-config', 'episode-reviews', episode]) {
    path = join(path, part)
    try { await mkdir(path) } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
    const info = await lstat(path)
    if (!info.isDirectory() || relative(await realpath(dirname(path)), await realpath(path)) !== part) {
      throw Error('逐集复核目录发生重定向。')
    }
  }
  return path
}

/**
 * Retain the current verdict for precisely one master version.
 * @param project - Actual local project root.
 * @param state - Episode identity, working-master digest and review evidence.
 */
export async function recordEpisodeReview(project: string, state: EpisodeReviewState): Promise<void> {
  if (!/^[a-f0-9]{64}$/u.test(state.sha256)) throw Error('无效母版摘要。')
  const directory = await episodeReviewDirectory(project, state.episode)
  await writeFileAtomic(resolve(directory, state.sha256 + '.json'), JSON.stringify({ version: 1, ...state }, null, 2) + '\n', { mode: 0o600 })
}

function firstOverlap(cues: readonly SubtitleCue[]): readonly [SubtitleCue, SubtitleCue] | undefined {
  let previous: SubtitleCue | undefined
  for (const cue of cues) {
    if (previous !== undefined && cue.startSeconds < previous.endSeconds) return [previous, cue]
    previous = cue
  }
  return undefined
}

/**
 * Shift uniquely recognized cues using word boundaries from a single source clip.
 * @param cues - Existing display cues, in their original order.
 * @param coverage - Word evidence from the selected audio.
 * @param findings - Bound timing differences eligible for correction.
 * @returns A candidate SRT with the original text, or undefined when no safe correction remains.
 */
export function localTimingCorrection(cues: readonly SubtitleCue[], coverage: Pick<SpeechCoverageReport, 'words'>,
  findings: readonly SpeechCoverageFinding[]): string | undefined {
  const corrections = new Map<number, SubtitleCue>()
  for (const finding of findings) {
    if (finding.kind !== 'timing_mismatch' || finding.cue_indexes.length !== 1 || finding.word_ids.length === 0) continue
    const cue = cues.find(item => item.index === finding.cue_indexes[0])
    if (cue === undefined || findings.filter(item => item.kind === 'timing_mismatch' && item.cue_indexes.includes(cue.index)).length !== 1) continue
    const firstWord = coverage.words.find(word => word.id === finding.word_ids[0])
    if (firstWord === undefined) continue
    const first = coverage.words.indexOf(firstWord)
    const words = coverage.words.slice(first, first + finding.word_ids.length)
    if (words.length !== finding.word_ids.length) continue
    let endSeconds = firstWord.start_seconds
    const aligned = words.every((word, index) => {
      const valid = word.id === finding.word_ids[index] && word.clip_index === firstWord.clip_index && word.start_seconds >= endSeconds
      endSeconds = word.end_seconds
      return valid
    })
    if (!aligned) continue
    if (speechCoverageTextKey(words.map(word => word.text).join('')) !== speechCoverageTextKey(cue.text)) continue
    const tokens = words.map(word => speechCoverageTextKey(word.text))
    const duplicate = coverage.words.some((word, index) => index !== first && word.clip_index === firstWord.clip_index
      && index + tokens.length <= coverage.words.length && coverage.words.slice(index, index + tokens.length).every(
      (next, offset) => next.clip_index === firstWord.clip_index && tokens[offset] === speechCoverageTextKey(next.text)))
    if (duplicate) continue
    const startSeconds = firstWord.start_seconds
    if (Math.round(startSeconds * 1000) >= Math.round(endSeconds * 1000)) continue
    corrections.set(cue.index, { ...cue, startSeconds, endSeconds })
  }
  while (corrections.size > 0) {
    const corrected = cues.map(cue => corrections.get(cue.index) ?? cue)
    const overlap = firstOverlap(corrected)
    if (overlap === undefined) return formatSrtDocument(corrected)
    const [left, right] = overlap
    if (!corrections.has(right.index) && !corrections.has(left.index)) break
    corrections.delete(left.index)
    corrections.delete(right.index)
  }
  return undefined
}
