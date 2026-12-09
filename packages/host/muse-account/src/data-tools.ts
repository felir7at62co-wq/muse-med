/** Data-station model tools as the signed-in Muse account: rank lists (数据榜), the ADX heat board, 全收录 search, 立即转写, Douyin curves. */
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { snapshotJsonValue, type JsonValue } from '@deepseek-ai/dsh-util-values'
import { MuseDataError, museDataFailure, type MuseDataAudienceNote, type MuseDataFailure, type MuseDataStationClient } from './data-station.ts'
import {
  beijingToday, RANK_PAGE_MAX, RANK_QUERY_MAX, rankDayNumber, rankFilterProblem, rankHeading, rankSpanDays, rankTable,
  readRank,
  type MuseRankStation,
} from './data-rank.ts'
import type { MuseDataWorks, MuseRankCard, MuseRankFilter, MuseRankOptions, MuseRankView } from './types.ts'

/** Validated result size of one search. */
export interface MuseDataToolOptions {
  /** Works returned per page. */
  readonly pageSize: number
  /** The current time, which dates without a year and `from` without `to` are read against. */
  readonly now: () => Date
  /** The web console's 数据榜 page, which the rank card opens with its filter. */
  readonly consoleDataPage: string
}

const PLATFORMS = ['hongguo', 'douyin', 'lvpaopao', 'fanqie', 'qimao'] as const
const HONGGUO_ID = /^hongguo:\d{1,32}$/u
/** Longest search words the station accepts. */
const MAX_QUERY_CHARS = 200
/** Highest page number the station accepts. */
const MAX_PAGE = 100_000
/** Most days one curve read returns to the model. */
const MAX_CURVE_DAYS = 90
/** Days of growth in a row that the curve tool calls rising; the station's daily reading uses the same default. */
const RISING_DAYS = 3
const MAX_CLIP_COMMENTS = 100
const MAX_CLIP_READINGS = 30

/** What each station failure means for the member, shared by the data-station tools; a tool overrides lines about its own arguments. */
export const stationGuidance: Record<MuseDataFailure, string> = {
  'sign-in-required': '未登录 Muse 账号或登录已失效。请用户先在设置中登录 Muse，再重试。',
  'team-access-required': '当前 Muse 账号不在数据站成员名单中，不能查看数据站。请用户联系数据站管理员加入名单。',
  'station-unavailable': '数据站暂时不可用。稍后重试。',
  'invalid-input': `query 最多 ${MAX_QUERY_CHARS} 个字，page 是从 1 开始的整数；重新排队的 id 形如 hongguo:7550544718799588376。`,
  'invalid-response': '数据站返回了无法识别的结果。稍后重试。',
  unconfirmed: '没有取得数据站的结果。稍后重试。',
  timeout: '数据站请求超时，没有取得结果。稍后重试。',
  unavailable: '暂时无法连接数据站，没有取得结果。稍后重试。',
  'not-requeueable': '这部剧正在转写或已经有剧本，数据站没有重新排队。转写进度在数据站的储备看板里。',
  'not-found': '数据站里没有这个编号的作品。先用 data_station_search 找到作品，再用它的 id。',
  'novel-not-offered': '数据站还没有向 Muse 开放原文下载。可以请用户在数据站网页的原小说里下载，再放进工作区。',
  'novel-refused': '原文来源拒绝了这本（要授权，或暂时取不到），数据站没有下成。',
  'station-busy': '数据站的原文下载排队已满。过几分钟再试。',
}

function failed(error: unknown) {
  const code = museDataFailure(error).code
  return { state: 'error' as const, code, guidance: stationGuidance[code] }
}

function listed(work: MuseDataWorks['items'][number]) {
  const metrics: Record<string, number> = {}
  for (const metric of work.metrics) if (metric.value !== null && !(metric.label in metrics)) metrics[metric.label] = metric.value
  return {
    id: work.id, platform: work.platform, title: work.title ?? work.sourceId,
    ...(work.author === null ? {} : { author: work.author }),
    ...(work.tags.length === 0 ? {} : { tags: work.tags.slice(0, 8) }),
    ...(work.episodeCount === null ? {} : { episodes: work.episodeCount }),
    ...(work.wordCount === null ? {} : { words: work.wordCount }),
    metrics, board: work.board, ...(work.rank === null ? {} : { rank: work.rank }), observedAt: work.observedAt,
    ...(work.description === '' ? {} : { description: work.description }),
  }
}

/**
 * Register `data_station_rank`, which reads one rank list (数据榜) and shows it as a rank card, `data_station_search`, which finds
 * dramas and source novels in the data station's whole collection,
 * `data_station_requeue`, which puts a Hongguo drama back at the front of the transcription queue as the signed-in member,
 * `data_station_douyin_curve`, which reads one drama's daily Douyin topic play counts, and `data_station_douyin_clips`,
 * which reads a drama's Douyin clips and hot comments and keeps the audience summary a Bot writes from them.
 * `data_station_adx_board` reads the ADX heat board the station collects each day.
 * @param ctx - Context with the owning tool registry.
 * @param client - Account-token station transport owned by the plugin.
 * @param options - Validated result size, the clock and the console's 数据榜 page.
 */
export function mountMuseDataTools(ctx: Context, client: Pick<MuseDataStationClient, 'works' | 'rush' | 'douyinCurve' | 'douyinClips' | 'saveAudience' | 'adxBoard'> & MuseRankStation,
  options: MuseDataToolOptions): void {
  mountMuseRankTool(ctx, client, options)
  ctx.tools.register(defineTool({
    name: 'data_station_search', deferLoading: true,
    description: '在数据站的全收录里找剧和原著：红果短剧、抖音、绿泡泡的短剧和番茄、七猫的小说，使用当前登录的 Muse 账号。'
      + 'query 按剧名、作者、编号、简介和标签匹配，不填则列出最近收录的作品；platform 限定平台，不填则搜全部平台。'
      + `每页 ${options.pageSize} 部，最近采到的在前；每部带数据站编号 id、集数或字数、平台指标（如热度、收藏、在读）、最近所在榜单和名次、采集时间和简介开头。`
      + '这里是团队数据站已经收录的作品，不是平台实时搜索；找不到时换个关键词或去掉 platform 再试。',
    parameters: {
      query: { type: 'string', description: `剧名、作者、编号或关键词，最多 ${MAX_QUERY_CHARS} 字；不填则列出最近收录的作品。` },
      platform: { type: 'string', enum: PLATFORMS, description: 'hongguo 红果短剧，douyin 抖音，lvpaopao 绿泡泡，fanqie 番茄小说，qimao 七猫小说；不填则搜全部平台。' },
      page: { type: 'integer', description: '页码，从 1 开始，默认 1。' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    // One read-only station request bounded by `dataRequestTimeoutMs`; it may run beside the platform searches.
    isConcurrencySafe: () => true,
    presentCall: args => ({ card: 'generic', title: args.query ?? args.platform ?? '全收录', kind: 'read' }),
    async execute(args) {
      try {
        const query = args.query?.trim() ?? ''
        const page = args.page ?? 1
        if (query.length > MAX_QUERY_CHARS || !Number.isSafeInteger(page) || page < 1 || page > MAX_PAGE) throw new MuseDataError('invalid-input')
        const found = await client.works({
          ...(args.platform === undefined ? {} : { platform: args.platform }), ...(query === '' ? {} : { q: query }), page, limit: options.pageSize,
        })
        return { state: 'ok' as const, total: found.total, page: found.page, pages: Math.ceil(found.total / options.pageSize), works: found.items.map(listed),
          ...(found.items.length === 0 ? { guidance: '没有找到。换个关键词，或去掉 platform 搜全部平台。' } : {}) }
      } catch (error) { return failed(error) }
    },
  }))
  ctx.tools.register(defineTool({
    name: 'data_station_requeue', deferLoading: true,
    description: '把一部红果短剧放回数据站转写队列最前（立即转写），使用当前登录的 Muse 账号，记在这个账号名下。'
      + '用于待处理、失败或被淘汰的剧再转一次：已下载的原片和已通过的集沿用，没通过的集再给一轮。正在转写或已有剧本的剧不会重新排队。'
      + '排队后由云端 Muse 的转写 Bot 领取。',
    parameters: {
      id: { type: 'string', required: true, description: '数据站编号，形如 hongguo:7550544718799588376。' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    presentCall: args => ({ card: 'generic', title: args.id, kind: 'execute' }),
    async execute(args) {
      try {
        const id = args.id.trim()
        if (!HONGGUO_ID.test(id)) throw new MuseDataError('invalid-input')
        const job = await client.rush(id)
        return { state: 'ok' as const, id: job.workId, jobState: job.state, lane: job.lane }
      } catch (error) { return failed(error) }
    },
  }))
  ctx.tools.register(defineTool({
    name: 'data_station_douyin_curve', deferLoading: true,
    description: '读一部剧在抖音同名话题上的每日播放量，来自数据站每天北京时间 06:00 的读数，使用当前登录的 Muse 账号。'
      + '每天一行：日期、播放量、比前一天多了多少（日增）；数据站那天没读到（抖音号被暂停或额度用完）就没有那一天，不会拿别的数补上。'
      + `rising 表示最近 ${RISING_DAYS} 天每天都在涨。只有找到了同名话题的剧才有读数；先用 data_station_search 拿到作品 id。`,
    parameters: {
      id: { type: 'string', required: true, description: '数据站编号，形如 hongguo:7550544718799588376。' },
      days: { type: 'integer', description: `看最近几天，1 到 ${MAX_CURVE_DAYS}，默认 14。` },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    presentCall: args => ({ card: 'generic', title: args.id, kind: 'read' }),
    async execute(args) {
      try {
        const id = args.id.trim()
        const days = args.days ?? 14
        if (!Number.isSafeInteger(days) || days < 1 || days > MAX_CURVE_DAYS) throw new MuseDataError('invalid-input')
        const curve = await client.douyinCurve(id, days)
        const points = curve.points.map(point => ({ day: point.day, views: point.viewCount, gain: point.gain }))
        const tail = points.slice(-RISING_DAYS)
        const rising = tail.length === RISING_DAYS && tail.every(point => point.gain !== null && point.gain > 0)
        return { state: 'ok' as const, id: curve.workId, topic: curve.topicName, hashtagId: curve.hashtagId, rising, days: points,
          ...(points.length === 0 ? { guidance: curve.hashtagId === null
            ? '数据站还没找到这部剧的同名抖音话题，所以没有每日读数。'
            : '这段时间数据站没有读到这部剧的话题（可能抖音号都被暂停或额度用完），这些天留空。' } : {}) }
      } catch (error) {
        const result = failed(error)
        if (result.code === 'novel-not-offered') return { ...result, guidance: '数据站还没有向 Muse 开放抖音每日曲线，要等数据站下一次发版。' }
        if (result.code === 'invalid-input') return { ...result, guidance: `id 形如 hongguo:7550544718799588376，days 是 1 到 ${MAX_CURVE_DAYS} 的整数。` }
        return result
      }
    },
  }))
  ctx.tools.register(defineTool({
    name: 'data_station_douyin_clips', deferLoading: true,
    description: '读一部剧在抖音上的切片和热评，来自数据站按剧名定期收集的记录，使用当前登录的 Muse 账号。'
      + '切片：链接、标题、作者昵称、发布时间、怎么认出是这部剧的（topic 带本剧话题、series 合集同名、title 文案含完整剧名），以及最新点赞、评论、分享、收藏数和最近几次读数，看涨势。'
      + '热评：点赞最多的几条切片下的热门评论，文字、点赞数和时间；不含评论人。'
      + 'audience 是之前写下的「观众在说」摘要，stale 为 true 表示之后又收到了新评论。需要时读热评自己写三到五句，'
      + '用 audience_summary 存回，供选题和改编复用。要某条切片的视频做转写时，用 douyin_download 下载它的 clipId，视频存到 TOS，不留在本机。'
      + '只有候选和储备里的剧才收集；新进的剧当天收，热剧两天一次，其他每周一次。先用 data_station_search 拿到作品 id。',
    parameters: {
      id: { type: 'string', required: true, description: '数据站编号，形如 hongguo:7550544718799588376。' },
      comments: { type: 'integer', description: `返回几条热评，点赞多的在前，1 到 ${MAX_CLIP_COMMENTS}，默认 30。` },
      readings: { type: 'integer', description: `每条切片返回最近几次读数，1 到 ${MAX_CLIP_READINGS}，默认 6。` },
      audience_summary: { type: 'string', description: '要存的「观众在说」摘要，三到五句，最多 1000 字；先存再返回最新记录。不存就不填。' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    presentCall: args => ({ card: 'generic', title: args.id, kind: args.audience_summary === undefined ? 'read' : 'execute' }),
    async execute(args) {
      let savedAudience: MuseDataAudienceNote | undefined
      try {
        const id = args.id.trim()
        const comments = args.comments ?? 30
        const readings = args.readings ?? 6
        if (!Number.isSafeInteger(comments) || comments < 1 || comments > MAX_CLIP_COMMENTS
          || !Number.isSafeInteger(readings) || readings < 1 || readings > MAX_CLIP_READINGS) throw new MuseDataError('invalid-input')
        const summary = args.audience_summary?.trim()
        if (summary !== undefined && summary !== '') savedAudience = await client.saveAudience(id, summary)
        const found = await client.douyinClips(id, readings, comments)
        const clips = found.clips.map((clip) => {
          const oldest = clip.history.at(-1)
          const latest = clip.latest
          const gained = oldest !== undefined && latest !== null && oldest.measuredAt !== latest.measuredAt
            && latest.likes !== null && oldest.likes !== null
            ? { likesGained: latest.likes - oldest.likes, since: oldest.measuredAt } : {}
          return { clipId: clip.clipId, url: clip.url, title: clip.title, author: clip.authorName, publishedAt: clip.publishedAt,
            matchedBy: clip.matchedBy, likes: latest?.likes ?? null, comments: latest?.comments ?? null, shares: latest?.shares ?? null,
            saves: latest?.saves ?? null, readAt: latest?.measuredAt ?? null, ...gained }
        })
        return { state: 'ok' as const, id: found.workId, collectedAt: found.collectedAt, nextDueAt: found.nextDueAt, clips,
          comments: found.comments.map(({ clipId, text, likes, postedAt }) => ({ clipId, text, likes, postedAt })),
          audience: found.audience,
          ...found.collectedAt === null ? { guidance: '数据站还没收集这部剧的切片：只收候选和储备里的剧，新进的剧当天收。' }
            : clips.length === 0 ? { guidance: found.note ?? '上次收集没有认出这部剧的切片。' } : {} }
      } catch (error) {
        const result = failed(error)
        if (savedAudience !== undefined) return { ...result, saved_audience: savedAudience,
          guidance: '「观众在说」已保存。切片回读失败，重试时只读切片。' }
        if (result.code === 'novel-not-offered') return { ...result, guidance: '数据站还没有向 Muse 开放抖音切片，要等数据站下一次发版。' }
        if (result.code === 'invalid-input') return { ...result, guidance: `id 形如 hongguo:7550544718799588376；comments 是 1 到 ${MAX_CLIP_COMMENTS}，readings 是 1 到 ${MAX_CLIP_READINGS}，audience_summary 最多 1000 字。` }
        return result
      }
    },
  }))
  mountMuseAdxTool(ctx, client, options)
}

const ADX_TOOL = 'data_station_adx_board'
const ADX_PAGE_DEFAULT = 20
/** What a failed ADX collection means for the model and the person it answers. */
const ADX_FAILURES: Record<string, string> = {
  'login-expired': 'ADX 登录已过期，要管理员在管理台「连接器」里重新保存 ADX 的 Cookie',
  network: '服务器连不上 ADX', 'vpn-down': 'ADX 的 VPN 没连上', 'vpn-auth': 'ADX 的 VPN 账号、密码或配置没通过，要管理员在管理台「连接器」里核对',
  'access-denied': 'ADX 拒绝了这次访问', 'risk-control': 'ADX 要求检查账号安全，要管理员处理', 'rate-limited': 'ADX 限制了访问频率',
  'site-changed': 'ADX 页面变了，采集读不出榜单，要开发处理', incomplete: '这次榜单没有读完整',
}
const ADX_FAILURE_UNKNOWN = '这次采集没有完成'

function mountMuseAdxTool(ctx: Context, client: Pick<MuseDataStationClient, 'adxBoard'>, { now }: MuseDataToolOptions): void {
  ctx.tools.register(defineTool({
    name: ADX_TOOL, deferLoading: true,
    description: '读 ADX 短剧热力榜，使用当前登录的 Muse 账号：团队每天从 ADX 采集的短剧热力日榜，每部有名次 rank、剧名 title、标签 tags、热力值 heat 和累计热力值 totalHeat。'
      + '热力值是 ADX 给的原文数字（如 2w），不是播放量也不是金额，只在这张榜里比高低，不要和别的平台的数字相加或换算。'
      + '结果带榜单日期 date、采集时间 collectedAt、距今几天 daysOld 和整张榜的部数 covered。最近一次采集失败或读到的部数明显偏少时，仍给最后一版完整的榜，'
      + 'lastCollection 写那次采集的结果，guidance 提醒这不是最新的。其他平台的榜用 data_station_rank，ADX 榜不在它里面。',
    parameters: {
      q: { type: 'string', description: `在剧名和标签里找，最多 ${RANK_QUERY_MAX} 字；不填则从第 1 名往下看。` },
      limit: { type: 'integer', description: `每页几部，1 到 ${RANK_PAGE_MAX}，默认 ${ADX_PAGE_DEFAULT}。` },
      page: { type: 'integer', description: '页码，从 1 开始，默认 1。' },
    },
    // One read-only station request bounded by `dataRequestTimeoutMs`; it may run beside other station reads.
    isConcurrencySafe: () => true,
    output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    presentCall: args => ({ card: 'generic', title: (args.q ?? '').trim() === '' ? 'ADX 热力榜' : (args.q ?? '').trim(), kind: 'read' }),
    async execute(args) {
      try {
        const query = args.q?.trim() ?? ''
        const page = args.page ?? 1
        const limit = args.limit ?? ADX_PAGE_DEFAULT
        if (query.length > RANK_QUERY_MAX || !Number.isSafeInteger(page) || page < 1 || page > MAX_PAGE
          || !Number.isSafeInteger(limit) || limit < 1 || limit > RANK_PAGE_MAX) throw new MuseDataError('invalid-input')
        const board = await client.adxBoard()
        const attempt = board.lastAttempt
        const lastCollection = attempt === null ? undefined : attempt.status === 'complete'
          ? { state: 'ok' as const, at: attempt.finishedAt }
          : attempt.status === 'suspect'
            ? { state: 'suspect' as const, at: attempt.finishedAt, read: attempt.detail?.total ?? null, previousBoard: attempt.detail?.previousTotal ?? null }
            : { state: 'failed' as const, at: attempt.finishedAt, reason: ADX_FAILURES[attempt.reason ?? ''] ?? ADX_FAILURE_UNKNOWN }
        const latest = board.latest
        if (latest === null) {
          return { state: 'ok' as const, board: 'ADX 短剧热力榜', total: 0, works: [], ...lastCollection === undefined ? {} : { lastCollection },
            guidance: board.configured ? 'ADX 还没有采到完整的一版榜单；lastCollection 是最近一次采集的结果。稍后再试。'
              : 'ADX 采集还没有开通，没有榜单。请用户联系管理员在管理台「连接器」里配置 ADX。' }
        }
        const words = query.toLowerCase()
        const found = latest.entries.filter(entry => words === '' || entry.title.toLowerCase().includes(words)
          || (entry.tags ?? []).some(tag => tag.toLowerCase().includes(words)))
        const today = rankDayNumber(beijingToday(now()))
        const made = rankDayNumber(latest.boardDate)
        const notes = [
          ...lastCollection === undefined || lastCollection.state === 'ok' ? []
            : [`最近一次采集${lastCollection.state === 'failed' ? '没有成功' : '读到的部数少了一半以上，没有采用'}，下面是 ${latest.boardDate} 的榜单，不是最新的。`],
          ...found.length === 0 ? ['没有剧名或标签对得上 q 的作品，去掉 q 再试。'] : [],
        ]
        return { state: 'ok' as const, board: 'ADX 短剧热力榜', date: latest.boardDate, collectedAt: latest.observedAt,
          ...today === undefined || made === undefined ? {} : { daysOld: Math.max(0, today - made) },
          covered: latest.coverage.total, total: found.length, page, pages: Math.max(1, Math.ceil(found.length / limit)),
          works: found.slice((page - 1) * limit, page * limit).map(entry => ({
            rank: entry.rank, title: entry.title, ...entry.tags === null || entry.tags.length === 0 ? {} : { tags: entry.tags.slice(0, 8) },
            ...entry.sourceMetrics.consumeNum === null ? {} : { heat: entry.sourceMetrics.consumeNum },
            ...entry.sourceMetrics.totalConsumeNum === null ? {} : { totalHeat: entry.sourceMetrics.totalConsumeNum },
          })),
          ...lastCollection === undefined ? {} : { lastCollection }, ...notes.length === 0 ? {} : { guidance: notes.join('') } }
      } catch (error) {
        const result = failed(error)
        if (result.code === 'novel-not-offered' || result.code === 'not-found') return { ...result, guidance: '数据站还没有开放 ADX 热力榜，要等数据站下一次发版。' }
        if (result.code === 'invalid-input') return { ...result, guidance: `q 最多 ${RANK_QUERY_MAX} 字，limit 是 1 到 ${RANK_PAGE_MAX}，page 是从 1 开始的整数。` }
        return result
      }
    },
  }))
}

/** The `kind` of a `data_station_rank` result's presentation metadata. */
export const RANK_CARD_KIND = 'muse_rank_card'
const RANK_TOOL = 'data_station_rank'
/** Rows the completed call's text presentation shows. */
const RANK_TEXT_ROWS = 10
const RANK_PAGE_DEFAULT = 20
const MONTH_DAY = /^(\d{2})-(\d{2})$/u

/** Words compared without spaces, case or a trailing 榜. */
function plain(value: string): string {
  return value.replace(/\s+/gu, '').replace(/榜$/u, '').toLowerCase()
}

/**
 * A Beijing date not after today, from `YYYY-MM-DD`, or from `MM-DD` read as the latest such day.
 * @param value - The date as given.
 * @param today - Today's Beijing date.
 * @returns `YYYY-MM-DD`, or undefined for text that is not a date.
 */
function dayOf(value: string, today: string): string | undefined {
  const text = value.trim()
  if (rankDayNumber(text) !== undefined) return text <= today ? text : undefined
  const parts = MONTH_DAY.exec(text)
  if (parts === null) return undefined
  const year = Number(today.slice(0, 4))
  return [year, year - 1].map(y => `${y}-${parts[1]}-${parts[2]}`).find(candidate => rankDayNumber(candidate) !== undefined && candidate <= today)
}

type RankArgs = {
  platform?: string | undefined
  list?: string | undefined
  category?: string | undefined
  date?: string | undefined
  from?: string | undefined
  to?: string | undefined
  q?: string | undefined
  limit?: number | undefined
  page?: number | undefined
}

/**
 * The filter a `data_station_rank` call names, matching platform, list and category by the station's labels or IDs.
 * @param options - The station's rank options.
 * @param args - The call's arguments.
 * @param today - Today's Beijing date.
 * @returns The filter, or what to tell the model when an argument does not fit.
 */
function rankFilterOf(options: MuseRankOptions, args: RankArgs, today: string): { filter: MuseRankFilter } | { guidance: string } {
  const named = <T extends { id: string; label: string }>(
    items: readonly T[], value: string, extra: (item: T) => readonly string[] = () => [],
  ) =>
    items.find(item => [item.id, item.label, ...extra(item)].some(name => plain(name) === plain(value)))
    ?? items.find(item => plain(value).startsWith(plain(item.label)) && plain(item.label) !== '')
  const platform = args.platform === undefined
    ? options.platforms.find(entry => entry.id === options.defaults.platform)
    : named(options.platforms, args.platform)
  if (platform === undefined) return { guidance: `platform 只能是：${options.platforms.map(entry => entry.label).join('、')}。` }
  const category = args.category === undefined || args.category.trim() === '' ? null : named(options.categories, args.category, entry => entry.hint === null ? [] : [entry.hint])
  if (category === undefined) return { guidance: `category 只能是：${options.categories.map(entry => entry.label).join('、')}，不填就是全部。` }
  if (category !== null && !platform.categories) return { guidance: `${platform.label}没有大类，去掉 category 再试。` }
  const lists = platform.lists.filter(entry => category === null || entry.category === null || entry.category === category.id)
  const list = args.list === undefined ? lists.find(entry => entry.id === platform.defaultList) ?? lists[0] : named(lists, args.list)
  if (list === undefined) return { guidance: `${platform.label}${category === null ? '' : `的${category.label}`}能看的榜单：${lists.map(entry => entry.label).join('、')}。` }
  let from: string | null = null
  let to: string | null = null
  if (args.date !== undefined) {
    if (args.from !== undefined || args.to !== undefined) return { guidance: 'date 和 from、to 只能用一种：看一天用 date，看一段用 from 和 to。' }
    from = to = dayOf(args.date, today) ?? null
    if (from === null) return { guidance: 'date 写成 YYYY-MM-DD 或 MM-DD，不能晚于今天。' }
  } else if (args.from !== undefined) {
    from = dayOf(args.from, today) ?? null
    to = args.to === undefined ? today : dayOf(args.to, today) ?? null
    if (from === null || to === null || to < from) return { guidance: 'from、to 写成 YYYY-MM-DD 或 MM-DD，from 不晚于 to，都不晚于今天。' }
  } else if (args.to !== undefined) return { guidance: '只给 to 不行：给 from（只给 from 就到今天），或者用 date 看一天。' }
  const filter: MuseRankFilter = {
    platform: platform.id, list: list.id, category: category?.id ?? null, from, to, q: args.q?.trim() ?? '', page: args.page ?? 1, limit: args.limit ?? RANK_PAGE_DEFAULT,
  }
  switch (rankFilterProblem(options, filter)) {
    case undefined: return { filter }
    case 'range': return { guidance: `起止最多 ${options.maxRangeDays} 天，现在是 ${rankSpanDays(filter.from ?? '', filter.to ?? '')} 天。` }
    case 'page': return { guidance: `limit 是 1 到 ${RANK_PAGE_MAX}，page 从 1 开始，q 最多 ${RANK_QUERY_MAX} 字。` }
    case 'list': case 'category': case 'dates': return { guidance: '平台、榜单、大类或日期对不上数据站的选项，换一个再试。' }
  }
}

/**
 * The model-facing result of one rank read: the filter in words, what it covers and one compact row per work.
 * @param view - The rank read.
 * @param categories - Category labels by ID.
 * @returns The result.
 */
function rankResult(view: MuseRankView, categories: ReadonlyMap<string, string>) {
  const range = view.days !== null && view.days > 1 && (view.kind === 'board' || view.kind === 'douyin-gain')
  return {
    state: 'ok' as const, summary: rankHeading(view), command: view.command, total: view.total, page: view.filter.page,
    pages: Math.max(1, Math.ceil(view.total / view.filter.limit)),
    works: view.items.map((entry, index) => {
      const values: Record<string, number> = {}
      view.columns.forEach((column, at) => {
        const value = entry.values[at]
        if (value !== null && value !== undefined) values[column.label] = value
      })
      return {
        rank: entry.position ?? (view.filter.page - 1) * view.filter.limit + index + 1, id: entry.id, title: entry.title,
        ...entry.category === null ? {} : { category: categories.get(entry.category) ?? entry.category },
        ...entry.tags.length === 0 ? {} : { tags: [...entry.tags] }, ...values,
        ...entry.change === null ? {} : { change: entry.change },
        ...range && entry.daysOnBoard !== null ? { daysOnBoard: `${entry.daysOnBoard}/${view.days}` } : {},
        ...entry.averageRank === null ? {} : { averageRank: Math.round(entry.averageRank * 10) / 10 },
        ...entry.firstCollectedAt === null ? {} : { firstCollectedAt: entry.firstCollectedAt },
        ...entry.rising === true ? { rising: true } : {},
      }
    }),
    ...view.items.length === 0 ? { guidance: view.filter.q === '' ? '这组筛选下没有作品。换个日期或榜单再试。' : '没有剧名或标签对得上 q 的作品，去掉 q 再试。' } : {},
  }
}

/**
 * The rank read a completed call's card carries, read back from its presentation metadata.
 * @param meta - The call's presentation metadata.
 * @returns The read, or undefined when the call carries no card.
 */
function rankViewOf(meta: unknown): MuseRankView | undefined {
  if (typeof meta !== 'object' || meta === null || !('kind' in meta) || meta.kind !== RANK_CARD_KIND || !('view' in meta)) return undefined
  const { view } = meta
  if (typeof view !== 'object' || view === null || !('items' in view) || !Array.isArray(view.items)) return undefined
  // `view` is the MuseRankView this tool wrote into its own metadata a moment earlier.
  return view as MuseRankView
}

function mountMuseRankTool(ctx: Context, client: MuseRankStation, { now, consoleDataPage }: MuseDataToolOptions): void {
  ctx.tools.register(defineTool({
    name: RANK_TOOL, deferLoading: true,
    description: '读数据站的数据榜，使用当前登录的 Muse 账号：一个平台的一个榜单，可以按大类筛，看一天或一段日期。看榜、比较热度、找最近火的剧时默认用它；'
      + 'hongguo_rankings 是实时抓红果官方榜，只在数据站读不到时备用。'
      + '平台：红果、抖音、绿泡泡、番茄、七猫（也认 hongguo 这类 id），默认红果。榜单默认「全部收录」（这个平台收进来的全部作品，按热度排）；'
      + '红果还有漫剧热播、AI 热播、真人热播、综合新剧、综合收藏，抖音有抖音日增榜（候选和储备里的红果剧，按抖音同名话题每天涨了多少播放量排），'
      + '其他平台用它自己的榜。大类：漫剧、AI剧、真人剧，只有红果和抖音有。'
      + '日期：date 看一天；from、to 看一段，含两头；都不填时榜单看最新一天，全部收录不限日期。一天是那天的官方名次和涨跌（change，正数是上升）；'
      + '一段是数据站按每天的榜合算，上榜天数多的在前（daysOnBoard，写成上了几天/一共几天），再看平均名次（averageRank）；没采到的日子不补。'
      + '全部收录选了日期时，是这段时间新收进来的作品（firstCollectedAt）。'
      + '结果同时作为数据榜卡片显示给用户，用户能在卡片上自己改筛选；回答时说要点，不必把整张表重抄。'
      + '聊天应用里看不到卡片：消息开头是 [Chat app group …] 时，回答里用 Markdown 表格列出前 10 部（名次、剧名和主要指标）。'
      + '用户发来的「muse rank --platform … --list …」就是这个工具的参数，照着填。',
    parameters: {
      platform: { type: 'string', description: '红果 / 抖音 / 绿泡泡 / 番茄 / 七猫，或 hongguo、douyin、lvpaopao、fanqie、qimao；默认红果。' },
      list: { type: 'string', description: '榜单名，如 全部收录、漫剧热播、综合收藏、抖音日增榜；默认全部收录。对不上时结果里会列出这个平台能看的榜单。' },
      category: { type: 'string', description: '漫剧 / AI剧 / 真人剧；不填就是全部。只有红果和抖音有大类。' },
      date: { type: 'string', description: '看一天：YYYY-MM-DD 或 MM-DD（北京日期）。不和 from、to 一起用。' },
      from: { type: 'string', description: '看一段的第一天：YYYY-MM-DD 或 MM-DD；只给 from 就到今天。' },
      to: { type: 'string', description: '看一段的最后一天，含这天。' },
      q: { type: 'string', description: `在结果里按剧名和标签找，最多 ${RANK_QUERY_MAX} 字。` },
      limit: { type: 'integer', description: `每页几部，1 到 ${RANK_PAGE_MAX}，默认 ${RANK_PAGE_DEFAULT}。` },
      page: { type: 'integer', description: '页码，从 1 开始，默认 1。' },
    },
    output: {
      schema: { type: 'json' },
      // The card is for the person's screen; the model reads the result without it.
      render: (_args, value) => {
        if (typeof value !== 'object' || value === null || Array.isArray(value)) return [{ type: 'text', text: JSON.stringify(value) }]
        const { card: _card, ...result } = value
        return [{ type: 'text', text: JSON.stringify(result) }]
      },
      presentationMeta: (_args, value) => (typeof value === 'object' && value !== null && !Array.isArray(value) ? value['card'] : undefined),
    },
    presentCall: args => ({ card: 'generic', title: [args.platform ?? '红果', args.list ?? '全部收录', args.category].filter(Boolean).join(' · '), kind: 'read' }),
    presentResult: (_args, result) => {
      const view = rankViewOf(result.meta)
      return view === undefined ? undefined : { card: 'generic', title: rankHeading(view), content: [{ type: 'text', text: rankTable(view, RANK_TEXT_ROWS) }] }
    },
    async execute(args) {
      try {
        const options = await client.rankOptions()
        const chosen = rankFilterOf(options, args, beijingToday(now()))
        if ('guidance' in chosen) return { state: 'error' as const, code: 'invalid-input' as const, guidance: chosen.guidance }
        const view = await readRank(client, options, chosen.filter)
        const card: MuseRankCard = { kind: RANK_CARD_KIND, view, consolePage: consoleDataPage }
        // A lossless JSON copy of the card, which the presentation metadata carries.
        const snapshot = snapshotJsonValue<object>(card)
        if (snapshot === undefined) throw new MuseDataError('invalid-response')
        return { ...rankResult(view, new Map(options.categories.map(entry => [entry.id, entry.label]))), card: snapshot as JsonValue }
      } catch (error) {
        const result = failed(error)
        if (result.code === 'novel-not-offered') return { ...result, guidance: '数据站还没有开放数据榜，要等数据站下一次发版。现在可以用 hongguo_rankings 看红果官方榜。' }
        if (result.code === 'not-found') return { ...result, guidance: '数据站还没有采到这个榜单在这些日子的数据。换个日期，或者先不填日期看最新一天。' }
        if (result.code === 'invalid-input') return { ...result, guidance: '数据站不接受这组筛选。换个榜单或日期再试。' }
        return result
      }
    },
  }))
}
