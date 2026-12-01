/**
 * A team's own frame record of one episode (`frames/第N集-逐帧记录.md`): a Markdown header naming the source video and
 * its duration, then a table with one row per viewed frame, the frame's source time in the first columns. Teams that do
 * not use `video_inspect` keep these; delivery accepts one as frame evidence when its times cover the whole video.
 * The record is the team's statement: nothing here checks that a model saw the pictures.
 */

/** File names of a team frame record: `第12集-逐帧记录.md` or `0012-逐帧记录.md`. */
const RECORD_NAME = /^(?:第)?0*(\d{1,4})(?:集)?-逐帧记录\.md$/u
const VIDEO_NAME = /([^\s/\\`'"（(：:，,]+\.(?:mp4|mov|m4v|mkv|webm|avi|flv|ts))(?=$|[\s`'"）)，,｜|])/iu
const DELIMITED_VIDEO_NAME = /[/\\：:`'"“]\s*([^/\\`'"”（(：:，,｜|]+?\.(?:mp4|mov|m4v|mkv|webm|avi|flv|ts))(?=$|[\s`'"”）)，,｜|])/iu
const DURATION = /(?:总时长|时长|片长)[^\d\n]{0,6}(\d+(?:\.\d+)?)\s*(?:秒|s)/iu
const BARE_DURATION = /(\d+\.\d+)\s*(?:秒|s)(?![a-z])/iu
const CLOCK = /(?<!\d)(?:(\d{1,2}):)?(\d{1,2}):(\d{2}(?:\.\d+)?)(?!\d)/gu
const SECONDS = /(?<![\d.:])(\d+(?:\.\d+)?)\s*s(?![a-z])/giu
const BARE = /^[≈~约]?\s*(\d+(?:\.\d+)?)$/u
const RANGE = /^[≈~约]?\s*(\d+(?:\.\d+)?)\s*s?\s*[–—~-]\s*[≈~约]?\s*(\d+(?:\.\d+)?)\s*s?$/u
const TIME_COLUMN = /^(?:时间码|时间点|时间戳|时间|时码|time(?:code|stamp)?)(?:\s*[(（][^()（）]*[)）])?$/iu

/** What one record says. */
export interface TeamFrameRecord {
  /** File name of the source video the header names, when it names one. */
  source: string | undefined
  /** Source duration in seconds the header states, when it states one. */
  duration: number | undefined
  /** Source times of the table rows, sorted, each once. */
  times: number[]
  /** Table rows read, including rows whose time could not be read. */
  rows: number
}

/** Whether a record covers its video, and why not when it does not. */
export type TeamRecordCoverage = { complete: true } | { complete: false; reason: string }

/** Bounds a record's times must meet. */
export interface TeamRecordBounds {
  /** Largest stretch of source time without a recorded frame, at the start and between frames. */
  maxGapSeconds: number
  /** Largest stretch at the end of the video after the last recorded frame. */
  tailSeconds: number
}

/**
 * The episode a team record's file name is for.
 * @param name - File basename.
 * @returns The episode, or undefined for another file.
 */
export function teamRecordEpisode(name: string): number | undefined {
  const value = RECORD_NAME.exec(name)?.[1]
  const episode = value === undefined ? undefined : Number(value)
  return episode !== undefined && episode > 0 ? episode : undefined
}

function timesIn(cell: string): number[] {
  const found: number[] = []
  for (const match of cell.matchAll(CLOCK)) found.push(Number(match[1] ?? 0) * 3600 + Number(match[2]) * 60 + Number(match[3]))
  if (found.length > 0) return found
  for (const match of cell.matchAll(SECONDS)) found.push(Number(match[1]))
  if (found.length > 0) return found
  const range = RANGE.exec(cell.trim())
  if (range !== null) return [Number(range[1]), Number(range[2])]
  const bare = BARE.exec(cell.trim())?.[1]
  return bare === undefined ? [] : [Number(bare)]
}

/**
 * Read a team record.
 * @param text - The whole Markdown file.
 * @returns The header's source and duration, and the times of the table rows.
 */
export function parseTeamFrameRecord(text: string): TeamFrameRecord {
  const lines = text.split(/\r?\n/u)
  const firstRow = lines.findIndex(line => line.trimStart().startsWith('|'))
  const header = (firstRow < 0 ? lines : lines.slice(0, firstRow)).join('\n')
  const sourceLine = header.split('\n').find(line => VIDEO_NAME.test(line))
  const stated = DURATION.exec(header)?.[1] ?? (sourceLine === undefined ? undefined : BARE_DURATION.exec(sourceLine)?.[1])
  const table = lines.filter(line => line.trimStart().startsWith('|'))
  const separator = (line: string) => /^\s*\|[\s:|-]*-{3,}[\s:|-]*$/u.test(line)
  const times = new Set<number>()
  let rows = 0
  let timeColumn = -1
  table.forEach((line, index) => {
    if (separator(line)) return
    const cells = line.trim().replace(/^\||\|$/gu, '').split('|')
    if (separator(table[index + 1] ?? '')) {
      timeColumn = cells.slice(0, 2).findIndex(cell => TIME_COLUMN.test(cell.trim()))
      return
    }
    rows += 1
    const primary = timesIn(cells[Math.max(0, timeColumn)] ?? '')
    const rowTimes = timeColumn === -1 && primary.length === 0 ? timesIn(cells[1] ?? '') : primary
    for (const time of rowTimes) if (Number.isFinite(time)) times.add(time)
  })
  return { source: sourceLine === undefined ? undefined
    : DELIMITED_VIDEO_NAME.exec(sourceLine)?.[1]?.trim() ?? VIDEO_NAME.exec(sourceLine)?.[1],
  duration: stated === undefined ? undefined : Number(stated), times: [...times].sort((a, b) => a - b), rows }
}

/**
 * Whether a record's times cover its whole video.
 * @param record - The parsed record.
 * @param bounds - Gap and tail limits.
 * @returns Complete, or the first stretch without frames, in plain Chinese for the delivery label.
 */
export function teamRecordCoverage(record: TeamFrameRecord, bounds: TeamRecordBounds): TeamRecordCoverage {
  const { times, duration } = record
  const seconds = (value: number) => `${Number(value.toFixed(1))}`
  if (times.length === 0) return { complete: false, reason: '团队逐帧记录里读不到时间码' }
  if (duration === undefined) return { complete: false, reason: '团队逐帧记录没写原片时长' }
  if (!Number.isFinite(duration) || duration <= 0) return { complete: false, reason: '团队逐帧记录填写的原片时长无效' }
  const first = times[0] ?? 0
  if (first > bounds.maxGapSeconds) return { complete: false, reason: `团队逐帧记录开头 ${seconds(first)} 秒没有帧` }
  for (let index = 1; index < times.length; index += 1) {
    const before = times[index - 1] ?? 0, after = times[index] ?? 0
    if (after - before > bounds.maxGapSeconds) {
      return { complete: false, reason: `团队逐帧记录 ${seconds(before)}–${seconds(after)} 秒之间没有帧` }
    }
  }
  const last = times.at(-1) ?? 0
  if (last > duration) return { complete: false, reason: `团队逐帧记录最后一帧在 ${seconds(last)} 秒，超过片长 ${seconds(duration)} 秒` }
  if (duration - last > bounds.tailSeconds) return { complete: false, reason: `团队逐帧记录最后一帧在 ${seconds(last)} 秒，片长 ${seconds(duration)} 秒` }
  return { complete: true }
}
