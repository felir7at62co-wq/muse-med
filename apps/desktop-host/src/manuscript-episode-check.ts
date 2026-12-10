/** Advisory per-episode length, dialogue time and source-overlap figures for written screenplays; nothing is judged or changed. */
import { manuscriptEpisodeIndex } from './manuscript-materials.ts'
import { classifyScreenplayLine } from './manuscript-transcript-match.ts'
import { timeNotationErrors } from './screenplay-episode-facts.ts'

/** Deployment figures for `episode_check`; the owner's per-episode targets arrive as tool arguments. */
export interface EpisodeCheckLimits {
  /** Spoken Chinese characters per second used to turn dialogue length into a lower bound on screen time. */
  episodeSpeechCharsPerSecond: number
  /** Length of the Chinese-character runs compared between a candidate and its source. */
  overlapShingleChars: number
  /** Shortest line, in Chinese characters, reported when its text appears unchanged in the source. */
  overlapMinLineChars: number
  /** Maximum unchanged-line examples returned per episode; the count stays exact. */
  overlapMaxExamples: number
  /** Maximum wrongly written times returned; the count stays exact. */
  formatMaxMessages: number
}

/** One candidate file's text and identity, as read by the manuscript reader. */
export interface EpisodeCheckDocument {
  path: string
  sha256: string
  text: string
}

/** Optional per-episode targets from the user's or skill's stated standard. */
export interface EpisodeCheckTargets {
  minChars?: number
  maxChars?: number
  minSeconds?: number
  /** Length of the source video in seconds; a time written past it is an error. Absent: no length check. */
  durationSeconds?: number
}

/** One wrongly written time in a checked file. */
export interface EpisodeTimeError {
  path: string
  /** One-based line of the file. */
  line: number
  /** The time as written. */
  text: string
  /** What is wrong and how to write it. */
  problem: string
}

/** Shared runs and unchanged lines of one episode measured against the whole supplied source. */
export interface EpisodeOverlap {
  /** Percent of the episode's dialogue runs that also occur in the source; null when the episode has no runs. */
  dialogue_percent: number | null
  /** Percent of the episode's ▲ action runs that also occur in the source; null when the episode has no runs. */
  action_percent: number | null
  /** Percent over all of the episode's runs. */
  total_percent: number | null
  /** Dialogue or action lines whose Chinese text occurs unchanged as a source line. */
  unchanged_lines: number
  /** The first unchanged lines, one-based in the candidate file. */
  examples: { line: number; kind: 'dialogue' | 'action'; text: string }[]
  /** Maximal stretches of a candidate line made of runs that also occur in the source. */
  shared_spans: number
  /** The first shared stretches with their candidate line, so a small percentage can be traced to its words. */
  span_examples: { line: number; kind: 'dialogue' | 'action'; text: string }[]
}

/** Literal figures for one episode section, or for a whole file without a `第N集` heading. */
export interface EpisodeCheck {
  path: string
  /** Null when the file has no readable episode heading and is measured as one unit. */
  episode: number | null
  start_line: number
  end_line: number
  /** Every Chinese character of the section, heading, speaker names and parenthetical notes included. */
  han_chars: number
  /** Every Chinese character below the `第N集` heading: `han_chars` without the heading's characters. */
  body_han_chars: number
  /** Chinese characters of spoken text, without speaker labels and parenthetical notes. */
  dialogue_chars: number
  /** Chinese characters of ▲ lines. */
  action_chars: number
  /** Chinese characters of speaker labels and parenthetical notes on dialogue lines. */
  label_chars: number
  /** Chinese characters of the `第N集` heading. */
  heading_chars: number
  /** Chinese characters of scene headings such as `1-1 宴会厅 夜 内`. */
  scene_chars: number
  /** Chinese characters of cast lines (`人物：…`). */
  cast_chars: number
  /** Chinese characters of 【】 marker and hook lines. */
  marker_chars: number
  /** Chinese characters of every remaining line, such as other labelled notes. */
  other_chars: number
  dialogue_lines: number
  action_lines: number
  /** `action_chars` ÷ `dialogue_chars` to two decimals; null when the section has no dialogue. */
  action_dialogue_ratio: number | null
  /** Scene headings such as `1-1 宴会厅 夜 内` in the section. */
  scene_count: number
  /** One-based file lines of scene headings whose first number is not this section's episode; empty when the episode is unknown. */
  mismatched_scene_lines: number[]
  /** Dialogue time alone at the configured speaking rate; silent action adds to it. */
  dialogue_seconds: number
  length: 'below' | 'within' | 'above' | 'no_target'
  /** `needs_action_time` means dialogue alone falls short; whether action fills the gap is a reading judgment. */
  seconds: 'meets_minimum' | 'needs_action_time' | 'no_target'
  overlap?: EpisodeOverlap
}

/** Whole-request figures; each episode is reported separately. */
export interface EpisodeCheckResult {
  state: 'measured'
  advisory: true
  /** Version of the counting rules stated in `basis`; reports cite it so figures from different runs can be compared. */
  counting_version: number
  episodes: EpisodeCheck[]
  /**
   * Times written wrongly in the checked files and notes: seconds of 60 or more, a range running backwards, a range ending in
   * total seconds, or a time past the source's length.
   */
  time_errors: EpisodeTimeError[]
  /** Exact number of wrongly written times, also when `time_errors` is cut. */
  time_error_count: number
  totals: {
    episodes: number
    han_chars: number
    body_han_chars: number
    dialogue_chars: number
    action_chars: number
    label_chars: number
    heading_chars: number
    scene_chars: number
    cast_chars: number
    marker_chars: number
    other_chars: number
    /** Whole-request `action_chars` ÷ `dialogue_chars`; null when no section has dialogue. */
    action_dialogue_ratio: number | null
    scene_count: number
    below: number
    within: number
    above: number
    needs_action_time: number
  }
  basis: string
}

/** A passing episode in a brief result: its number, or its file when it has none, and the counts a report cites. */
export type EpisodePassed = ({ episode: number } | { path: string }) & { han_chars: number; body_han_chars: number }

/**
 * Shorten a result checked against targets: `episodes` keeps those that need work, and the rest are listed with
 * their character counts only. A result without targets, or compared with a source, is returned whole, because
 * there the per-episode figures are what was asked for.
 * @param result - Complete measurement.
 * @param targets - Targets the measurement used.
 * @param compared - Whether a source was given.
 * @returns The result to show the model; totals and time errors are unchanged.
 */
export function briefEpisodeCheck(result: EpisodeCheckResult, targets: EpisodeCheckTargets, compared: boolean):
EpisodeCheckResult & { passed?: EpisodePassed[] } {
  if (compared || targets.minChars === undefined && targets.maxChars === undefined && targets.minSeconds === undefined) return result
  const needsWork = (episode: EpisodeCheck) => episode.length === 'below' || episode.length === 'above'
    || episode.seconds === 'needs_action_time' || episode.mismatched_scene_lines.length > 0
  return { ...result, episodes: result.episodes.filter(needsWork),
    passed: result.episodes.filter(episode => !needsWork(episode)).map(({ episode, path, han_chars, body_han_chars }) =>
      ({ ...episode === null ? { path } : { episode }, han_chars, body_han_chars })),
    basis: `${result.basis}本次给了目标，episodes只列要改的集；passed是合格的集，只给han_chars和body_han_chars，要某集的完整分项就不带目标单独量。` }
}

const HAN = /\p{Script=Han}/gu
/** Raised whenever a figure's counting changes, so a cited version names one set of rules. */
const COUNTING_VERSION = 1

function han(text: string): string {
  return (text.normalize('NFKC').match(HAN) ?? []).join('')
}

interface LinePart {
  kind: 'dialogue' | 'action' | 'heading' | 'scene' | 'cast' | 'marker' | 'other'
  /** Speech for dialogue, the ▲ text for action, the whole line otherwise. */
  text: string
  /** Every Chinese character of the line. */
  all: number
}

function partOf(raw: string): LinePart | undefined {
  const line = classifyScreenplayLine(raw)
  if (line.kind === 'blank') return undefined
  const all = han(raw).length
  if (line.kind === 'dialogue') return { kind: 'dialogue', text: han(line.speech), all }
  if (line.kind === 'action') return { kind: 'action', text: han(raw.replace(/^[\s>*#-]*[▲△]/u, '')), all }
  const kind = line.kind === 'episode_heading' ? 'heading' : line.kind === 'scene_heading' ? 'scene'
    : line.kind === 'metadata' && line.cast !== undefined ? 'cast' : line.kind === 'marker' || line.kind === 'hook' ? 'marker' : 'other'
  return { kind, text: han(raw), all }
}

/** Maximal stretches of `text` covered by shingles found in `runs`. */
function sharedSpans(text: string, runs: ReadonlySet<string>, size: number): string[] {
  const chars = Array.from(text), covered = new Array<boolean>(chars.length).fill(false)
  for (let index = 0; index + size <= chars.length; index++) {
    if (runs.has(chars.slice(index, index + size).join(''))) for (let offset = 0; offset < size; offset++) covered[index + offset] = true
  }
  const spans: string[] = []
  let start = -1
  for (let index = 0; index <= chars.length; index++) {
    if (index < chars.length && covered[index] === true) { if (start < 0) start = index; continue }
    if (start >= 0) { spans.push(chars.slice(start, index).join('')); start = -1 }
  }
  return spans
}

function shingles(text: string, size: number): string[] {
  const chars = Array.from(text), result: string[] = []
  for (let index = 0; index + size <= chars.length; index++) result.push(chars.slice(index, index + size).join(''))
  return result
}

interface SourceIndex { runs: Set<string>; lines: Set<string> }

function indexSource(documents: readonly EpisodeCheckDocument[], limits: EpisodeCheckLimits): SourceIndex {
  const runs = new Set<string>(), lines = new Set<string>()
  for (const document of documents) for (const raw of document.text.split(/\r\n|\r|\n/u)) {
    const part = partOf(raw)
    if (part === undefined || part.text.length === 0 || classifyScreenplayLine(raw).kind === 'episode_heading') continue
    for (const run of shingles(part.text, limits.overlapShingleChars)) runs.add(run)
    if ((part.kind === 'dialogue' || part.kind === 'action') && part.text.length >= limits.overlapMinLineChars) lines.add(part.text)
  }
  return { runs, lines }
}

function percent(shared: number, total: number): number | null {
  return total === 0 ? null : Math.round(shared / total * 1000) / 10
}

function ratio(part: number, whole: number): number | null {
  return whole === 0 ? null : Math.round(part / whole * 100) / 100
}

function measure(document: EpisodeCheckDocument, lines: readonly string[], range: { episode: number | null; start: number; end: number },
  targets: EpisodeCheckTargets, limits: EpisodeCheckLimits, source: SourceIndex | undefined): EpisodeCheck {
  let hanChars = 0, dialogueChars = 0, actionChars = 0, labelChars = 0, dialogueLines = 0, actionLines = 0
  const structure = { heading: 0, scene: 0, cast: 0, marker: 0, other: 0 }
  let sceneCount = 0
  const mismatchedScenes: number[] = []
  let unchanged = 0, spanCount = 0
  const runs = { dialogue: { shared: 0, total: 0 }, action: { shared: 0, total: 0 } }
  const examples: EpisodeOverlap['examples'] = [], spanExamples: EpisodeOverlap['span_examples'] = []
  for (let number = range.start; number <= range.end; number++) {
    const part = partOf(lines[number - 1] ?? '')
    if (part === undefined) continue
    hanChars += part.all
    if (part.kind === 'scene') {
      sceneCount += 1
      const first = /(\d+)\s*-\s*\d+/u.exec((lines[number - 1] ?? '').normalize('NFKC'))?.[1]
      if (range.episode !== null && first !== undefined && Number(first) !== range.episode) mismatchedScenes.push(number)
    }
    if (part.kind !== 'dialogue' && part.kind !== 'action') { structure[part.kind] += part.all; continue }
    if (part.kind === 'dialogue') {
      dialogueChars += part.text.length; labelChars += part.all - part.text.length; dialogueLines += 1
    } else {
      actionChars += part.text.length; structure.other += part.all - part.text.length; actionLines += 1
    }
    if (source === undefined) continue
    for (const run of shingles(part.text, limits.overlapShingleChars)) {
      runs[part.kind].total += 1
      if (source.runs.has(run)) runs[part.kind].shared += 1
    }
    for (const span of sharedSpans(part.text, source.runs, limits.overlapShingleChars)) {
      spanCount += 1
      if (spanExamples.length < limits.overlapMaxExamples) spanExamples.push({ line: number, kind: part.kind, text: span })
    }
    if (part.text.length >= limits.overlapMinLineChars && source.lines.has(part.text)) {
      unchanged += 1
      if (examples.length < limits.overlapMaxExamples) examples.push({ line: number, kind: part.kind, text: (lines[number - 1] ?? '').trim() })
    }
  }
  const dialogueSeconds = Math.round(dialogueChars / limits.episodeSpeechCharsPerSecond * 10) / 10
  const hasLength = targets.minChars !== undefined || targets.maxChars !== undefined
  const length = !hasLength ? 'no_target'
    : targets.minChars !== undefined && hanChars < targets.minChars ? 'below'
      : targets.maxChars !== undefined && hanChars > targets.maxChars ? 'above' : 'within'
  const seconds = targets.minSeconds === undefined ? 'no_target' : dialogueSeconds >= targets.minSeconds ? 'meets_minimum' : 'needs_action_time'
  const overlap: EpisodeOverlap | undefined = source === undefined ? undefined : {
    dialogue_percent: percent(runs.dialogue.shared, runs.dialogue.total),
    action_percent: percent(runs.action.shared, runs.action.total),
    total_percent: percent(runs.dialogue.shared + runs.action.shared, runs.dialogue.total + runs.action.total),
    unchanged_lines: unchanged, examples, shared_spans: spanCount, span_examples: spanExamples }
  return { path: document.path, episode: range.episode, start_line: range.start, end_line: range.end, han_chars: hanChars,
    body_han_chars: hanChars - structure.heading,
    dialogue_chars: dialogueChars, action_chars: actionChars, label_chars: labelChars, heading_chars: structure.heading,
    scene_chars: structure.scene, cast_chars: structure.cast, marker_chars: structure.marker, other_chars: structure.other,
    dialogue_lines: dialogueLines, action_lines: actionLines, action_dialogue_ratio: ratio(actionChars, dialogueChars),
    scene_count: sceneCount, mismatched_scene_lines: mismatchedScenes,
    dialogue_seconds: dialogueSeconds, length, seconds, ...overlap === undefined ? {} : { overlap } }
}

/**
 * Count each episode's Chinese characters, dialogue and ▲ action, dialogue time and, with a source, its literal overlap.
 * @param candidates - Written episode files in delivery order; a file with `第N集` headings is measured per heading.
 * @param sources - The base text for the same range, or empty when no overlap is wanted.
 * @param targets - Per-episode character range and minimum seconds from the stated standard, each optional.
 * @param limits - Speaking rate and overlap granularity from deployment configuration.
 * @param notes - Check sheets and notes written beside the screenplay; only their times are checked, they are not measured.
 * @returns Per-episode figures and totals, and every wrongly written time of the candidates and notes with its line; the
 * result never changes or blocks a file.
 */
export function checkEpisodes(candidates: readonly EpisodeCheckDocument[], sources: readonly EpisodeCheckDocument[],
  targets: EpisodeCheckTargets, limits: EpisodeCheckLimits, notes: readonly EpisodeCheckDocument[] = []): EpisodeCheckResult {
  const source = sources.length === 0 ? undefined : indexSource(sources, limits)
  const episodes: EpisodeCheck[] = []
  for (const document of candidates) {
    const lines = document.text.split(/\r\n|\r|\n/u), index = manuscriptEpisodeIndex(lines)
    const ranges = index.episodes.length === 0
      ? [{ episode: null, start: 1, end: lines.length }]
      : index.episodes.map(({ episode, start, end }) => ({ episode, start, end }))
    for (const range of ranges) episodes.push(measure(document, lines, range, targets, limits, source))
  }
  const timeErrors = [...candidates, ...notes].flatMap((document) => {
    const lines = document.text.split(/\r\n|\r|\n/u)
    return timeNotationErrors(lines, targets.durationSeconds).map(error => ({ path: document.path, ...error }))
  })
  const count = (key: 'below' | 'within' | 'above') => episodes.filter(episode => episode.length === key).length
  const dialogueChars = episodes.reduce((sum, episode) => sum + episode.dialogue_chars, 0)
  const actionChars = episodes.reduce((sum, episode) => sum + episode.action_chars, 0)
  return { state: 'measured', advisory: true, counting_version: COUNTING_VERSION, episodes,
    time_errors: timeErrors.slice(0, limits.formatMaxMessages), time_error_count: timeErrors.length,
    totals: { episodes: episodes.length, han_chars: episodes.reduce((sum, episode) => sum + episode.han_chars, 0),
      body_han_chars: episodes.reduce((sum, episode) => sum + episode.body_han_chars, 0),
      dialogue_chars: dialogueChars, action_chars: actionChars,
      label_chars: episodes.reduce((sum, episode) => sum + episode.label_chars, 0),
      heading_chars: episodes.reduce((sum, episode) => sum + episode.heading_chars, 0),
      scene_chars: episodes.reduce((sum, episode) => sum + episode.scene_chars, 0),
      cast_chars: episodes.reduce((sum, episode) => sum + episode.cast_chars, 0),
      marker_chars: episodes.reduce((sum, episode) => sum + episode.marker_chars, 0),
      other_chars: episodes.reduce((sum, episode) => sum + episode.other_chars, 0),
      action_dialogue_ratio: ratio(actionChars, dialogueChars),
      scene_count: episodes.reduce((sum, episode) => sum + episode.scene_count, 0),
      below: count('below'), within: count('within'), above: count('above'),
      needs_action_time: episodes.filter(episode => episode.seconds === 'needs_action_time').length },
    basis: `口径版本${COUNTING_VERSION}（counting_version），报数和验收结论注明这个版本；口径改动会升版本号。只数汉字：han_chars`
      + '是本集全部汉字，含「第N集」标题、说话人、括注、▲行、场次和人物行，和质量标准的量法一致；'
      + 'body_han_chars是去掉「第N集」标题、标题以下的正文汉字，和外部按正文核对的口径对齐；'
      + '分项是dialogue_chars（台词正文）、action_chars（▲行）、label_chars（说话人和括注）、heading_chars（「第N集」标题）、scene_chars（场次行）、'
      + 'cast_chars（人物行）、marker_chars（【】标记和钩子行）、other_chars（其余行），加起来等于han_chars。'
      + 'action_dialogue_ratio是action_chars÷dialogue_chars（▲/台词比值，保留两位，没有台词时为null）；scene_count是场次行数，'
      + 'mismatched_scene_lines列出场次号第一段不是本集集号的行号。'
      + `dialogue_seconds按每秒${limits.episodeSpeechCharsPerSecond}字只算台词时长，无台词的动作和反应另加；needs_action_time表示台词本身不够最短时长，要读正文判断动作能否补足。`
      + (source === undefined ? '' : `重合按${limits.overlapShingleChars}字连续汉字串计，和所给底子全文比；unchanged_lines是汉字至少${limits.overlapMinLineChars}个、与底子某行汉字完全相同的台词或▲行；span_examples列出重合的连续汉字和所在行，百分比小也能找到是哪几个字。`)
      + '时间写法：time_errors逐处列出写错的时间（路径、行号、原文、错在哪），time_error_count是总数；写法是「分:秒」，秒数小于60，范围前小后大且两头都写「分:秒」'
      + (targets.durationSeconds === undefined ? '' : `，不超过原片时长${targets.durationSeconds}秒`)
      + '；有错的逐处改掉再量一次，直到time_error_count为0。'
      + '其余只计量，不改稿、不拦交付。' }
}
