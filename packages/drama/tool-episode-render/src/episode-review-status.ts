/** Durable episode-scoped review state shared by staging and the final delivery assembler. */
import { lstat, mkdir, realpath } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { speechCoverageTextKey, type SpeechCoverageFinding, type SpeechCoverageReport } from './speech-coverage.ts'
import { formatSrtDocument } from './subtitles.ts'
import type { SubtitleCue, Timeline } from './types.ts'

const MATERIAL_ONSET_MS = 350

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
    if (previous !== undefined && Math.round(cue.startSeconds * 1000) < Math.round(previous.endSeconds * 1000)) return [previous, cue]
    previous = cue
  }
  return undefined
}

function correctionFor(cue: SubtitleCue, finding: SpeechCoverageFinding,
  coverage: Pick<SpeechCoverageReport, 'words' | 'matches'>, clips: Timeline['clips']): SubtitleCue | undefined {
  const first = coverage.words.findIndex(word => word.id === finding.word_ids[0])
  const firstWord = coverage.words[first]
  if (firstWord === undefined || finding.word_ids.length < 2 || cue.text !== finding.text) return
  const clip = clips[firstWord.clip_index - 1]
  const start = Math.round(firstWord.start_seconds * 1000)
  if (clip?.shot !== firstWord.shot || Math.abs(start - Math.round(cue.startSeconds * 1000)) < MATERIAL_ONSET_MS
    || Math.round(cue.startSeconds * 1000) < Math.round(clip.startUs / 1000)
    || Math.round(cue.endSeconds * 1000) > Math.round((clip.startUs + clip.durationUs) / 1000)) return

  const words = coverage.words.slice(first, first + finding.word_ids.length)
  let endSeconds = firstWord.start_seconds
  for (const [index, word] of words.entries()) {
    if (word.id !== finding.word_ids[index] || word.clip_index !== firstWord.clip_index || word.start_seconds < endSeconds) return
    endSeconds = word.end_seconds
  }
  if (words.length !== finding.word_ids.length || start >= Math.round(endSeconds * 1000)
    || start < Math.round(clip.startUs / 1000) || Math.round(endSeconds * 1000) > Math.round((clip.startUs + clip.durationUs) / 1000)
    || coverage.matches.some(match => match.cue_index !== cue.index && finding.word_ids.includes(match.word_id))) return

  const phrase = speechCoverageTextKey(cue.text)
  if (phrase !== speechCoverageTextKey(words.map(word => word.text).join(''))) return
  const heard = coverage.words.filter(word => word.clip_index === firstWord.clip_index).map(word => speechCoverageTextKey(word.text)).join('')
  const occurrence = heard.indexOf(phrase)
  if (occurrence < 0 || occurrence !== heard.lastIndexOf(phrase)) return
  return { ...cue, startSeconds: start / 1000, endSeconds: Math.round(endSeconds * 1000) / 1000 }
}

/**
 * Build a separate time-only SRT for unique, materially shifted cues from the selected shot.
 * @param cues - Original display order and text.
 * @param coverage - Bound word evidence and findings from that SRT.
 * @param clips - Selected timeline clips in playback order.
 * @returns A candidate with the exact findings it needs to resolve, or undefined when all findings need review.
 */
export function localTimingCorrection(cues: readonly SubtitleCue[], coverage: SpeechCoverageReport,
  clips: Timeline['clips']): { subtitle: string; findings: readonly SpeechCoverageFinding[] } | undefined {
  const corrections = new Map<number, { cue: SubtitleCue; finding: SpeechCoverageFinding }>()
  for (const cue of cues) {
    const [finding, extra] = coverage.findings.filter(item => item.cue_indexes.includes(cue.index))
    if (finding?.kind !== 'timing_mismatch' || extra !== undefined || finding.review !== undefined
      || finding.cue_indexes.length !== 1) continue
    const corrected = correctionFor(cue, finding, coverage, clips)
    if (corrected !== undefined) corrections.set(cue.index, { cue: corrected, finding })
  }
  while (corrections.size > 0) {
    const corrected = cues.map(cue => corrections.get(cue.index)?.cue ?? cue)
    const overlap = firstOverlap(corrected)
    if (overlap === undefined) {
      return { subtitle: formatSrtDocument(corrected), findings: [...corrections.values()].map(change => change.finding) }
    }
    const [left, right] = overlap
    if (!corrections.has(left.index) && !corrections.has(right.index)) break
    corrections.delete(left.index)
    corrections.delete(right.index)
  }
  return undefined
}
