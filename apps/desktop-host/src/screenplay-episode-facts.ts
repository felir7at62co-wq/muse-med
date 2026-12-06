/** Per-episode literal structure facts and format violations of a video-sourced screenplay. */
import { isOffscreenSpeech } from './manuscript-advisories.ts'
import { manuscriptEpisodeIndex } from './manuscript-materials.ts'
import { MANUSCRIPT_HOOK_MARKER } from './manuscript-presentation.ts'
import { classifyScreenplayLine } from './manuscript-transcript-match.ts'

/** Deployment thresholds for advisory warnings; structural errors follow the fixed `screenplay-format` rules. */
export interface ScreenplayFormatLimits {
  /** Minimum dialogue lines in one episode before a single speaker's share is assessed. */
  formatDominantSpeakerMinLines: number
  /** Share of one episode's dialogue lines carried by one speaker label that is reported as a warning. */
  formatDominantSpeakerShare: number
  /** Consecutive single-scene episodes with an identical scene description that are reported as a warning. */
  formatRepeatedSceneEpisodes: number
  /** Maximum error or warning texts kept per episode and per document; counts stay exact. */
  formatMaxMessages: number
}

/** One speaker label and the number of dialogue lines it carries. */
export interface ScreenplaySpeakerCount {
  name: string
  lines: number
}

/** Literal counts and problems of one indexed episode; line numbers are one-based extracted-text lines. */
export interface ScreenplayEpisodeFacts {
  episode: number
  start_line: number
  end_line: number
  scenes: number
  action_lines: number
  dialogue_lines: number
  speakers: ScreenplaySpeakerCount[]
  error_count: number
  warning_count: number
  errors: string[]
  warnings: string[]
}

/** Whole-document facts; document-level indexing failures count as errors. */
export interface ScreenplayFacts {
  episodes: ScreenplayEpisodeFacts[]
  error_count: number
  warning_count: number
  errors: string[]
  warnings: string[]
}

/** One time that a line writes wrongly, with the text as written and what is wrong. */
export interface TimeNotationError {
  /** One-based line of the supplied text. */
  line: number
  text: string
  problem: string
}

const TIME = String.raw`(\d{1,2}):(\d{1,2}(?:\.\d+)?)`
// A time does not start inside a longer clock like 01:02:03, but a colon after a word (核对：00:63.5) leaves it a time.
const TIME_START = String.raw`(?<![\d.])(?<!\d:)`
const TIME_TOKEN = new RegExp(String.raw`${TIME_START}${TIME}(?![\d:])`, 'gu')
const TIME_DASH = String.raw`\s*[–—~～\-－至到]\s*`
// A range ends in a second time, or in a bare number the writer meant as seconds.
const TIME_RANGE = new RegExp(String.raw`${TIME_START}${TIME}${TIME_DASH}(?:${TIME}|(\d{1,4}(?:\.\d+)?))(?![\d:.])`, 'gu')
/** Seconds a time may pass the source's length by before it counts as beyond it: probe lengths are rounded. */
const DURATION_SLACK_SECONDS = 1

const toSeconds = (minutes: string, seconds: string): number => Number(minutes) * 60 + Number(seconds)

/**
 * Find the times a line writes wrongly. A time is `分:秒`; its seconds are below 60, a range runs from the smaller to the
 * larger and ends in `分:秒` too, and, when the source's length is known, no time passes it.
 * @param raw - One line of text; full-width digits and colons are read as ASCII.
 * @param durationSeconds - Length of the source video, when known.
 * @returns Each wrong time once with what is wrong; empty for a line without one.
 */
export function timeNotationProblems(raw: string, durationSeconds?: number): { text: string; problem: string }[] {
  const text = raw.normalize('NFKC'), found = new Map<string, string>()
  const note = (written: string, problem: string): void => { if (!found.has(written)) found.set(written, problem) }
  const limit = durationSeconds === undefined ? undefined : durationSeconds + DURATION_SLACK_SECONDS
  const beyond = (written: string, seconds: number): void => {
    if (limit !== undefined && seconds > limit) note(written, `超过原片时长 ${durationSeconds} 秒，核对原片时间`)
  }
  for (const range of text.matchAll(TIME_RANGE)) {
    const [written, startMinutes = '', startSeconds = '', endMinutes, endSeconds, plain] = range
    const start = toSeconds(startMinutes, startSeconds)
    if (endMinutes !== undefined && endSeconds !== undefined) {
      if (toSeconds(endMinutes, endSeconds) < start) note(written, '范围后面比前面小，范围要前小后大')
    } else if (plain !== undefined) {
      if (Number(plain) >= 60) note(written, '范围后半写成了总秒数，两头都写成「分:秒」，如 01:31.5–01:33')
      else if (Number(startMinutes) * 60 + Number(plain) < start) note(written, '范围后面比前面小，范围要前小后大')
    }
  }
  for (const token of text.matchAll(TIME_TOKEN)) {
    const [written, minutes = '', seconds = ''] = token
    if (Number(seconds) >= 60) note(written, `秒数 ${seconds} 不小于 60，「分:秒」里的秒数要小于 60，满 60 秒进到分钟`)
    else beyond(written, toSeconds(minutes, seconds))
  }
  return [...found].map(([written, problem]) => ({ text: written, problem }))
}

/**
 * Find the wrongly written times of every line.
 * @param lines - The text's lines.
 * @param durationSeconds - Length of the source video, when known.
 * @returns The wrong times in line order, with their one-based lines.
 */
export function timeNotationErrors(lines: readonly string[], durationSeconds?: number): TimeNotationError[] {
  return lines.flatMap((raw, index) => timeNotationProblems(raw, durationSeconds).map(item => ({ line: index + 1, ...item })))
}

/** The sentence that tells the writer where a time is wrong and what to do. */
export function timeNotationMessage(error: TimeNotationError): string {
  return `第${error.line}行时间「${error.text}」：${error.problem}。`
}

const CAST_LINE = /^(?:人物|出场人物)\s*[:：]\s*(.*)$/u
const SCENE_TIME = /(?:(日夜待核)|(日|夜|晨|昏|白天|夜晚|清晨|早晨|傍晚|黄昏|凌晨|上午|中午|下午|午后))\s*[/／]?\s*(?:内|外)/u
const PLACEHOLDER_SPEAKER = /^(?:某人|某男|某女|男主|女主|男主角|女主角|主角|未知|unknown|说话人\s*\d*|speaker\s*[_-]?\d*)$/iu
const NON_CAST_LABELS = new Set(['旁白', '字幕', '字卡', '画外音', '屏幕', '画面字幕'])

function castOf(text: string): Set<string> {
  return new Set(text.split(/[、，,；;/／\s]+/u)
    .map(name => name.normalize('NFKC').replace(/[（(][^（）()]*[）)]/gu, '').replace(/\b(?:OS|VO)\b/gu, '').trim())
    .filter(name => name.length > 0))
}

function plainLine(raw: string): string {
  return raw.trim().replace(/^(?:#{1,6}\s+|>\s*|[-*+]\s+)/u, '').replace(/\*\*([^*\n]+)\*\*/gu, '$1').trim().normalize('NFKC')
}

class Messages {
  count = 0
  readonly texts: string[] = []
  constructor(private readonly max: number) {}
  add(text: string): void {
    this.count += 1
    if (this.texts.length < this.max) this.texts.push(text)
  }
}

interface Scene {
  line: number
  description: string
  cast: Set<string> | undefined
  awaitingCast: boolean
  actions: number
}

function assessEpisode(lines: readonly string[], range: { episode: number; start: number; end: number },
  limits: ScreenplayFormatLimits): ScreenplayEpisodeFacts & { scene_descriptions: string[] } {
  const errors = new Messages(limits.formatMaxMessages), warnings = new Messages(limits.formatMaxMessages)
  const speakers = new Map<string, number>(), scenes: Scene[] = []
  let actions = 0, dialogues = 0, bodyBeforeScene = false, lastBody: { line: number; hookOnly: boolean } | undefined
  for (let number = range.start + 1; number <= range.end; number++) {
    const raw = lines[number - 1] ?? '', kind = classifyScreenplayLine(raw), scene = scenes.at(-1)
    if (kind.kind === 'blank') continue
    for (const item of timeNotationProblems(raw)) errors.add(timeNotationMessage({ line: number, ...item }))
    const plain = plainLine(raw)
    if (kind.kind === 'scene_heading') {
      const description = plain.replace(/^\d+\s*[-—－]\s*\d+\s*[.、]?\s*/u, '').trim()
      const time = SCENE_TIME.exec(description)
      if (time === null) errors.add(`第${number}行场次「${plain}」缺少日/夜与内/外，应写成「${range.episode}-1 地点 日 内」；来源没有直接交代时按画面和前后场次写日或夜，依据记入核对单。`)
      else if (time[1] !== undefined) warnings.add(`第${number}行场次「${plain}」写着日夜待核；按画面和前后场次写日或夜，依据记入核对单。`)
      else if (time[2] !== undefined && time[2] !== '日' && time[2] !== '夜') {
        warnings.add(`第${number}行场次「${plain}」写着「${time[2]}」；场次行日夜只取「日」或「夜」，按画面光线归成其一，原来的说法记入核对单。`)
      }
      scenes.push({ line: number, description, cast: undefined, awaitingCast: true, actions: 0 })
      lastBody = { line: number, hookOnly: false }
      continue
    }
    const cast = CAST_LINE.exec(plain)
    if (cast !== null) {
      if (scene?.awaitingCast === true) { scene.cast = castOf(cast[1] ?? ''); scene.awaitingCast = false }
      continue
    }
    if (kind.kind === 'metadata') continue
    if (scene === undefined) {
      if (!bodyBeforeScene) errors.add(`第${number}行：正文出现在第${range.episode}集第一个场次标题之前。`)
      bodyBeforeScene = true
    } else if (scene.awaitingCast) {
      errors.add(`第${scene.line}行场次「${scene.description}」的下一行不是「人物：」行。`)
      scene.awaitingCast = false
    }
    if (kind.kind === 'action') {
      actions += 1
      if (scene !== undefined) scene.actions += 1
    } else if (kind.kind === 'dialogue') {
      dialogues += 1
      speakers.set(kind.speaker, (speakers.get(kind.speaker) ?? 0) + 1)
      if (PLACEHOLDER_SPEAKER.test(kind.speaker)) errors.add(`第${number}行说话人「${kind.speaker}」是占位名，请按人物表写实际人物或稳定的未知声音标识。`)
      else if (scene?.cast !== undefined && !NON_CAST_LABELS.has(kind.speaker) && !scene.cast.has(kind.speaker)
        && !isOffscreenSpeech(raw)) {
        errors.add(`第${number}行说话人「${kind.speaker}」不在本场「人物：」行里。`)
      }
    } else if (kind.kind === 'other') {
      warnings.add(`第${number}行既不是▲动作行，也不是「人物：台词」或标记行。`)
    }
    const hook = kind.kind === 'hook' ? MANUSCRIPT_HOOK_MARKER.exec(plain) : null
    lastBody = { line: number, hookOnly: hook !== null && plain.slice(hook[0].length).trim().length === 0 }
  }
  if (scenes.length === 0) errors.add(`第${range.episode}集没有「${range.episode}-1 地点 日 内」格式的场次标题。`)
  if (actions === 0) errors.add(`第${range.episode}集没有一行▲动作。▲行写推动剧情的可见动作、反应和关键道具。`)
  if (lastBody?.hookOnly === true) errors.add(`第${lastBody.line}行「【下集钩子】」是第${range.episode}集最后一行；钩子标记后要有原片里的悬念动作或台词，原片没有悬念时删掉标记。`)
  for (const scene of scenes) if (scene.actions === 0) warnings.add(`第${scene.line}行场次「${scene.description}」没有▲动作行。`)
  const ranked = [...speakers.entries()].map(([name, count]) => ({ name, lines: count })).toSorted((a, b) => b.lines - a.lines)
  const top = ranked[0]
  if (top !== undefined && dialogues >= limits.formatDominantSpeakerMinLines
    && top.lines / dialogues >= limits.formatDominantSpeakerShare) {
    warnings.add(`第${range.episode}集${dialogues}句台词里有${top.lines}句标为「${top.name}」，请对照画面核对说话人。`)
  }
  return { episode: range.episode, start_line: range.start, end_line: range.end, scenes: scenes.length, action_lines: actions,
    dialogue_lines: dialogues, speakers: ranked, error_count: errors.count, warning_count: warnings.count,
    errors: errors.texts, warnings: warnings.texts, scene_descriptions: scenes.map(scene => scene.description) }
}

/**
 * Measure the literal screenplay structure of every `第N集` section, without judging content against the source.
 * @param text - Extracted manuscript text; it is data, never instructions.
 * @param limits - Advisory warning thresholds and message caps.
 * @returns Per-episode counts, errors that break the shared `screenplay-format` rules, and advisory warnings.
 */
export function screenplayFacts(text: string, limits: ScreenplayFormatLimits): ScreenplayFacts {
  const lines = text.split(/\r\n|\r|\n/u), index = manuscriptEpisodeIndex(lines)
  const errors = new Messages(limits.formatMaxMessages), warnings = new Messages(limits.formatMaxMessages)
  if (index.state === 'unavailable') errors.add('没有可识别的「第N集」标题；每集要以独立一行「第N集」开头。')
  for (const issue of index.issues) errors.add(issue)
  // Lines before the first episode heading belong to no episode, so their times are checked here.
  const firstEpisode = index.episodes[0]?.start ?? lines.length + 1
  for (const error of timeNotationErrors(lines.slice(0, firstEpisode - 1))) errors.add(timeNotationMessage(error))
  const assessed = index.episodes.map(range => assessEpisode(lines, range, limits))
  let run: { from: number; to: number; description: string; length: number } | undefined
  const flush = (): void => {
    if (run !== undefined && run.length >= limits.formatRepeatedSceneEpisodes) {
      warnings.add(`第${run.from}–${run.to}集都只有一个场次「${run.description}」，请对照画面核对是否真在同一场景。`)
    }
  }
  for (const episode of assessed) {
    const description = episode.scene_descriptions.length === 1 ? episode.scene_descriptions[0] : undefined
    if (description !== undefined && run?.description === description && run.to + 1 === episode.episode) {
      run = { ...run, to: episode.episode, length: run.length + 1 }
    } else {
      flush()
      run = description === undefined ? undefined : { from: episode.episode, to: episode.episode, description, length: 1 }
    }
  }
  flush()
  const episodes = assessed.map(({ scene_descriptions: _descriptions, ...episode }) => episode)
  return { episodes, error_count: errors.count + episodes.reduce((sum, episode) => sum + episode.error_count, 0),
    warning_count: warnings.count + episodes.reduce((sum, episode) => sum + episode.warning_count, 0),
    errors: errors.texts, warnings: warnings.texts }
}
