/**
 * Build one episode's subtitle from a recognition alignment.
 *
 * `prepare` consumes an SRT and `render` burns it; this module is the step that
 * produces that SRT. The line plan says what each shot says and the alignment
 * document says when — the two are checked against each other, and only then do
 * the cues land on the episode clock. The words in a cue are always the script's.
 *
 * A shot whose alignment speaks while the plan declares no line for it is
 * reported rather than silently dropped, because that is how a delivery loses a
 * line. Missing alignment is returned for Muse to review without inventing timing.
 * An incomplete attempt with no usable cues writes only its review, preserving
 * existing subtitles and candidates rather than publishing an empty replacement.
 *
 * @module @deepseek-ai/dsh-tool-episode-render/cues
 */

import { mkdir, rm } from 'node:fs/promises'
import { dirname } from 'node:path'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { z as schema } from 'zod'
import { fileSha256 } from './cache.ts'
import { parseShotManifest, readJsonDocument, resolveShots } from './prepare.ts'
import type { ResolvedShot } from './prepare.ts'
import { ALIGNED_STRATEGY, cueRateFindings, effectiveCharacterCount, parseAlignment, parseLinePlan,
  placeAlignedCues } from './speech.ts'
import type { AlignedShot, CueRateFinding, ShotPlacement } from './speech.ts'
import { speechCoverageTextKey } from './speech-coverage.ts'
import { formatSrtDocument, subtitleBlockPath, subtitleTextWarnings } from './subtitles.ts'
import { deliveryPolicyFor, readProjectDelivery } from './delivery-policy.ts'
import { appendClips } from './timeline.ts'
import { writeSubtitleClock } from './subtitle-clock.ts'
import { isLocalDialoguePatchOutput } from './source-qa.ts'
import type { MediaToolkit, SpeechObservation, SubtitleCue, Timeline } from './types.ts'

/** Everything one cue build needs. */
export interface CueBuildInput {
  /** The binaries and channel to use, or a stub in tests. */
  readonly toolkit: MediaToolkit
  /** Absolute project root. */
  readonly project: string
  /** Two-digit episode number. */
  readonly episode: string
  /** Absolute path of the shot-sources manifest. */
  readonly shotsPath: string
  /** Absolute path of the per-shot line plan. */
  readonly linesPath: string
  /** Absolute path of the per-shot alignment document. */
  readonly alignmentPath: string
  /** Absolute path of the SRT to write. */
  readonly subtitleSrt: string
  /** Require the alignment to bind every selected audio file to its exact bytes. */
  readonly requireSourceHashes?: true
}

/** One alignment observation: which check it belongs to, what is wrong, and what to do. */
export interface CueDefect {
  /** The report check this defect fails. */
  readonly id: 'subtitle_line_coverage' | 'subtitle_timing'
  /** What was measured and why it needs review. */
  readonly detail: string
  /** The correction the caller should make. */
  readonly fix: string
}

/** What one cue build produced. */
export interface BuiltCues {
  /** The shots the timing came from, in shot order. */
  readonly shots: readonly ResolvedShot[]
  /** The timeline the cues were placed on, laid out from probed durations. */
  readonly timeline: Timeline
  /** One placement per shot, in shot order. */
  readonly placements: readonly ShotPlacement[]
  /** The cues written, numbered from 1. */
  readonly cues: readonly SubtitleCue[]
  /** Absolute paths this call created or overwrote, in write order. */
  readonly written: readonly string[]
  /** One entry per advisory finding: the delivery would lose, invent, or mistime a line. */
  readonly failures: readonly CueDefect[]
  /** One Chinese line per non-blocking observation. */
  readonly warnings: readonly string[]
  readonly speechObservations: SpeechObservation[]
  readonly observedAudio: ReadonlyMap<number, string>
}

const token = schema.string().regex(/^[\p{L}\p{N}]+$/u)
const measured = schema.object({ start: schema.number().nonnegative(), end: schema.number().positive() })
const speechDetails = schema.object({
  extra: schema.array(measured.extend({ text: token })).default([]),
  missing: schema.array(schema.object({ line: schema.int().positive(), text: token })).default([]),
  differences: schema.array(measured.extend({ line: schema.int().positive(), script: token, recognized: token })).default([]),
})

function observeSpeech(shot: number, lines: readonly string[] | undefined, aligned: AlignedShot | undefined,
  bound: boolean, offset: number, duration: number): SpeechObservation[] {
  const window = (start: number, end: number) => ({ shot, start_seconds: Number((offset + start).toFixed(6)),
    end_seconds: Number((offset + end).toFixed(6)) })
  const unknown: SpeechObservation[] = [{ ...window(0, duration), kind: 'unverified', timing: 'shot_window',
    next: '先核对本镜台词计划、所选原声与同版字词记录，证据不足不能判定静音或错音。' }]
  if (!bound || !aligned || !lines || lines.length !== aligned.cues.length
    || lines.some((text, index) => !text.trim() || text !== aligned.cues[index]?.text)) return unknown
  const parsed = speechDetails.safeParse(aligned.observation ?? {})
  if (!parsed.success) return unknown
  const { extra, missing, differences } = parsed.data
  const strategy = extra.length ? 'unmapped_speech' : missing.length ? 'missing_script_speech'
    : lines.length ? ALIGNED_STRATEGY : 'no_lines'
  if (strategy !== aligned.strategy) return unknown
  const valid = (start: number, end: number) => start >= 0 && start < end && end <= duration
  const scriptCue = (line: number, text: string) => {
    const cue = aligned.cues[line - 1]
    return cue && valid(cue.startSeconds, cue.endSeconds)
      && speechCoverageTextKey(cue.text).includes(speechCoverageTextKey(text)) ? cue : undefined
  }
  const results: SpeechObservation[] = []
  for (const item of extra) {
    if (!valid(item.start, item.end)) return unknown
    results.push({ ...window(item.start, item.end), kind: lines.length ? 'extra_words' : 'unplanned_words',
      timing: 'word', next: '复听本镜这段未映射字词，区分对白、旁白、电话和背景声，不据此认人或重买。' })
  }
  for (const item of missing) {
    const cue = scriptCue(item.line, item.text)
    if (!cue) return unknown
    results.push({ ...window(cue.startSeconds, cue.endSeconds), kind: 'missing_words', line: item.line,
      timing: 'line_window', next: '转写可能漏词，按本句窗口对照原声与剧本复听；不是漏词的精确时码。' })
  }
  for (const item of differences) {
    const cue = scriptCue(item.line, item.script)
    if (!cue || !valid(item.start, item.end) || item.start >= cue.endSeconds || item.end <= cue.startSeconds
      || item.script === item.recognized) return unknown
    results.push({ ...window(item.start, item.end), kind: 'word_difference', line: item.line,
      timing: 'word', next: '复听本镜这处转写与剧本的差异，先区分识别误差和实际读音。' })
  }
  return results
}

/**
 * Place every shot's declared lines on the episode clock and write the SRT.
 *
 * The plan is read rather than composed: a line's text and its split into cues
 * are the shot script's decisions, and the alignment only says when they happen.
 * @param input - The resolved call.
 * @returns The timeline, the per-shot placements, the written cues, and the reported defects.
 * @throws {Error} When the manifest, the plan, or the alignment document is unusable.
 */
export async function buildEpisodeCues(input: CueBuildInput): Promise<BuiltCues> {
  const review = `${input.subtitleSrt}.review.txt`
  await mkdir(dirname(input.subtitleSrt), { recursive: true })
  await writeFileAtomic(review, '本次自动对齐尚未完成；旧字幕可能不适用于当前视频。\n', { mode: 0o600, dirMode: 0o700 })
  const delivery = await readProjectDelivery(input.project, undefined, false, undefined, 'subtitle-timing')
  const rows = parseShotManifest(await readJsonDocument(input.shotsPath, '成片清单'), input.shotsPath)
  const plan = parseLinePlan(await readJsonDocument(input.linesPath, '台词计划'), input.linesPath)
  const aligned = new Map(parseAlignment(await readJsonDocument(input.alignmentPath, '对齐文档'),
    input.alignmentPath).map(row => [row.shot, row]))
  const shots = await resolveShots(input.toolkit, input.project, rows, delivery.fps)
  const timeline = { ...appendClips(shots.map(shot => shot.durationUs)), delivery }
  const planned = new Map(plan.map(row => [row.shot, row.lines]))

  const placements: ShotPlacement[] = []
  const failures: CueDefect[] = []
  const speechObservations: SpeechObservation[] = []
  const observedAudio = new Map<number, string>()
  const warnings: string[] = [...deliveryPolicyFor(delivery).warnings]
  const alignedAudio = new Map<number, string | undefined>()
  let cursorUs = 0
  for (const shot of shots) {
    const durationSeconds = shot.durationUs / 1_000_000
    const startSeconds = cursorUs / 1_000_000
    cursorUs += shot.durationUs
    const lines = planned.get(shot.source.shot) ?? []
    const recognized = aligned.get(shot.source.shot)
    const recognizedCues = recognized?.cues ?? []
    const sourceSha256 = recognized?.sourceSha256
    const deferred = input.requireSourceHashes || isLocalDialoguePatchOutput(input.project, shot.audio)
    const observationSource = recognized?.observation?.source
    const actual = deferred ? undefined : sourceSha256 !== undefined ? await fileSha256(shot.audio)
      : typeof observationSource === 'string' ? await fileSha256(shot.audio).catch(() => undefined) : undefined
    if (!input.requireSourceHashes) {
      const bound = actual !== undefined && (observationSource === undefined ? actual === sourceSha256
        : actual === observationSource && sourceSha256 === undefined)
      const findings = observeSpeech(shot.source.shot, planned.get(shot.source.shot), recognized, bound, startSeconds, durationSeconds)
      speechObservations.push(...findings)
      if (bound && findings.some(item => item.kind !== 'unverified')) observedAudio.set(shot.source.shot, actual)
    }
    if (deferred) {
      alignedAudio.set(shot.source.shot, sourceSha256)
    } else if (sourceSha256 !== undefined) {
      if (sourceSha256 !== actual) {
        failures.push({ id: 'subtitle_line_coverage',
          detail: `镜头 ${String(shot.source.shot)} 的对齐来源与当前所选声音不一致。`,
          fix: '请对本镜实际使用的原声取得同源字词时间后再重跑，不沿用另一版的时码。' })
        continue
      }
      alignedAudio.set(shot.source.shot, sourceSha256)
    }
    if (lines.length === 0) {
      if (recognized === undefined) {
        failures.push({
          id: 'subtitle_line_coverage',
          detail: `镜头 ${String(shot.source.shot)} 没有声明台词，但对齐文档缺少无发声核对结果。`,
          fix: '对该镜选定原视频取得同源转写或无发声收据，再用 align_subtitles.py 生成 no_lines 对齐记录。',
        })
        continue
      }
      if (recognized.strategy === 'unmapped_speech') {
        failures.push({
          id: 'subtitle_line_coverage',
          detail: `镜头 ${String(shot.source.shot)} 没有声明台词，但对齐文档识别到未映射发声。`,
          fix: '先核对本镜同源字词记录并复听原声；确有台词时再补齐计划并对齐。',
        })
        continue
      }
      if (recognizedCues.length === 0 && recognized.strategy === 'no_lines') continue
      if (recognizedCues.length === 0) {
        failures.push({
          id: 'subtitle_line_coverage',
          detail: `镜头 ${String(shot.source.shot)} 没有声明台词，但对齐文档没有可信的 no_lines 标记。`,
          fix: '对该镜选定原视频取得同源转写或无发声收据，再用 align_subtitles.py 生成 no_lines 对齐记录。',
        })
        continue
      }
      failures.push({
        id: 'subtitle_line_coverage',
        detail: `镜头 ${String(shot.source.shot)} 的对齐文档里有 ${String(recognizedCues.length)} 段识别结果，`
          + '但台词计划里没有它的台词，这一镜说的话会变成没有字幕的语音。',
        fix: `把该镜的台词补进 ${input.linesPath}，或确认这一镜本就不该有台词。`,
      })
      continue
    }
    if (recognized === undefined) {
      failures.push({
        id: 'subtitle_line_coverage',
        detail: `镜头 ${String(shot.source.shot)} 声明了 ${String(lines.length)} 条台词，`
          + '但对齐文档里没有这一镜的时间。',
        fix: `对 ${shot.video} 重跑一次语音识别，把这一镜的结果补进 ${input.alignmentPath}；`
          + '不要用估算时间给这一镜排字幕。',
      })
      continue
    }
    if (recognized.strategy !== ALIGNED_STRATEGY) {
      // A missing label is not a verified one: the only document this pass trusts is
      // the one the aligner writes, and that one always states the strategy it placed
      // each shot with. Absence means the file came from somewhere else, so its times
      // are reported as unverified instead of being taken as recognition output.
      failures.push({
        id: 'subtitle_line_coverage',
        detail: `镜头 ${String(shot.source.shot)} 的对齐来源未验证：`
          + `${recognized.strategy === undefined ? '文档没有标 strategy' : `标着 ${recognized.strategy}`}，`
          + '不是 align_subtitles.py 写出的整镜锚定结果。',
        fix: '先核对本镜已有同源转写与剧本；保留疑点，必要时用 align_subtitles.py 重新对齐取得 asr_aligned 实测锚点。',
      })
      continue
    }
    const placement = placeAlignedCues(shot.source.shot, lines, recognized.cues, startSeconds, durationSeconds)
    placements.push(placement)
    if (recognized.scriptTextDifferenceCount !== undefined) {
      warnings.push(`镜头 ${shot.source.shot} 有 ${recognized.scriptTextDifferenceCount} 处转写与剧本文字不同。`
        + '字幕保留剧本原文，请按对齐记录定位并核听实际发音。')
    }
    if (placement.defect !== '') {
      failures.push({
        id: 'subtitle_line_coverage',
        detail: placement.defect,
        fix: '复核该镜成片是否真的读了这句台词；确认后重跑识别，让对齐与台词计划指向同一版台词。',
      })
    }
  }

  const unknown = plan
    .filter(row => !shots.some(shot => shot.source.shot === row.shot))
    .map(row => row.shot)
  if (unknown.length > 0) {
    failures.push({
      id: 'subtitle_line_coverage',
      detail: `台词计划里的镜头 ${unknown.join('、')} 不在成片清单里。`,
      fix: '请确认镜头号写对，或把这些镜头补进成片清单后重跑。',
    })
  }
  const unknownAligned = [...aligned.keys()].filter(shot => !shots.some(row => row.source.shot === shot))
  if (unknownAligned.length > 0) {
    warnings.push(`对齐文档里的镜头 ${unknownAligned.join('、')} 不在成片清单里，已忽略。`)
  }

  const placed = placements.flatMap(placement => placement.cues)
  const clipStarts = new Map(timeline.clips.map(clip => [clip.shot, clip.startUs / 1_000_000]))
  const findings: CueRateFinding[] = cueRateFindings(placed, clipStarts)
  for (const finding of findings) {
    const detail = `镜头 ${String(finding.shot)} 的“${finding.text}”要求 ${finding.charactersPerSecond.toFixed(1)} 字/秒`
      + `（${String(effectiveCharacterCount(finding.text))} 字），`
    if (finding.impossible) {
      failures.push({
        id: 'subtitle_timing',
        detail: `${detail}超过可读上限，观众来不及看。`,
        fix: '请复核该镜时长与台词切分：把这条台词拆到更多镜头，或延长该镜后重做。',
      })
    } else {
      warnings.push(`${detail}偏快，请试听复核。`)
    }
  }
  const cues: SubtitleCue[] = placed.map((cue, index) => ({
    index: index + 1,
    startSeconds: cue.startSeconds,
    endSeconds: cue.endSeconds,
    text: cue.text,
  }))
  const textWarnings = subtitleTextWarnings(cues)
  warnings.push(...textWarnings)
  const draft = failures.length > 0 || textWarnings.length > 0
  const target = draft ? `${input.subtitleSrt}.draft.srt` : input.subtitleSrt
  const observations = [...failures.map(item => `${item.detail} ${item.fix}`), ...textWarnings]
  const emptyCandidate = draft && cues.length === 0
  const written = [review]
  if (emptyCandidate) {
    const notice = '未生成字幕候选：本次没有可用的字幕条目；原字幕、已有候选及其说明均保留，'
      + '请核对本次对齐诊断后再选择后续使用的版本。'
    warnings.push(notice)
    observations.unshift(notice)
  } else {
    if (draft) warnings.push(`字幕存在待核项，候选已写入 ${target}，没有覆盖原字幕；由 Muse 核听并选择后续使用的版本。`)
    const text = formatSrtDocument(cues)
    const clock = await writeSubtitleClock(target, text, input.episode, shots, alignedAudio)
    await writeFileAtomic(target, text, { mode: 0o600, dirMode: 0o700 })
    written.unshift(target, clock)
  }
  await writeFileAtomic(review, observations.join('\n'), { mode: 0o600, dirMode: 0o700 })
  if (draft && !emptyCandidate) {
    await writeFileAtomic(`${target}.review.txt`, observations.join('\n'), { mode: 0o600, dirMode: 0o700 })
    written.push(`${target}.review.txt`)
  } else if (!draft) await rm(subtitleBlockPath(input.subtitleSrt), { force: true })
  return {
    shots,
    timeline,
    placements,
    cues,
    written,
    failures,
    warnings,
    speechObservations,
    observedAudio,
  }
}
