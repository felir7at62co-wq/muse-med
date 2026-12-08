/**
 * The `muse` command table. Each command is one read ability of the console's Muse interface (`muse-abilities.mjs`),
 * under a short English name with Chinese aliases; each flag names the ability argument it fills and reads its value in
 * Chinese or English. The console decides what the account may read, so nothing here judges permission.
 *
 * `muse rank` takes the flags the 数据榜 redesign fixed for the `data_station_rank` tool (`--platform`, `--list`,
 * `--category`, `--date`, `--from`, `--to`, `--q`, `--limit`, `--page`, with `--last` and `--month` as shorthands for a
 * range). Arguments the console's `data.boards` does not list yet are refused by name until it lists them, so a command
 * line never silently drops a filter.
 *
 * @module
 */

/** A command line that cannot be sent as written; nothing reached the console. */
export class MuseCliUsageError extends Error {}

/** A value one ability argument takes. */
export type MuseCliArg = string | number | boolean

/** The fields of one answer object; unknown fields are kept as they came. */
export type MuseCliFields = Readonly<Record<string, unknown>>

/** The Beijing date a command line's dates are read against. */
export interface MuseCliDay {
  /** Today in Beijing, `YYYY-MM-DD`. */
  readonly today: string
}

/** One flag of a command. */
export interface MuseCliFlag {
  /** Name without `--`. */
  readonly name: string
  /** `value` takes one value; `switch` is present or absent. */
  readonly kind: 'value' | 'switch'
  /** One line for `muse help <command>`. */
  readonly help: string
  /** The ability argument the flag fills; a flag without one is read by its command's `combine`. */
  readonly arg?: string
  /** The argument's value from what was written; a switch without `read` sends `true`. Throws `MuseCliUsageError`. */
  readonly read?: (written: string, day: MuseCliDay) => MuseCliArg
}

/** The one positional value a command takes. */
export interface MuseCliPositional {
  readonly name: string
  readonly arg: string
  readonly help: string
  readonly required: boolean
  readonly read: (written: string) => MuseCliArg
}

/** One parsed command line of a table command. */
export interface MuseCliLine {
  readonly command: MuseCliCommand
  /** Each flag as written: its value, or `true` for a switch. */
  readonly written: ReadonlyMap<string, string | true>
  /** The positional value as written. */
  readonly positional?: string
}

/** One column of a human table. */
export interface MuseCliColumn {
  readonly label: string
  readonly value: (row: MuseCliFields, result: MuseCliFields) => string
  /** Right-aligned, for numbers. */
  readonly right?: boolean
}

/** How a person sees one answer in a terminal. */
export interface MuseCliTable {
  /** First line, naming what was read. */
  readonly title?: (result: MuseCliFields, line: MuseCliLine) => string
  /** Lines between the title and the table. */
  readonly facts?: (result: MuseCliFields) => readonly string[]
  readonly rows: (result: MuseCliFields) => readonly MuseCliFields[]
  readonly columns: readonly MuseCliColumn[]
  /** What to say when there are no rows. */
  readonly empty: (result: MuseCliFields) => string
  /** Lines after the table, such as episode text. */
  readonly after?: (result: MuseCliFields) => readonly string[]
}

/** One command of the table. */
export interface MuseCliCommand {
  /** English words after `muse`, such as `['tasks', 'candidates']`. */
  readonly words: readonly string[]
  /** The 管理台 sidebar entry the command reads. */
  readonly sidebar: string
  readonly summary: string
  readonly examples: readonly string[]
  readonly positional?: MuseCliPositional
  readonly flags: readonly [MuseCliFlag, ...MuseCliFlag[]]
  /** The ability one command line reads. */
  readonly ability: (line: MuseCliLine) => string
  /**
   * Rules across flags, and arguments flags fill together (`--last`, `--month`). Throws `MuseCliUsageError`.
   * @returns The flag that filled each argument it added, for refusals that name the flag.
   */
  readonly combine?: (line: MuseCliLine, args: Record<string, MuseCliArg>, day: MuseCliDay) => Readonly<Record<string, string>>
  /**
   * Arguments that need the signed-in account's id (`--mine`); `me` throws where this caller may not learn who is signed
   * in, so it is called only when a flag needs it.
   */
  readonly withMe?: (line: MuseCliLine, args: Record<string, MuseCliArg>, me: () => string) => void
  /** Arguments the console added after the ability first shipped, with what has to happen before it lists them. */
  readonly pending?: Readonly<Record<string, string>>
  /** Flags that read the next page, from the answer and the arguments sent; omitted when there is none. */
  readonly next?: (result: MuseCliFields, args: Readonly<Record<string, MuseCliArg>>) => Readonly<Record<string, string>> | undefined
  readonly table: MuseCliTable
}

// ---- values written in Chinese or English ----

/** Rows of accepted names; the first name is what the console takes, the second is how help writes it. */
type Names = readonly (readonly [id: string, label: string, ...aliases: string[]])[]

const fold = (text: string): string => text.normalize('NFKC').toLowerCase().replace(/\s+/gu, '')

/**
 * Read a value that must be one of a set of names.
 * @param what - The flag, for the refusal.
 * @param names - Accepted names per value.
 * @returns A reader answering the console's own name.
 */
function oneOf(what: string, names: Names): (written: string) => string {
  return (written) => {
    const wanted = fold(written)
    const row = names.find(row => row.some(name => fold(name) === wanted))
    if (row === undefined) throw new MuseCliUsageError(`${what} 只能是 ${names.map(row => row[1]).join('、')}。`)
    return row[0]
  }
}

/** The lists the data station names by id on every platform (rank interface 12-04); any other list is its board name. */
const LISTS: Names = [['all', '全部收录', '抖音全部收录'], ['douyin-gain', '抖音日增榜', '日增榜']]

/**
 * A `--list` reader: `全部收录` and `抖音日增榜` become their ids, and any other name is the board name as written.
 * @param what - The flag, for the error.
 * @returns The reader.
 */
function boardOf(what: string): (written: string) => string {
  const name = words(what, 200)
  return (written) => {
    const text = name(written)
    const wanted = fold(text)
    return LISTS.find(row => row.some(label => fold(label) === wanted))?.[0] ?? text
  }
}

/** Data station platforms in the 数据榜 order. */
export const PLATFORMS: Names = [['hongguo', '红果'], ['douyin', '抖音'], ['lvpaopao', '绿泡泡'], ['fanqie', '番茄', '番茄小说'], ['qimao', '七猫', '七猫小说']]
/** Categories (大类) of the 数据榜 redesign, by the data station's names. */
export const CATEGORIES: Names = [['manju', '漫剧', '3d漫剧'], ['ai', 'AI剧', 'AI 剧', 'AI真人短剧'], ['real', '真人剧', '真人']]
const STATUSES: Names = [['final', '已定稿', '定稿'], ['transcribing', '转写中'], ['adapting', '改编中'], ['checking', '待查'], ['missing', '缺文件']]
const SORTS: Names = [['finished', '最近', '最近改动'], ['heat', '热度'], ['chars', '字数']]
const RANGES: Names = [['today', '今天'], ['7d', '7天', '近7天'], ['month', '本月'], ['last', '上月']]
const KINDS: Names = [['all', '全部'], ['language', '聊天', '字'], ['image', '出图', '图'], ['video', '出片', '片']]
const LINES: Names = [['A', 'A', 'A线'], ['B', 'B', 'B线'], ['C', 'C', 'C线']]
const RESERVE: Names = [['all', 'all'], ['script', 'script'], ['active', 'active'], ['queued', 'queued'], ['failed', 'failed'], ['rejected', 'rejected']]

const nameOf = (names: Names, value: unknown): string => names.find(row => row[0] === value)?.[1] ?? (typeof value === 'string' ? value : '')

/**
 * Read a whole number in a range.
 * @param what - The flag, for the refusal.
 * @param min - Smallest value.
 * @param max - Largest value, when there is one.
 * @returns The reader.
 */
function whole(what: string, min: number, max?: number): (written: string) => number {
  return (written) => {
    const value = /^\d{1,9}$/u.test(written.trim()) ? Number(written.trim()) : Number.NaN
    if (!Number.isSafeInteger(value) || value < min || (max !== undefined && value > max)) {
      throw new MuseCliUsageError(`${what} 要写 ${min}${max === undefined ? ' 或更大' : ` 到 ${max}`} 的整数。`)
    }
    return value
  }
}

/**
 * Read one text value.
 * @param what - The flag, for the refusal.
 * @param max - Longest value.
 * @returns The reader, answering the trimmed text.
 */
function words(what: string, max: number): (written: string) => string {
  return (written) => {
    const value = written.trim()
    if (value === '' || value.length > max) throw new MuseCliUsageError(`${what} 要写 1 到 ${max} 个字。`)
    return value
  }
}

const pad = (value: number): string => String(value).padStart(2, '0')
const dayText = (date: Date): string => `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`
const dayOf = (text: string): Date => new Date(`${text}T00:00:00Z`)
const shift = (text: string, days: number): string => dayText(new Date(dayOf(text).getTime() + days * 86_400_000))

/**
 * Today's date in Beijing.
 * @param now - The current time.
 * @returns The day the command line's dates are read against.
 */
export function beijingDay(now: Date): MuseCliDay {
  return { today: dayText(new Date(now.getTime() + 8 * 3_600_000)) }
}

/**
 * Read a date: `YYYY-MM-DD`, or `MM-DD` for the latest such day that is not after today. `/` may stand for `-`.
 * @param what - The flag, for the refusal.
 * @returns The reader, answering `YYYY-MM-DD`.
 */
function date(what: string): (written: string, day: MuseCliDay) => string {
  return (written, day) => {
    const found = /^(?:(\d{4})[-/])?(\d{1,2})[-/](\d{1,2})$/u.exec(written.trim())
    if (found === null) throw new MuseCliUsageError(`${what} 要写日期：2026-12-04 或 12-04。`)
    const [, year, month, date] = found
    const thisYear = Number(day.today.slice(0, 4))
    const text = (candidate: number): string => `${candidate}-${pad(Number(month))}-${pad(Number(date))}`
    const valid = (value: string): boolean => dayText(dayOf(value)) === value
    let value = text(year === undefined ? thisYear : Number(year))
    if (year === undefined && valid(value) && value > day.today) value = text(thisYear - 1)
    if (!valid(value)) throw new MuseCliUsageError(`${what} 没有 ${written.trim()} 这一天。`)
    return value
  }
}

/**
 * A range from `--last 7d`: the last N days, today included.
 * @param written - What was written.
 * @param day - Today.
 * @returns The first and last day.
 */
function lastDays(written: string, day: MuseCliDay): { from: string; to: string } {
  const found = /^(\d{1,3})\s*(?:d|天)$/iu.exec(written.trim())
  const count = found === null ? Number.NaN : Number(found[1])
  if (!Number.isSafeInteger(count) || count < 1) throw new MuseCliUsageError('--last 要写几天，比如 7d 或 30d。')
  return { from: shift(day.today, 1 - count), to: day.today }
}

/**
 * A range from `--month 2026-11`: the whole month, or up to today for this month.
 * @param written - What was written.
 * @param day - Today.
 * @returns The first and last day.
 */
function wholeMonth(written: string, day: MuseCliDay): { from: string; to: string } {
  const found = /^(\d{4})[-/](\d{1,2})$/u.exec(written.trim())
  const month = found === null ? 0 : Number(found[2])
  if (found === null || month < 1 || month > 12) throw new MuseCliUsageError('--month 要写年月，比如 2026-11。')
  const from = `${found[1]}-${pad(month)}-01`
  if (from > day.today) throw new MuseCliUsageError(`--month ${written.trim()} 还没到。`)
  const end = shift(dayText(new Date(Date.UTC(Number(found[1]), month, 1))), -1)
  return { from, to: end < day.today ? end : day.today }
}

// ---- how answers read in a terminal ----

const fieldsOf = (value: unknown): MuseCliFields => (typeof value === 'object' && value !== null && !Array.isArray(value) ? value as MuseCliFields : {})
const listOf = (value: unknown): MuseCliFields[] => (Array.isArray(value) ? value.map(fieldsOf) : [])
const textOf = (value: unknown): string => (value === null || value === undefined ? '' : typeof value === 'string' ? value : typeof value === 'number' || typeof value === 'boolean' ? String(value) : '')

/**
 * A count as people read it: 982万, 1.2亿.
 * @param value - The count.
 * @returns The text; empty when there is no number.
 */
export function countText(value: unknown): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return ''
  const size = Math.abs(value)
  if (size >= 1e8) return `${(value / 1e8).toFixed(1)}亿`
  if (size >= 1e4) return `${(value / 1e4).toFixed(size >= 1e6 ? 0 : 1)}万`
  return String(value)
}

/**
 * Money from fen, as `¥12.34`.
 * @param value - Fen.
 * @returns The text; empty when there is no number.
 */
export function yuanText(value: unknown): string {
  return typeof value === 'number' && Number.isFinite(value) ? `¥${(value / 100).toFixed(2)}` : ''
}

const beijing = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

/**
 * A time in Beijing, as `12-04 15:30`.
 * @param value - Milliseconds or an ISO time.
 * @returns The text; empty when it is not a time.
 */
export function timeText(value: unknown): string {
  const at = typeof value === 'number' ? new Date(value) : typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/u.test(value) ? new Date(value) : null
  if (at === null || Number.isNaN(at.getTime())) return typeof value === 'string' ? value : ''
  const parts = Object.fromEntries(beijing.formatToParts(at).map(part => [part.type, part.value]))
  return `${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`
}

const change = (value: unknown): string => (typeof value !== 'number' || value === 0 ? '' : value > 0 ? `↑${value}` : `↓${-value}`)
const yes = (value: unknown): string => (value === true ? '是' : '')
const firstMetric = (work: MuseCliFields): string => {
  const metric = listOf(work.metrics).find(item => typeof item.value === 'number')
  return metric === undefined ? '' : `${textOf(metric.label)} ${countText(metric.value)}${textOf(metric.unit)}`
}
const tagsText = (value: unknown, count = 3): string => (Array.isArray(value) ? value.filter(tag => typeof tag === 'string').slice(0, count).join('、') : '')
const pick = (row: MuseCliFields, path: string): unknown => path.split('.').reduce<unknown>((value, key) => fieldsOf(value)[key], row)
const column = (label: string, path: string, format: (value: unknown) => string = textOf, right = false): MuseCliColumn =>
  ({ label, value: row => format(pick(row, path)), ...right ? { right } : {} })

/** Usage totals by their field names, in the order the 用量 page shows them. */
const TOTALS: readonly (readonly [string, string, (value: unknown) => string])[] = [
  ['tokens', '字数（token）', countText], ['chatCalls', '聊天次数', countText], ['calls', '请求次数', countText],
  ['images', '出图', countText], ['videos', '出片', countText], ['totalFen', '花费', yuanText], ['fen', '花费', yuanText],
  ['unpriced', '没有价格的', countText],
]
const totalsFacts = (value: unknown): string[] => {
  const totals = fieldsOf(value)
  const shown = TOTALS.filter(([key]) => totals[key] !== undefined && totals[key] !== null)
  const seen = new Set<string>()
  return shown.filter(([, label]) => !seen.has(label) && seen.add(label)).map(([key, label, format]) => `${label}：${format(totals[key]) || '0'}`)
}

// ---- the commands ----

const rangeFlags: readonly MuseCliFlag[] = [
  { name: 'date', kind: 'value', arg: 'date', read: date('--date'), help: '一天：2026-12-04 或 12-04；不填是最新一天' },
  { name: 'from', kind: 'value', arg: 'from', read: date('--from'), help: '起：含这一天；只给 --from 就到今天' },
  { name: 'to', kind: 'value', arg: 'to', read: date('--to'), help: '止：含这一天' },
  { name: 'last', kind: 'value', help: '最近几天，比如 7d、30d（含今天）' },
  { name: 'month', kind: 'value', help: '一整个月，比如 2026-11；本月就到今天' },
]

const RANK_PENDING = '数据榜改版：数据站和管理台加上起止日期、大类、搜索和翻页以后'

/**
 * Rules of `muse rank` across its date flags.
 * @param line - The command line.
 * @param args - Arguments so far; `from` and `to` are added here.
 * @param day - Today.
 * @returns Which flag filled `from` and `to`.
 */
function rankRange(line: MuseCliLine, args: Record<string, MuseCliArg>, day: MuseCliDay): Record<string, string> {
  const has = (name: string): boolean => line.written.has(name)
  const ways = [has('date') && '--date', (has('from') || has('to')) && '--from/--to', has('last') && '--last', has('month') && '--month'].filter(Boolean)
  if (ways.length > 1) throw new MuseCliUsageError(`${ways.join('、')} 只能用一种：一天用 --date，一段用 --from --to、--last 或 --month。`)
  if (has('to') && !has('from')) throw new MuseCliUsageError('--to 要和 --from 一起写。')
  const filled: Record<string, string> = {}
  const range = has('last') ? lastDays(String(line.written.get('last')), day) : has('month') ? wholeMonth(String(line.written.get('month')), day) : undefined
  if (range !== undefined) {
    args.from = range.from
    args.to = range.to
    filled.from = has('last') ? '--last' : '--month'
    filled.to = filled.from
  } else if (has('from') && !has('to')) {
    args.to = day.today
    filled.to = '--from'
  }
  if (typeof args.from === 'string' && typeof args.to === 'string' && args.from > args.to) throw new MuseCliUsageError('起止日期反了：--from 要早于 --to。')
  return filled
}

const rank: MuseCliCommand = {
  words: ['rank'], sidebar: '数据榜', summary: '数据站某个平台的一个榜：名次、剧名、大类、指标、名次变化、题材。',
  examples: ['muse rank', 'muse rank --list 漫剧热播 --date 12-04', 'muse rank --list 综合收藏 --category AI剧 --from 11-28 --to 12-04',
    'muse rank --platform 番茄 --list "男频 · 阅读榜" --month 2026-11'],
  flags: [
    { name: 'platform', kind: 'value', arg: 'platform', read: oneOf('--platform', PLATFORMS), help: '平台：红果、抖音、绿泡泡、番茄、七猫；不填是红果' },
    { name: 'list', kind: 'value', arg: 'board', read: boardOf('--list'),
      help: '榜单：全部收录（all）、抖音日增榜（douyin-gain），或者榜名；muse rank options 列出这个平台的榜' },
    { name: 'category', kind: 'value', arg: 'category', read: oneOf('--category', CATEGORIES), help: '大类：漫剧、AI剧、真人剧；不填是全部' },
    ...rangeFlags,
    { name: 'q', kind: 'value', arg: 'q', read: words('--q', 100), help: '在结果里按剧名、标签找' },
    { name: 'limit', kind: 'value', arg: 'limit', read: whole('--limit', 1, 100), help: '每页几部，1–100' },
    { name: 'page', kind: 'value', arg: 'page', read: whole('--page', 1), help: '第几页，从 1 开始' },
  ],
  ability: () => 'data.boards',
  combine: rankRange,
  pending: { category: RANK_PENDING, from: RANK_PENDING, to: RANK_PENDING, q: RANK_PENDING, limit: RANK_PENDING, page: RANK_PENDING },
  table: {
    title: (result, line) => [nameOf(PLATFORMS, result.platform), textOf(result.board) || '没有榜',
      typeof line.written.get('date') === 'string' ? String(line.written.get('date')) : '最新一天'].join(' · '),
    rows: result => listOf(result.items),
    columns: [
      column('名次', 'position', textOf, true), column('剧名', 'work.title'), column('大类', 'work.category'),
      { label: '指标', value: row => firstMetric(fieldsOf(row.work)) }, column('变化', 'work.rankChange', change, true),
      column('上榜天数', 'daysOnBoard', textOf, true), column('题材', 'work.tags', value => tagsText(value)),
    ],
    empty: result => `这个平台现在没有「${textOf(result.board) || '这个榜'}」的数据。能看的榜：${tagsText(result.boards, 50) || '没有'}。`,
  },
}

const rankOptions: MuseCliCommand = {
  words: ['rank', 'options'], sidebar: '数据榜', summary: '列出大类、平台，和一个平台有哪些榜。',
  examples: ['muse rank options', 'muse rank options --platform 番茄'],
  flags: [{ name: 'platform', kind: 'value', arg: 'platform', read: oneOf('--platform', PLATFORMS), help: '看哪个平台的榜；不填是红果' }],
  ability: () => 'data.boards',
  table: {
    facts: result => [`大类：全部、${CATEGORIES.map(row => row[1]).join('、')}`, `平台：${PLATFORMS.map(row => row[1]).join('、')}`,
      `${nameOf(PLATFORMS, result.platform)}的榜：`],
    rows: result => (Array.isArray(result.boards)
      ? result.boards.filter((board): board is string => typeof board === 'string').map(board => ({ board }))
      : []),
    columns: [column('榜单', 'board')],
    empty: () => '这个平台现在没有榜。',
  },
}

const rankDouyin: MuseCliCommand = {
  words: ['rank', 'douyin'], sidebar: '数据榜', summary: '抖音话题播放量逐日：不写作品时列出每部剧最新一天的播放量和日增；写作品编号时给它的逐日曲线。',
  examples: ['muse rank douyin', 'muse rank douyin hongguo:7550544718799588376 --days 14'],
  positional: { name: '作品', arg: 'id', required: false, read: words('作品编号', 100), help: '数据站的作品编号，形如 hongguo:7550…' },
  flags: [
    { name: 'days', kind: 'value', arg: 'days', read: whole('--days', 1, 365), help: '写了作品时往回看几天' },
    { name: 'limit', kind: 'value', arg: 'limit', read: whole('--limit', 1, 200), help: '不写作品时列几部' },
  ],
  ability: () => 'data.douyin',
  combine: (line) => {
    if (line.positional === undefined && line.written.has('days')) throw new MuseCliUsageError('--days 只在写了作品编号时用。')
    if (line.positional !== undefined && line.written.has('limit')) throw new MuseCliUsageError('--limit 只在不写作品编号时用。')
    return {}
  },
  table: {
    title: result => (result.id === undefined ? '抖音话题 · 最新一天' : `抖音话题 · ${textOf(result.topic) || textOf(result.id)} · ${textOf(result.days)} 天`),
    rows: result => listOf(result.id === undefined ? result.items : result.points),
    columns: [
      { label: '作品或日期', value: row => textOf(row.workId) || textOf(row.day) }, column('播放量', 'viewCount', countText, true),
      column('日增', 'gain', countText, true), column('在涨', 'rising', yes),
    ],
    empty: () => '数据站还没有读到抖音话题的播放量。',
  },
}

const rankReserve: MuseCliCommand = {
  words: ['rank', 'reserve'], sidebar: '数据榜', summary: '数据站的储备榜：总数，和按状态筛出来的一页作品。',
  examples: ['muse rank reserve', 'muse rank reserve --filter queued --page 2'],
  flags: [
    { name: 'filter', kind: 'value', arg: 'filter', read: oneOf('--filter', RESERVE), help: 'all、script、active、queued、failed、rejected' },
    { name: 'q', kind: 'value', arg: 'q', read: words('--q', 100), help: '作品名里的字' },
    { name: 'page', kind: 'value', arg: 'page', read: whole('--page', 1), help: '第几页，从 1 开始' },
    { name: 'limit', kind: 'value', arg: 'limit', read: whole('--limit', 1, 200), help: '一页几条，1–200' },
  ],
  ability: () => 'data.reserve',
  // The page size stays what this page used, so the next page starts where this one ended.
  next: (result, args) => {
    const page = typeof result.page === 'number' ? result.page : 1
    const shown = listOf(result.items).length
    const size = typeof args.limit === 'number' ? args.limit : shown
    return typeof result.total === 'number' && shown > 0 && (page - 1) * size + shown < result.total ? { page: String(page + 1), limit: String(size) } : undefined
  },
  table: {
    title: result => `储备 · ${textOf(result.filter)} · 第 ${textOf(result.page)} 页${typeof result.total === 'number' ? ` · 共 ${result.total} 部` : ''}`,
    rows: result => listOf(result.items),
    columns: [column('作品', 'work.title'), column('编号', 'work.id'), column('集数', 'work.episodeCount', textOf, true), column('转写', 'job.state'),
      { label: '剧本', value: row => (row.script === null || row.script === undefined ? '' : '有') }],
    empty: () => '这一档没有作品。',
  },
}

const scripts: MuseCliCommand = {
  words: ['scripts'], sidebar: '剧本库', summary: '剧本库的清单：编号、书名、集数、字数、状态、谁在做、下一步。',
  examples: ['muse scripts', 'muse scripts --free --q 重生', 'muse scripts --status 已定稿 --sort 热度'],
  flags: [
    { name: 'status', kind: 'value', arg: 'status', read: oneOf('--status', STATUSES), help: '状态：已定稿、转写中、改编中、待查、缺文件' },
    { name: 'free', kind: 'switch', arg: 'who', read: () => 'free', help: '只看没人做的' },
    { name: 'ours', kind: 'switch', arg: 'who', read: () => 'ours', help: '只看我们组选的' },
    { name: 'mine', kind: 'switch', arg: 'mine', help: '只看我交过版本的' },
    { name: 'q', kind: 'value', arg: 'q', read: words('--q', 100), help: '书名或作者里的字' },
    { name: 'source', kind: 'value', arg: 'source', read: words('--source', 40), help: '来源，如 hongguo_video、fanqie_novel、shell、jubian、original' },
    { name: 'genre', kind: 'value', arg: 'genre', read: words('--genre', 40), help: '题材，如 都市' },
    { name: 'audience', kind: 'value', arg: 'audience', read: words('--audience', 60), help: '受众，如 熟龄女性·家庭婚姻' },
    { name: 'sort', kind: 'value', arg: 'sort', read: oneOf('--sort', SORTS), help: '排序：最近、热度、字数' },
    { name: 'cursor', kind: 'value', arg: 'cursor', read: words('--cursor', 40), help: '下一页，照上一页末尾写的填' },
  ],
  ability: () => 'scripts.list',
  next: result => (typeof result.next === 'string' && result.next !== '' ? { cursor: result.next } : undefined),
  table: {
    title: result => `剧本库${typeof result.total === 'number' ? ` · 共 ${result.total} 本` : ''}`,
    rows: result => listOf(result.rows),
    columns: [
      column('编号', 'id', textOf, true), column('书名', 'title'), column('集数', 'episodes', textOf, true), column('字数', 'chars', countText, true),
      column('状态', 'state', value => nameOf(STATUSES, value)), column('谁在做', 'hold.who'), column('下一步', 'hold.nextStep.label'),
    ],
    empty: () => '没有对得上的剧本。',
  },
}

const script: MuseCliCommand = {
  words: ['script'], sidebar: '剧本库', summary: '一本剧本：详情和正文，一次最多 20 集。',
  examples: ['muse script 128', 'muse script 128 --from 20 --count 10'],
  positional: { name: '编号', arg: 'id', required: true, read: whole('剧本编号', 1), help: '剧本编号' },
  flags: [
    { name: 'version', kind: 'value', arg: 'version', read: whole('--version', 1), help: '第几版；不填是当前版本' },
    { name: 'from', kind: 'value', arg: 'from', read: whole('--from', 0), help: '从第几集开始（从 0 数）' },
    { name: 'count', kind: 'value', arg: 'count', read: whole('--count', 1, 20), help: '几集，最多 20' },
  ],
  ability: () => 'scripts.read',
  table: {
    title: (result) => {
      const found = fieldsOf(result.script)
      return `剧本 ${textOf(found.id)} · ${textOf(found.title)}`
    },
    facts: (result) => {
      const found = fieldsOf(result.script)
      const hold = fieldsOf(found.hold)
      return [`状态：${textOf(found.state) || textOf(found.status)} · 集数：${textOf(found.episodes)} · 字数：${countText(found.chars)}`,
        `谁在做：${textOf(hold.who) || '没人'}${textOf(fieldsOf(hold.nextStep).label) ? ` · 下一步：${textOf(fieldsOf(hold.nextStep).label)}` : ''}`,
        ...result.exam === undefined ? [] : ['这本在对照考试里，正文不给。']]
    },
    rows: result => listOf(fieldsOf(result.episodes).episodes),
    columns: [column('集', 'order', textOf, true), column('标题', 'title'), column('汉字', 'han', textOf, true)],
    empty: result => (result.exam === undefined ? '这一段没有正文。' : ''),
    after: result => listOf(fieldsOf(result.episodes).episodes).flatMap(episode =>
      ['', `第 ${textOf(episode.order)} 集${textOf(episode.title) ? ` ${textOf(episode.title)}` : ''}`, textOf(episode.content)]),
  },
}

const tasks: MuseCliCommand = {
  words: ['tasks'], sidebar: '任务表', summary: '任务表的每一行：编号、剧名、编辑、组、阶段、交付日。',
  examples: ['muse tasks', 'muse tasks --mine'],
  flags: [{ name: 'mine', kind: 'switch', help: '只看分给我的行' }],
  ability: () => 'tasks.list',
  withMe: (line, args, me) => {
    if (line.written.has('mine')) args.person = me()
  },
  table: {
    title: result => `任务表 · ${listOf(result.rows).length} 行`,
    rows: result => listOf(result.rows),
    columns: [
      column('编号', 'id', textOf, true), column('剧名', 'title'),
      { label: '编辑', value: (row, result) => textOf(fieldsOf(result.names)[textOf(row.editor)]) || textOf(row.editor) },
      { label: '组', value: (row, result) => textOf(listOf(result.groups).find(group => group.lead === row.group)?.name) || textOf(fieldsOf(result.names)[textOf(row.group)]) },
      { label: '阶段', value: (row) => {
        const stage = fieldsOf(row.stage)
        return `${textOf(stage.name)}${typeof stage.total === 'number' ? ` ${textOf(stage.done)}/${stage.total}` : ''}`
      } },
      column('交付', 'due'),
    ],
    empty: () => '任务表里没有这个账号能看的行。',
  },
}

const candidates: MuseCliCommand = {
  words: ['tasks', 'candidates'], sidebar: '任务表', summary: '选题数据包：三条线的候选，分数、有没有人做。',
  examples: ['muse tasks candidates --line A', 'muse tasks candidates --q 重生'],
  flags: [
    { name: 'line', kind: 'value', arg: 'line', read: oneOf('--line', LINES), help: 'A、B、C 之一；不填三条都给' },
    { name: 'day', kind: 'value', arg: 'day', read: date('--day'), help: '这天或之前最近的一份；不填是最新的' },
    { name: 'q', kind: 'value', arg: 'query', read: words('--q', 100), help: '剧名里的字' },
    { name: 'work', kind: 'value', arg: 'work', read: words('--work', 100), help: '数据站的作品编号，C 线用剧本库编号' },
  ],
  ability: () => 'tasks.candidates',
  table: {
    title: result => `候选 · ${textOf(result.day) || '最新'}`,
    facts: result => (Array.isArray(result.gaps) && result.gaps.length > 0 ? [`今天没拿到：${tagsText(result.gaps, 10)}`] : []),
    rows: result => Object.entries(fieldsOf(result.lines)).flatMap(([line, rows]) => listOf(rows).map(row => ({ ...row, line }))),
    columns: [
      column('线', 'line'), column('剧名', 'title'), { label: '分数', value: row => textOf(fieldsOf(fieldsOf(row.data).marks).score), right: true },
      { label: '有人做', value: row => (row.taken ? textOf(fieldsOf(row.taken).name) || '有' : '') },
    ],
    empty: () => '没有对得上的候选。',
  },
}

const history: MuseCliCommand = {
  words: ['tasks', 'history'], sidebar: '任务表', summary: '任务表的改动记录：谁、什么时候、改了什么。',
  examples: ['muse tasks history', 'muse tasks history --task 42'],
  flags: [
    { name: 'task', kind: 'value', arg: 'task', read: whole('--task', 1), help: '只看一行任务' },
    { name: 'tags', kind: 'switch', arg: 'tags', help: '只看标签的改动' },
  ],
  ability: () => 'tasks.history',
  table: {
    title: () => '任务表 · 改动记录',
    rows: result => listOf(result.entries),
    columns: [
      column('时间', 'at', timeText), column('谁', 'who'), column('任务', 'task', textOf, true),
      { label: '改了什么', value: row => listOf(row.changes).map(item => `${textOf(item.field)}：${textOf(item.before)} → ${textOf(item.after)}`).join('；') },
      column('撤回了', 'undone', yes),
    ],
    empty: () => '没有改动记录。',
  },
}

const usage: MuseCliCommand = {
  words: ['usage'], sidebar: '用量监控', summary: '用量：一个人（不写是自己），或 --team 看总览。字数、出图出片数、花费。',
  examples: ['muse usage', 'muse usage 张三 --range 7d', 'muse usage --team --range 上月'],
  positional: { name: '人名', arg: 'person', required: false, read: words('人名', 40), help: '写全名；不写是自己' },
  flags: [
    { name: 'team', kind: 'switch', help: '看总览：分部门、分人、分模型（员工看不到）' },
    { name: 'range', kind: 'value', arg: 'range', read: oneOf('--range', RANGES), help: '今天、7天、本月、上月；不填是本月' },
    { name: 'id', kind: 'value', arg: 'id', read: words('--id', 64), help: '账号 id，和人名二选一' },
    { name: 'kind', kind: 'value', arg: 'kind', read: oneOf('--kind', KINDS), help: '总览只看一种：聊天、出图、出片' },
  ],
  ability: line => (line.written.has('team') ? 'usage.overview' : 'usage.person'),
  combine: (line) => {
    const team = line.written.has('team')
    if (team && (line.positional !== undefined || line.written.has('id'))) throw new MuseCliUsageError('--team 看的是总览，不写人名和 --id。')
    if (!team && line.written.has('kind')) throw new MuseCliUsageError('--kind 只在 --team 时用。')
    if (line.positional !== undefined && line.written.has('id')) throw new MuseCliUsageError('人名和 --id 只写一个。')
    return {}
  },
  table: {
    title: (result) => {
      const person = fieldsOf(result.person)
      const who = result.person === undefined ? '总览' : `${textOf(person.name)}${textOf(person.department) ? ` · ${textOf(person.department)}` : ''}`
      return `用量 · ${who} · ${nameOf(RANGES, result.range)}`
    },
    facts: result => totalsFacts(result.totals),
    rows: result => listOf(result.person === undefined ? result.people : result.projects),
    columns: [
      { label: '人或项目', value: row => textOf(row.name) || textOf(row.project) || textOf(row.key) }, column('部门', 'department'),
      column('字数', 'tokens', countText, true), column('出图', 'images', countText, true), column('出片', 'videos', countText, true),
      { label: '花费', value: row => yuanText(row.totalFen ?? row.fen), right: true },
    ],
    empty: result => (result.person === undefined ? '这段时间没有用量。' : '这段时间没有分项目的用量。'),
  },
}

/** Every table command, in the 管理台 sidebar's order. */
export const MUSE_CLI_COMMANDS: readonly MuseCliCommand[] = [
  rank, rankOptions, rankDouyin, rankReserve, scripts, script, tasks, candidates, history, usage,
]

/** Chinese words a command line may use for an English one. */
export const MUSE_CLI_ALIASES: Readonly<Record<string, string>> = {
  数据榜: 'rank', 选项: 'options', 抖音: 'douyin', 储备: 'reserve', 剧本库: 'scripts', 剧本: 'script', 任务表: 'tasks', 候选: 'candidates',
  改动记录: 'history', 用量: 'usage', 能力: 'abilities', 我是谁: 'whoami', 帮助: 'help', 调用: 'do',
}
