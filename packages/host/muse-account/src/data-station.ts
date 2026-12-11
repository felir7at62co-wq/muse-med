/** Data-station rankings, transcription stock and 立即转写, authorized by the signed-in Muse account. */
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { museSessionToken } from './session-cookie.ts'
import { museGatewayOrigin } from './gateway.ts'
import { readMuseSession } from './session.ts'
import type {
  MuseDataBoards, MuseDataCollector, MuseDataPeriod, MuseDataPeriodRequest, MuseDataPlatform, MuseDataRush, MuseDataStock,
  MuseDataStockRequest, MuseDataWorkDetail, MuseDataWorks, MuseDataWorksRequest, MuseRankCategory, MuseRankOptions,
} from './types.ts'

/** Fixed failures; station response bodies and the account token are never retained. */
export type MuseDataFailure =
  | 'sign-in-required' | 'team-access-required' | 'station-unavailable' | 'invalid-input' | 'invalid-response' | 'unconfirmed' | 'timeout' | 'unavailable'
  | 'not-requeueable' | 'not-found' | 'novel-not-offered' | 'novel-refused' | 'station-busy'

/** Coded data-station failure. */
export class MuseDataError extends Error {
  /** @param code - Fixed failure category shown to the member. */
  constructor(readonly code: MuseDataFailure) {
    super(`Muse data station: ${code}`)
  }
}

/** Product origin, private session file, station route prefix and validated limits. */
export interface MuseDataStationOptions {
  readonly baseUrl: string
  readonly sessionFile: string
  /** Absolute route prefix joined to the account gateway origin, ending before the member route. */
  readonly path: string
  readonly requestTimeoutMs: number
  readonly maxReplyBytes: number
  readonly fetcher?: typeof fetch
}

const PLATFORMS = ['hongguo', 'lvpaopao', 'douyin', 'fanqie', 'qimao'] as const
const label = z.string().max(4096)
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
const workId = z.string().min(1).max(160)
const metric = z.object({ key: z.string().max(80), label: z.string().max(80), value: z.number().nullable() })
const work = z.object({
  id: workId, sourceId: z.string().max(160), platform: z.enum(PLATFORMS), title: label.nullable(), tags: z.array(label).max(80),
  episodeCount: count.nullable(), wordCount: count.nullable(), metrics: z.array(metric).max(80),
})
const boards = z.object({ boards: z.array(label).max(1000), defaultBoard: label.nullable() })
const recorded = work.extend({
  board: label, rank: count.nullable(), author: label.nullish().transform(value => value ?? null), observedAt: z.string().max(64),
})
const workDetail = z.object({ work: recorded })
/** Characters of a work's description kept in a search result. */
const DESCRIPTION_CHARS = 300
const works = z.object({
  items: z.array(recorded.extend({ description: z.string().transform(value => value.slice(0, DESCRIPTION_CHARS)) })).max(100),
  total: count, page: count, limit: count,
})
const WORK_ID = /^(?:hongguo|fanqie|qimao|douyin|lvpaopao):[0-9A-Za-z_-]{1,64}$/u
const period = z.object({
  platform: z.enum(PLATFORMS), board: label, period: z.enum(['day', 'week', 'month']), date: z.string().max(32),
  items: z.array(z.object({ position: count.nullable(), work })).max(2000),
})
const category = z.enum(['manju', 'ai', 'real'])
const beijingDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u)
const rankOptions = z.object({
  categories: z.array(z.object({ id: category, label, hint: label.nullable() })).max(20),
  platforms: z.array(z.object({
    id: z.enum(PLATFORMS), label, categories: z.boolean(),
    lists: z.array(z.object({ id: label, label, kind: z.enum(['collected', 'board', 'douyin-gain', 'douyin-collected']), category: category.nullable() })).max(200),
    defaultList: label,
  })).max(PLATFORMS.length),
  defaults: z.object({ platform: z.enum(PLATFORMS), list: label }),
  maxRangeDays: count.min(1).max(3660),
})
const rankBoard = z.object({
  platform: z.enum(PLATFORMS), board: label, period: z.enum(['day', 'week', 'month', 'range']), start: beijingDay, end: beijingDay,
  daysInPeriod: count, days: z.array(z.object({ date: beijingDay })).max(4000), category: category.nullable().optional(),
  items: z.array(z.object({
    position: count.nullable(), daysOnBoard: count, averageRank: z.number().nonnegative().nullable(), bestRank: count.nullable(),
    work: work.extend({ rankChange: z.number().int().nullable().optional() }),
  })).max(5000),
})
const catalog = z.object({
  items: z.array(recorded.extend({ firstCollectedAt: z.string().max(64) })).max(100), total: count, page: count, limit: count,
})
const douyinGain = z.object({
  from: beijingDay, to: beijingDay, days: z.array(beijingDay).max(4000), category: category.nullable(),
  items: z.array(z.object({
    position: count, work, topic: z.object({ hashtagId: z.string().max(64), name: label.nullable() }), gain: z.number().int(),
    gainDays: count, views: count.nullable(), rising: z.boolean(), rankChange: z.number().int().nullable(),
  })).max(5000),
})
const douyinCollection = z.object({
  items: z.array(z.object({
    id: z.string().max(160), title: label, category: category.nullable(), firstCollectedAt: z.string().max(64), work: work.nullable(),
    topic: z.object({ views: count.nullable(), gain: z.number().int().nullable(), rising: z.boolean() }).nullable(),
  })).max(100),
  total: count, page: count, limit: count,
})
const adxBoard = z.object({
  configured: z.boolean(),
  latest: z.object({
    boardDate: beijingDay, observedAt: z.string().max(64), coverage: z.object({ total: count, pagesRead: count }),
    entries: z.array(z.object({
      rank: count, sourceId: z.string().max(160), title: label, tags: z.array(label).max(100).nullable(),
      sourceMetrics: z.object({ consumeNum: z.string().max(100).nullable(), totalConsumeNum: z.string().max(100).nullable() }),
    })).max(1000),
  }).nullable(),
  lastAttempt: z.object({
    status: z.enum(['complete', 'failed', 'suspect']), reason: label.nullable(), finishedAt: z.string().max(64),
    detail: z.object({ total: count, previousTotal: count }).nullish(),
  }).nullable(),
})
const stage = z.enum(['queued', 'downloading', 'transcribing', 'checking', 'published', 'failed', 'needs-attention', 'rejected'])
const job = z.object({
  workId, state: stage, lane: z.enum(['manual', 'new', 'backlog']), requestedBy: label.nullable(),
  progress: z.object({ episode: count.nullable(), totalEpisodes: count.nullable() }).nullable(),
  lastError: z.object({ reason: label }).nullable().optional(),
})
const stockItem = z.object({
  work: z.object({
    id: workId, sourceId: z.string().max(160), title: label.nullable(), tags: z.array(label).max(80), episodeCount: count.nullable(),
  }),
  evaluation: z.object({
    collection: z.object({ value: z.number() }).nullable().optional(),
    douyin: z.object({ viewCount: z.number().nullable().optional() }).nullable().optional(),
  }).nullable(),
  job: job.nullable(),
  script: z.object({ id: z.string().max(160), fileName: label }).nullable(),
})
const stock = z.object({
  summary: z.object({
    stock: count, queued: count, active: count, failures: count, rejected: count, candidates: count, addedToday: count.nullish(),
  }),
  items: z.array(stockItem).max(500), total: count, page: count, limit: count,
})
const rush = z.object({ workId, state: stage, lane: z.enum(['manual', 'new', 'backlog']) })
const collector = z.object({ state: z.string().max(64), label, message: label })
const NOVEL_WORK_ID = /^(?:fanqie|qimao):[0-9A-Za-z_-]{1,64}$/u
const sha256Hex = z.string().regex(/^[0-9a-f]{64}$/u)
const instant = z.string().max(64)
const novelArtifact = z.object({
  id: z.uuid(), workId, platform: z.enum(['fanqie', 'qimao']), fileName: label, contentType: z.literal('text/plain'),
  byteLength: count, sha256: sha256Hex, createdAt: instant, sourceUrl: label, directoryObservedAt: instant, chapterCount: count,
  scope: z.enum(['complete-book', 'current-published-directory']),
})
const novelJob = z.object({
  id: z.uuid(), workId, state: z.enum(['queued', 'running', 'ready', 'failed']), completedChapters: count, totalChapters: count,
  createdAt: instant, updatedAt: instant, message: label, artifactId: z.uuid().nullable(),
  errorCode: z.enum(['authorization_required', 'unavailable', 'invalid_source', 'storage_limit']).nullable(),
})
const novelState = z.object({ available: z.boolean(), job: novelJob.nullable(), artifact: novelArtifact.nullable() })
const topicCurve = z.object({
  workId, hashtagId: z.string().max(64).nullable(), topicName: label.nullable(),
  points: z.array(z.object({ day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u), viewCount: count.nullable(), postCount: count.nullable(),
    measuredAt: label, gain: z.number().int().nullable() })).max(400),
})
const clipReading = z.object({ measuredAt: label, likes: count.nullable(), comments: count.nullable(), shares: count.nullable(),
  saves: count.nullable() })
const douyinClips = z.object({
  workId, collectedAt: label.nullable(), nextDueAt: label.nullable(), note: label.nullable(),
  clips: z.array(z.object({ platform: label, clipId: label, url: z.string().max(2000), title: z.string().max(2000), authorName: label,
    publishedAt: label.nullable(), durationMs: count.nullable(), coverUrl: z.string().max(2000).nullable(), matchedBy: z.enum(['topic', 'series', 'title']),
    firstSeenAt: label, latest: clipReading.nullable(), history: z.array(clipReading).max(60) })).max(500),
  comments: z.array(z.object({ clipId: label, text: z.string().max(1000), likes: count.nullable(), replies: count.nullable(),
    postedAt: label.nullable(), measuredAt: label })).max(200),
  audience: z.object({ text: z.string().max(1000), writtenBy: label, writtenAt: label, stale: z.boolean() }).nullable(),
})
const audienceNote = z.object({ text: z.string().max(1000), writtenBy: label, writtenAt: label, stale: z.boolean() })
const novelChapters = z.object({ chapters: z.array(z.object({ index: count, title: label, characters: count.nullish() })).max(20_000) })
/** One immutable, verified original-novel version on the station; public metadata only. */
export type MuseDataNovelArtifact = z.infer<typeof novelArtifact>
/** One original-novel download job on the station. */
export type MuseDataNovelJob = z.infer<typeof novelJob>
/** A work's original-novel state: whether it can be fetched, its newest version and its latest job. */
export type MuseDataNovelState = z.infer<typeof novelState>
/**
 * One drama's daily Douyin topic readings, oldest Beijing day first; a day the station could not read has no point, and
 * `gain` is the views gained since the day before, null when that day has no reading.
 */
export type MuseDataTopicCurve = z.infer<typeof topicCurve>
/** One drama's Douyin clips with recent readings, hot comments and the audience note kept for it. */
export type MuseDataDouyinClips = z.infer<typeof douyinClips>
/** A saved audience note. */
export type MuseDataAudienceNote = z.infer<typeof audienceNote>
/**
 * The ADX daily ranking (短剧热力榜) the station collected: the newest complete board with the source's own heat text, and
 * how the latest collection attempt went, which can be newer than the board.
 */
export type MuseAdxBoard = z.infer<typeof adxBoard>
/** Beijing dates of one rank read, inclusive; absent means the station's default for the list. */
export interface MuseRankSpan {
  readonly from?: string
  readonly to?: string
  readonly category?: MuseRankCategory
}
/** One collected ranking over a day or a range; positions are official on one day and the station's own over a range. */
export type MuseRankBoard = z.infer<typeof rankBoard>
/** One page of a platform's whole collection by heat, each work with when the station first collected it. */
export type MuseRankCatalog = z.infer<typeof catalog>
/** The Douyin daily-gain list (抖音日增榜): Hongguo dramas by the growth of their Douyin topic's views over the dates read. */
export type MuseDouyinGainBoard = z.infer<typeof douyinGain>
/** One page of Douyin's whole collection (抖音全部收录). */
export type MuseDouyinCollection = z.infer<typeof douyinCollection>
/** Largest original-novel file the station publishes (its `maxFileBytes` ceiling). */
export const NOVEL_MAX_BYTES = 20 * 1024 * 1024
/** The station's answer for a member route it does not open to desktop Muse. */
const NOT_OFFERED = '接口不存在'

function spanQuery(query: URLSearchParams, span: MuseRankSpan): void {
  if (span.from !== undefined) query.set('from', span.from)
  if (span.to !== undefined) query.set('to', span.to)
  if (span.category !== undefined) query.set('category', span.category)
}

function failure(code: number, write: boolean): MuseDataFailure {
  switch (code) {
    case 400: return 'invalid-input'
    case 401: return 'sign-in-required'
    case 403: return 'team-access-required'
    case 409: return 'not-requeueable'
    case 503: return 'station-unavailable'
    default: return write && code >= 500 ? 'unconfirmed' : 'unavailable'
  }
}

/** Reads and actions on the data station as the member whose Muse login is saved on this computer. */
export class MuseDataStationClient {
  private readonly origin: string
  private readonly stop = new AbortController()

  /** @param options - Product origin, private account file, route prefix and validated limits. */
  constructor(private readonly options: MuseDataStationOptions) {
    this.origin = museGatewayOrigin(options.baseUrl)
  }

  /**
   * The rankings one platform publishes.
   * @param platform - Data-station platform.
   * @returns Ranking names and the station's default.
   */
  async boards(platform: MuseDataPlatform): Promise<MuseDataBoards> {
    return boards.parse(await this.exchange(`/boards?platform=${platform}`))
  }

  /**
   * One ranking for a day, week or month.
   * @param request - Platform, ranking, period and optional Beijing date.
   * @returns Ranked works with their metrics.
   */
  async period(request: MuseDataPeriodRequest): Promise<MuseDataPeriod> {
    const query = new URLSearchParams({ platform: request.platform, board: request.board, period: request.period })
    if (request.date !== undefined) query.set('date', request.date)
    return period.parse(await this.exchange(`/boards/period?${query}`))
  }

  /**
   * The 储备看板: Hongguo dramas selected for transcription and their stage.
   * @param request - Filter, optional title or ID search and page.
   * @returns Summary counts and one page of dramas.
   */
  async stock(request: MuseDataStockRequest): Promise<MuseDataStock> {
    const query = new URLSearchParams({ filter: request.filter, page: String(request.page), limit: String(request.limit) })
    if (request.q !== undefined && request.q.trim() !== '') query.set('q', request.q.trim())
    return stock.parse(await this.exchange(`/hits/board?${query}`))
  }

  /**
   * Move one Hongguo drama to the front of the transcription queue as this member.
   * @param id - Station work ID (`hongguo:<series id>`).
   * @returns The queued job.
   */
  async rush(id: string): Promise<MuseDataRush> {
    if (!/^hongguo:\d{1,32}$/u.test(id)) throw new MuseDataError('invalid-input')
    return rush.parse(await this.exchange(`/hits/${encodeURIComponent(id)}/rush`, '{}'))
  }

  /**
   * One work as the data station last recorded it, such as a finalized script's original novel or drama.
   * @param id - Station work ID (`fanqie:<id>`, `hongguo:<id>`, …).
   * @returns The work with its platform metrics, ranking and collection time.
   */
  async work(id: string): Promise<MuseDataWorkDetail> {
    if (!WORK_ID.test(id)) throw new MuseDataError('invalid-input')
    return workDetail.parse(await this.exchange(`/works/${encodeURIComponent(id)}`)).work
  }

  /**
   * One drama's daily Douyin topic play counts of the last `days` Beijing days.
   * @param id - Station work ID.
   * @param days - Days back from today, 1–365.
   * @returns The curve; `not-found` for an unknown work, `novel-not-offered` while the station does not open the route.
   */
  async douyinCurve(id: string, days: number): Promise<MuseDataTopicCurve> {
    if (!WORK_ID.test(id) || !Number.isSafeInteger(days) || days < 1 || days > 365) throw new MuseDataError('invalid-input')
    // The station's 404 tells an unknown work from a route it keeps from desktop Muse, as for the original-novel routes.
    return topicCurve.parse(await this.exchange(`/works/${encodeURIComponent(id)}/douyin-topic/daily?days=${days}`, undefined, true))
  }

  /**
   * One drama's Douyin clips, their recent readings, its hot comments and the audience note kept for it.
   * @param id - Station work ID.
   * @param readings - Readings per clip, 1–60.
   * @param comments - Hot comments, most-liked first, 1–200.
   * @returns What the station holds; `not-found` for an unknown work, `novel-not-offered` while the station does not open the route.
   */
  async douyinClips(id: string, readings: number, comments: number): Promise<MuseDataDouyinClips> {
    const within = (value: number, most: number) => Number.isSafeInteger(value) && value >= 1 && value <= most
    if (!WORK_ID.test(id) || !within(readings, 60) || !within(comments, 200)) {
      throw new MuseDataError('invalid-input')
    }
    return douyinClips.parse(await this.exchange(`/works/${encodeURIComponent(id)}/douyin-clips?readings=${readings}&comments=${comments}`, undefined, true))
  }

  /**
   * Keep a short summary of what the audience says about one drama, as this member.
   * @param id - Station work ID.
   * @param text - The summary, 1–1000 characters.
   * @returns The saved note.
   */
  async saveAudience(id: string, text: string): Promise<MuseDataAudienceNote> {
    if (!WORK_ID.test(id) || text.trim() === '' || text.length > 1000) throw new MuseDataError('invalid-input')
    return audienceNote.parse(await this.exchange(`/works/${encodeURIComponent(id)}/douyin-audience`, JSON.stringify({ text: text.trim() }), true))
  }

  /**
   * Search the station's whole collection (全收录): every work it recorded from rankings and catalog discovery, newest
   * observation first.
   * @param request - Optional platform, optional words matched against title, author, ID, description and tags, and page.
   * @returns One page of matching works and how many match in all.
   */
  async works(request: MuseDataWorksRequest): Promise<MuseDataWorks> {
    const query = new URLSearchParams({ origin: 'live', sort: 'recent', page: String(request.page), limit: String(request.limit) })
    if (request.platform !== undefined) query.set('platform', request.platform)
    const words = request.q?.trim() ?? ''
    if (words !== '') query.set('q', words)
    return works.parse(await this.exchange(`/works?${query}`))
  }

  /**
   * The station's rank filter choices: categories, platforms in order with their lists, defaults and the longest range.
   * @returns The choices; `novel-not-offered` while the station does not open the route.
   */
  async rankOptions(): Promise<MuseRankOptions> {
    return rankOptions.parse(await this.exchange('/rank/options', undefined, true))
  }

  /**
   * One collected ranking over its latest collected day, one day, or a range.
   * @param request - Platform, ranking name, optional Beijing dates and category.
   * @returns The ranking; `not-found` when the station holds no collection for it.
   */
  async rankBoard(request: MuseRankSpan & { readonly platform: MuseDataPlatform; readonly board: string }): Promise<MuseRankBoard> {
    const query = new URLSearchParams({ platform: request.platform, board: request.board })
    spanQuery(query, request)
    return rankBoard.parse(await this.exchange(`/boards/period?${query}`, undefined, true))
  }

  /**
   * One page of a platform's whole collection (全部收录) by heat, optionally of works first collected within dates.
   * @param request - Platform, optional dates, category and words, and page.
   * @returns One page of works and how many match.
   */
  async catalog(
    request: MuseRankSpan & { readonly platform: MuseDataPlatform; readonly q: string; readonly page: number; readonly limit: number },
  ): Promise<MuseRankCatalog> {
    const query = new URLSearchParams({ origin: 'live', platform: request.platform, sort: 'heat', page: String(request.page), limit: String(request.limit) })
    spanQuery(query, request)
    if (request.q.trim() !== '') query.set('q', request.q.trim())
    return catalog.parse(await this.exchange(`/works?${query}`))
  }

  /**
   * The Douyin daily-gain list (抖音日增榜) over its latest read day, one day, or a range.
   * @param request - Optional Beijing dates and category.
   * @returns The list; `novel-not-offered` while the station does not open the route.
   */
  async douyinGain(request: MuseRankSpan): Promise<MuseDouyinGainBoard> {
    const query = new URLSearchParams()
    spanQuery(query, request)
    return douyinGain.parse(await this.exchange(query.size === 0 ? '/douyin-topic/board' : `/douyin-topic/board?${query}`, undefined, true))
  }

  /**
   * One page of Douyin's whole collection (抖音全部收录) by its latest topic views, optionally of dramas first collected within dates.
   * @param request - Optional dates, category and words, and page.
   * @returns One page of dramas and how many match; `novel-not-offered` while the station does not open the route.
   */
  async douyinCollection(
    request: MuseRankSpan & { readonly q: string; readonly page: number; readonly limit: number },
  ): Promise<MuseDouyinCollection> {
    const query = new URLSearchParams({ sort: 'heat', page: String(request.page), limit: String(request.limit) })
    spanQuery(query, request)
    if (request.q.trim() !== '') query.set('q', request.q.trim())
    return douyinCollection.parse(await this.exchange(`/douyin-collection?${query}`, undefined, true))
  }

  /**
   * The ADX daily ranking: the newest complete board and the state of the latest collection.
   * @returns The board, null `latest` before any complete board exists; `novel-not-offered` while the station does not open the route.
   */
  async adxBoard(): Promise<MuseAdxBoard> {
    return adxBoard.parse(await this.exchange('/adx/board', undefined, true))
  }

  /**
   * Read the 绿泡泡 collector's current status from the data station.
   * @returns The collector state, label and message.
   */
  async collector(): Promise<MuseDataCollector> {
    return collector.parse(await this.exchange('/lvpaopao/status'))
  }

  /**
   * A fanqie or qimao work's original novel on the station: whether it can be fetched, its newest verified version, and the
   * latest download job.
   * @param id - Station work ID (`fanqie:<id>` or `qimao:<id>`).
   * @returns The station's original-novel state.
   */
  async novel(id: string): Promise<MuseDataNovelState> {
    if (!NOVEL_WORK_ID.test(id)) throw new MuseDataError('invalid-input')
    return novelState.parse(await this.exchange(`/works/${encodeURIComponent(id)}/original`, undefined, true))
  }

  /**
   * Ask the station to download a work's original novel as this member; a job already queued or running is reused.
   * @param id - Station work ID (`fanqie:<id>` or `qimao:<id>`).
   * @returns The state with the job the station queued.
   */
  async fetchNovel(id: string): Promise<MuseDataNovelState> {
    if (!NOVEL_WORK_ID.test(id)) throw new MuseDataError('invalid-input')
    return novelState.parse(await this.exchange(`/works/${encodeURIComponent(id)}/original/jobs`, '{}', true))
  }

  /**
   * One original-novel download job.
   * @param id - Job ID from the station.
   * @returns The job's state and progress.
   */
  async novelJob(id: string): Promise<MuseDataNovelJob> {
    if (!z.uuid().safeParse(id).success) throw new MuseDataError('invalid-input')
    return novelJob.parse(await this.exchange(`/original-jobs/${encodeURIComponent(id)}`, undefined, true))
  }

  /**
   * The text of one published original-novel version, checked against the size and SHA-256 the station published for it.
   * @param artifact - The version, as the station's state names it.
   * @returns The file's bytes, exactly as published.
   */
  async novelText(artifact: Pick<MuseDataNovelArtifact, 'id' | 'byteLength' | 'sha256'>): Promise<Uint8Array> {
    if (artifact.byteLength > NOVEL_MAX_BYTES) throw new MuseDataError('invalid-response')
    const { response } = await this.send(`/originals/${encodeURIComponent(artifact.id)}/download`, undefined, 'text/plain')
    if (!response.ok || response.headers.get('content-type')?.split(';')[0]?.trim() !== 'text/plain') {
      throw await this.refused(response, false, true)
    }
    const bytes = await this.readCapped(response, artifact.byteLength)
    if (bytes.byteLength !== artifact.byteLength || createHash('sha256').update(bytes).digest('hex') !== artifact.sha256) {
      throw new MuseDataError('invalid-response')
    }
    return bytes
  }

  /**
   * The chapter titles of one published original-novel version, in order, from the station's verified manifest.
   * @param artifactId - The version's ID.
   * @returns One title per chapter.
   */
  async novelChapters(artifactId: string): Promise<string[]> {
    if (!z.uuid().safeParse(artifactId).success) throw new MuseDataError('invalid-input')
    const listed = novelChapters.parse(await this.exchange(`/originals/${encodeURIComponent(artifactId)}/chapters`, undefined, true))
    return listed.chapters.map(chapter => chapter.title)
  }

  /**
   * Put one verified original-novel version on this member's 原小说书架, as the station's page does after a download.
   * @param artifactId - The version's ID.
   */
  async shelveNovel(artifactId: string): Promise<void> {
    if (!z.uuid().safeParse(artifactId).success) throw new MuseDataError('invalid-input')
    await this.exchange('/bookshelf/originals', JSON.stringify({ artifactId }), true)
  }

  /** Abort requests still running. */
  dispose(): void {
    this.stop.abort()
  }

  private async send(path: string, body: string | undefined, accept: string): Promise<{ response: Response; token: string }> {
    let session
    try { session = await readMuseSession(this.options.sessionFile, this.origin) }
    catch (_error) { throw new MuseDataError('unavailable') }
    if (session === null) throw new MuseDataError('sign-in-required')
    const token = museSessionToken(session.cookie)
    const timeout = AbortSignal.timeout(this.options.requestTimeoutMs)
    const signal = AbortSignal.any([this.stop.signal, timeout])
    try {
      // Node fetch adds no Origin header; the station refuses account-token requests that carry one.
      const response = await (this.options.fetcher ?? fetch)(new URL(`${this.options.path}${path}`, this.origin), {
        method: body === undefined ? 'GET' : 'POST', redirect: 'manual', signal,
        headers: { 'x-muse-account-token': token, accept, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(body === undefined ? {} : { body }),
      })
      return { response, token }
    } catch (_error) {
      throw new MuseDataError(body !== undefined ? 'unconfirmed' : timeout.aborted ? 'timeout' : 'unavailable')
    }
  }

  /**
   * The failure a refused or mistyped reply stands for; its body is cancelled or read only for the station's short reason.
   * @param response - The reply.
   * @param write - Whether the request asked the station to do something.
   * @param novel - Whether it was an original-novel route, whose 404, 422 and 429 answers carry their own meaning.
   * @returns The coded failure.
   */
  private async refused(response: Response, write: boolean, novel: boolean): Promise<MuseDataError> {
    if (response.ok) {
      await response.body?.cancel()
      return new MuseDataError('invalid-response')
    }
    if (novel && response.status === 404) {
      // The station answers both an unknown work and a route it keeps from desktop Muse with 404; only its reason tells them apart.
      const reason = await this.readCapped(response, 4096).then((bytes) => {
        try { return z.object({ error: z.string() }).parse(JSON.parse(new TextDecoder().decode(bytes))).error } catch (_error) { return '' }
      }, () => '')
      return new MuseDataError(reason === NOT_OFFERED ? 'novel-not-offered' : 'not-found')
    }
    await response.body?.cancel()
    if (novel && response.status === 422) return new MuseDataError('novel-refused')
    if (novel && response.status === 429) return new MuseDataError('station-busy')
    return new MuseDataError(failure(response.status, write))
  }

  private async exchange(path: string, body?: string, novel = false): Promise<unknown> {
    const { response, token } = await this.send(path, body, 'application/json')
    if (!response.ok || response.headers.get('content-type')?.split(';')[0]?.trim() !== 'application/json') {
      throw await this.refused(response, body !== undefined, novel)
    }
    const bytes = await this.readCapped(response)
    let text: string
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
    catch (_error) { throw new MuseDataError('invalid-response') }
    if (text.includes(token)) throw new MuseDataError('invalid-response')
    let value: unknown
    try { value = JSON.parse(text) }
    catch (_error) { throw new MuseDataError('invalid-response') }
    return value
  }

  private async readCapped(response: Response, limit = this.options.maxReplyBytes): Promise<Uint8Array> {
    const reader = response.body?.getReader()
    if (reader === undefined) throw new MuseDataError('invalid-response')
    const parts: Uint8Array[] = []
    let total = 0
    for (;;) {
      const next = await reader.read()
      if (next.done) break
      total += next.value.byteLength
      if (total > limit) {
        await reader.cancel()
        throw new MuseDataError('invalid-response')
      }
      parts.push(next.value)
    }
    return Buffer.concat(parts, total)
  }
}

/**
 * Read a station reply schema failure as a coded failure.
 * @param error - Thrown value from a client call.
 * @returns The coded failure for the member.
 */
export function museDataFailure(error: unknown): MuseDataError {
  if (error instanceof MuseDataError) return error
  if (error instanceof z.ZodError) return new MuseDataError('invalid-response')
  return new MuseDataError('unavailable')
}
