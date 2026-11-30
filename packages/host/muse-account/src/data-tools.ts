/** Data-station model tools with the signed-in Muse account: whole-collection (全收录) search, 立即转写 requeue, daily Douyin curve. */
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { MuseDataError, museDataFailure, type MuseDataFailure, type MuseDataStationClient } from './data-station.ts'
import type { MuseDataWorks } from './types.ts'

/** Validated result size of one search. */
export interface MuseDataToolOptions {
  /** Works returned per page. */
  readonly pageSize: number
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
 * Register `data_station_search`, which finds dramas and source novels in the data station's whole collection,
 * `data_station_requeue`, which puts a Hongguo drama back at the front of the transcription queue as the signed-in member,
 * and `data_station_douyin_curve`, which reads one drama's daily Douyin topic play counts.
 * @param ctx - Context with the owning tool registry.
 * @param client - Account-token station transport owned by the plugin.
 * @param options - Validated result size.
 */
export function mountMuseDataTools(ctx: Context, client: Pick<MuseDataStationClient, 'works' | 'rush' | 'douyinCurve'>, options: MuseDataToolOptions): void {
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
}
