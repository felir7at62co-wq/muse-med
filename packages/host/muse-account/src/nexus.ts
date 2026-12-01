/**
 * Drama ad spend (剧目消耗) over a period, built from the gateway's per-day nexus answers.
 *
 * Days are Beijing dates. Today and yesterday are always asked of the gateway, which keeps its own short cache; an
 * earlier day is kept on disk for `settledTtlMs` (spend numbers only, no token), in a folder of the signed-in account,
 * and then asked again, and when the
 * new answer differs the earlier copy moves to `superseded/` instead of being overwritten. One query asks the gateway
 * for at most `fetchDaysPerQuery` days and stops at the first refusal: an expired or missing connection, or the
 * gateway's rate limit, ends the reads and the days not read are reported as such.
 */
import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'
import { MuseConnectorError, type MuseConnectorClient, type MuseNexusDay } from './connectors.ts'

/** Channels of the nexus report, their channel group and the group's audience. */
export const NEXUS_CHANNELS = [
  { key: 'sphd', label: '视频号端', group: 'wechat' },
  { key: 'sphmp', label: '视频号付费', group: 'wechat' },
  { key: 'sphgx', label: '视频号官小', group: 'wechat' },
  { key: 'adq', label: '腾讯ADQ', group: 'wechat' },
  { key: 'jl', label: '巨量', group: 'juliang' },
] as const
/** Channel groups: 微信系 reaches lower-tier mature men and women, 巨量 (Douyin) reaches every age. */
export const NEXUS_GROUPS = [
  { key: 'wechat', label: '微信系', audience: '下沉熟龄男女' },
  { key: 'juliang', label: '巨量', audience: '全年龄段' },
] as const

/** One channel key. */
export type NexusChannel = typeof NEXUS_CHANNELS[number]['key']
/** One channel group key. */
export type NexusGroup = typeof NEXUS_GROUPS[number]['key']
type Row = MuseNexusDay['rows'][number]

/** Where settled days are kept and how far one query reads. */
export interface NexusSpendOptions {
  /** Private directory for cached settled days; each signed-in account gets a folder of its own inside it. */
  readonly directory: string
  /** The signed-in account's private identifier, or null when nobody is signed in. */
  readonly account: () => Promise<string | null>
  /** How long a cached settled day is used before the gateway is asked again. */
  readonly settledTtlMs: number
  /** Most days one query asks the gateway for. */
  readonly fetchDaysPerQuery: number
  readonly now?: () => number
}

/** One query: inclusive Beijing dates and filters. */
export interface NexusQuery {
  readonly from: string
  readonly to: string
  readonly group?: NexusGroup | 'all'
  /** Words in the drama or online name. */
  readonly drama?: string
  /** Exact drama type, such as 自制剧 or 外采. */
  readonly type?: string
  readonly sort?: 'total' | NexusChannel
  readonly limit: number
  readonly offset?: number
  /** Exact drama name whose days to list. */
  readonly daily?: string
}

/** One day as a query uses it. */
interface Day {
  readonly day: string
  readonly fetchedAt: number
  readonly intraday: boolean
  /** The rows add up to nexus' own summary (`match`), do not (`mismatch`), or nexus gave no summary (`unknown`). */
  readonly check: 'match' | 'mismatch' | 'unknown'
  readonly rows: readonly Row[]
}

const KEYS = NEXUS_CHANNELS.map(channel => channel.key)
const DAY = /^\d{4}-\d{2}-\d{2}$/u

/**
 * Beijing date of an instant.
 * @param ms - Epoch milliseconds.
 * @returns `YYYY-MM-DD` in Beijing time.
 */
export const beijingDay = (ms: number): string => new Date(ms + 8 * 3_600_000).toISOString().slice(0, 10)
/**
 * The date some days after another.
 * @param day - `YYYY-MM-DD`.
 * @param days - Days to add; negative goes back.
 * @returns `YYYY-MM-DD`.
 */
export const shiftDay = (day: string, days: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10)
const span = (from: string, to: string): number => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1
const cents = (value: number): number => Math.round(value * 100) / 100
const instantOf = (value: number | string | null | undefined, fallback: number): number => {
  if (typeof value === 'number') return value
  const parsed = typeof value === 'string' ? Date.parse(value) : Number.NaN
  return Number.isFinite(parsed) ? parsed : fallback
}
const digest = (rows: readonly Row[]): string => createHash('sha256').update(JSON.stringify(rows.map(row => [row.drama, row.online, row.type, row.total, ...KEYS.map(key => row[key])]).sort())).digest('hex')

/** Drama spend queries for one Host. */
export class MuseNexusSpend {
  private readonly now: () => number

  /**
   * @param client - Gateway connector reads with the signed-in Muse login.
   * @param options - Cache directory and read bounds.
   */
  constructor(private readonly client: Pick<MuseConnectorClient, 'nexusDay'>, private readonly options: NexusSpendOptions) {
    this.now = options.now ?? Date.now
  }

  /**
   * Drama spend for a period: totals per channel, group and drama type, one entry per day, and dramas ranked by the
   * chosen group.
   * @param query - Inclusive Beijing dates (at most 92 days, ending today at the latest) and filters.
   * @returns The answer with coverage and freshness; days not read are listed with why.
   * @throws MuseConnectorError when not even the first day could be read.
   */
  async query(query: NexusQuery): Promise<NexusAnswer> {
    const account = await this.options.account()
    if (account === null) throw new MuseConnectorError('sign-in-required')
    const folder = await this.accountFolder(account)
    const now = this.now()
    const today = beijingDay(now)
    if (!DAY.test(query.from) || !DAY.test(query.to) || query.from > query.to || query.to > today || span(query.from, query.to) > 92) throw new MuseConnectorError('invalid-input')
    const days: Day[] = []
    const notRead: string[] = []
    let stopped: MuseConnectorError | undefined
    let asked = 0
    for (let date = query.from; date <= query.to; date = shiftDay(date, 1)) {
      const recent = date >= shiftDay(today, -1)
      const cached = recent ? undefined : await this.cached(folder, date)
      if (cached !== undefined && now - cached.fetchedAt < this.options.settledTtlMs) { days.push(cached); continue }
      if (stopped !== undefined || asked >= this.options.fetchDaysPerQuery) { notRead.push(date); continue }
      asked += 1
      try {
        const answer = await this.client.nexusDay(date)
        const day: Day = { day: date, fetchedAt: instantOf(answer.fetched_at, now), intraday: answer.intraday,
          check: answer.summary?.matches === true ? 'match' : answer.summary?.matches === false ? 'mismatch' : 'unknown', rows: answer.rows }
        if (!recent && !day.intraday) await this.store(folder, day, cached)
        days.push(day)
      } catch (error) {
        if (!(error instanceof MuseConnectorError) || days.length === 0 && ['sign-in-required', 'not-connected', 'expired', 'not-configured'].includes(error.code)) throw error
        stopped = error
        notRead.push(date)
      }
    }
    if (days.length === 0 && stopped !== undefined) throw stopped
    return summarize(days, query, { today, notRead, stopped: stopped?.code ?? null })
  }

  /**
   * Remove every cached day of every account, such as when the signed-in account changes.
   * @returns Completion after the cache directory is gone.
   */
  async clear(): Promise<void> {
    await rm(this.options.directory, { recursive: true, force: true })
  }

  // This account's folder; folders of other accounts are removed first, so one person never reads another's days.
  private async accountFolder(account: string): Promise<string> {
    const name = createHash('sha256').update(account).digest('hex').slice(0, 24)
    let entries: string[] = []
    try { entries = await readdir(this.options.directory) }
    catch (_error) { /* No cache yet. */ }
    for (const entry of entries) if (entry !== name) await rm(join(this.options.directory, entry), { recursive: true, force: true })
    return join(this.options.directory, name)
  }

  private async cached(folder: string, date: string): Promise<Day | undefined> {
    try {
      const value = JSON.parse(gunzipSync(await readFile(join(folder, 'days', `${date}.json.gz`))).toString('utf8')) as Day
      return value.day === date && Array.isArray(value.rows) && typeof value.fetchedAt === 'number' ? value : undefined
    } catch (_error) {
      // A missing or damaged day is asked of the gateway again.
      return undefined
    }
  }

  private async store(root: string, day: Day, before: Day | undefined): Promise<void> {
    const folder = join(root, 'days')
    await mkdir(folder, { recursive: true, mode: 0o700 })
    if (before !== undefined && digest(before.rows) !== digest(day.rows)) {
      const kept = join(root, 'superseded')
      await mkdir(kept, { recursive: true, mode: 0o700 })
      await rename(join(folder, `${day.day}.json.gz`), join(kept, `${day.day}.${before.fetchedAt}.json.gz`))
    }
    const target = join(folder, `${day.day}.json.gz`)
    const temporary = `${target}.${process.pid}.${this.now()}.tmp`
    await writeFile(temporary, gzipSync(JSON.stringify(day)), { mode: 0o600 })
    await rename(temporary, target)
  }
}

/** Totals of the five channels. */
type Amounts = Record<NexusChannel, number>

/** Answer of one query. */
export interface NexusAnswer {
  readonly period: {
    readonly from: string
    readonly to: string
    readonly days: number
    readonly today: string
    readonly includesToday: boolean
  }
  readonly coverage: {
    readonly days: readonly { readonly day: string; readonly intraday: boolean; readonly fetchedAt: number; readonly check: Day['check'] }[]
    readonly notRead: readonly string[]
    /** Why reading stopped early, when it did. */
    readonly stopped: string | null
  }
  readonly totals: { readonly yuan: number; readonly shown: number; readonly dramas: number }
  readonly groups: readonly { readonly key: NexusGroup; readonly label: string; readonly audience: string; readonly yuan: number }[]
  readonly channels: readonly { readonly key: NexusChannel; readonly label: string; readonly group: NexusGroup; readonly yuan: number }[]
  readonly types: readonly { readonly type: string; readonly yuan: number; readonly dramas: number }[]
  readonly days: readonly { readonly day: string; readonly yuan: number; readonly dramas: number; readonly channels: Amounts }[]
  readonly dramas: readonly {
    readonly drama: string
    readonly online: string | null
    readonly type: string | null
    readonly yuan: number
    readonly total: number
    readonly channels: Partial<Amounts>
  }[]
  readonly next: number | null
  readonly daily?: {
    readonly drama: string
    readonly days: readonly { readonly day: string; readonly yuan: number; readonly channels: Amounts }[]
  }
}

const zero = (): Amounts => ({ sphd: 0, sphmp: 0, sphgx: 0, adq: 0, jl: 0 })
const rounded = (value: Amounts): Amounts =>
  ({ sphd: cents(value.sphd), sphmp: cents(value.sphmp), sphgx: cents(value.sphgx), adq: cents(value.adq), jl: cents(value.jl) })

/**
 * Aggregate the days that were read for one query.
 * @param days - Days of the period that were read, in date order.
 * @param query - Filters, sort and page.
 * @param context - Today's date, the days not read and why reading stopped.
 * @returns The answer.
 */
export function summarize(days: readonly Day[], query: NexusQuery,
  context: { readonly today: string; readonly notRead: readonly string[]; readonly stopped: string | null }): NexusAnswer {
  const group = query.group ?? 'all'
  const channels = NEXUS_CHANNELS.filter(channel => group === 'all' || channel.group === group).map(channel => channel.key)
  const sort = query.sort !== undefined && query.sort !== 'total' && channels.includes(query.sort) ? query.sort : 'total'
  const words = query.drama?.trim().toLowerCase() ?? ''
  const keep = (row: Row) => (words === '' || row.drama.toLowerCase().includes(words) || row.online.toLowerCase().includes(words)) && (query.type === undefined || row.type === query.type)
  const shownOf = (row: { total: number } & Amounts) => group === 'all' ? row.total : channels.reduce((sum, key) => sum + row[key], 0)
  const sums = zero()
  let all = 0
  const byDrama = new Map<string, { drama: string; online: string; type: string; total: number } & Amounts>()
  const byType = new Map<string, { yuan: number; dramas: Set<string> }>()
  const perDay = days.map((entry) => {
    const day = zero()
    let total = 0
    const dramas = new Set<string>()
    for (const row of entry.rows) {
      if (!keep(row)) continue
      total += row.total
      for (const key of KEYS) day[key] += row[key]
      dramas.add(row.drama)
      const known = byDrama.get(row.drama) ?? { drama: row.drama, online: row.online, type: row.type, total: 0, ...zero() }
      known.total += row.total
      for (const key of KEYS) known[key] += row[key]
      byDrama.set(row.drama, known)
      const kind = byType.get(row.type) ?? { yuan: 0, dramas: new Set<string>() }
      kind.yuan += shownOf(row)
      kind.dramas.add(row.drama)
      byType.set(row.type, kind)
    }
    all += total
    for (const key of KEYS) sums[key] += day[key]
    return { day: entry.day, yuan: cents(total), dramas: dramas.size, channels: rounded(day) }
  })
  const ranked = [...byDrama.values()].filter(row => shownOf(row) > 0)
    .sort((a, b) => (sort === 'total' ? shownOf(b) - shownOf(a) : b[sort] - a[sort]) || a.drama.localeCompare(b.drama))
  const offset = query.offset ?? 0
  const daily = query.daily === undefined ? undefined : {
    drama: query.daily,
    days: days.flatMap((entry) => {
      const rows = entry.rows.filter(row => row.drama === query.daily)
      if (rows.length === 0) return []
      const day = zero()
      for (const row of rows) for (const key of KEYS) day[key] += row[key]
      return [{ day: entry.day, yuan: cents(rows.reduce((sum, row) => sum + row.total, 0)), channels: rounded(day) }]
    }),
  }
  return {
    period: { from: query.from, to: query.to, days: span(query.from, query.to), today: context.today,
      includesToday: query.to >= context.today },
    coverage: {
      days: days.map(entry => ({ day: entry.day, intraday: entry.intraday, fetchedAt: entry.fetchedAt, check: entry.check })),
      notRead: context.notRead, stopped: context.stopped,
    },
    totals: { yuan: cents(all), shown: cents(group === 'all' ? all : channels.reduce((sum, key) => sum + sums[key], 0)), dramas: ranked.length },
    groups: NEXUS_GROUPS.map(item => ({ ...item,
      yuan: cents(NEXUS_CHANNELS.filter(channel => channel.group === item.key).reduce((sum, channel) => sum + sums[channel.key], 0)) })),
    channels: NEXUS_CHANNELS.map(channel => ({ key: channel.key, label: channel.label, group: channel.group,
      yuan: cents(sums[channel.key]) })),
    types: [...byType.entries()].map(([type, item]) => ({ type, yuan: cents(item.yuan), dramas: item.dramas.size }))
      .filter(item => item.yuan > 0).sort((a, b) => b.yuan - a.yuan),
    days: perDay,
    dramas: ranked.slice(offset, offset + query.limit).map(row => ({ drama: row.drama, online: row.online !== row.drama && row.online !== '' ? row.online : null, type: row.type === '' ? null : row.type,
      yuan: cents(shownOf(row)), total: cents(row.total), channels: Object.fromEntries(channels.map(key => [key, cents(row[key])])) })),
    next: ranked.length > offset + query.limit ? offset + query.limit : null,
    ...daily === undefined ? {} : { daily },
  }
}
