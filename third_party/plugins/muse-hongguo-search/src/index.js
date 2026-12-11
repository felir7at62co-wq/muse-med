/** Muse/DSH Cordis plugin: public Hongguo metadata tools, with no install-time code. */
import { HongguoClient } from './client.js';
import { BOARDS } from './parser.js';
export const name = 'muse-hongguo-search';
export const inject = ['tools'];
export { HongguoClient, resolveConfig } from './client.js';

const nullable = type => ({ oneOf: [{ type }, { type: 'null' }] });
const metricSchema = { type: 'object', additionalProperties: false,
  properties: { raw: nullable('string'), value: nullable('number'), approximate: { type: 'boolean' }, precisionStep: nullable('number') },
  required: ['raw', 'value', 'approximate', 'precisionStep'] };
const missingMetricsSchema = { type: 'array', items: { type: 'object', additionalProperties: false,
  properties: { field: { type: 'string', enum: ['collection', 'likes', 'heat'] }, reason: { type: 'string', enum: ['not_displayed', 'unparseable'] } },
  required: ['field', 'reason'] } };
const metricFieldCoverageSchema = { type: 'object', additionalProperties: false,
  properties: { known: { type: 'integer' }, missing: { type: 'integer' }, complete: { type: 'boolean' } }, required: ['known', 'missing', 'complete'] };
const metricCoverageSchema = { type: 'object', additionalProperties: false,
  properties: { scope: { type: 'string', enum: ['fetched_ranking_observations'] }, observations: { type: 'integer' }, complete: { type: 'boolean' },
    fields: { type: 'object', additionalProperties: false,
      properties: { collection: metricFieldCoverageSchema, likes: metricFieldCoverageSchema, heat: metricFieldCoverageSchema }, required: ['collection', 'likes', 'heat'] } },
  required: ['scope', 'observations', 'complete', 'fields'] };
const itemSchema = { type: 'object', additionalProperties: true, properties: {
  seriesId: { type: 'string' }, title: { type: 'string' }, url: { type: 'string' },
  watchPageUrl: nullable('string'), urlKind: { type: 'string' }, watchPageKind: { type: 'string' }, coverUrl: nullable('string'), description: { type: 'string' }, tags: { type: 'array', items: { type: 'string' } },
  collection: metricSchema, likes: metricSchema, episodeCount: nullable('integer'), accessibleEpisodeCount: nullable('integer'), accessNote: nullable('string'), episodeStatus: nullable('string'),
  heat: { type: 'object', additionalProperties: true, properties: { raw: nullable('string'), value: nullable('number') } },
  rating: nullable('number'), scoreText: nullable('string'), sourceUrl: { type: 'string' }, fetchedAt: { type: 'string' },
  actors: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { name: { type: 'string' }, role: { type: 'string' } }, required: ['name', 'role'] } },
  observations: { type: 'array', items: { type: 'object', additionalProperties: true, properties: { board: { type: 'string' }, page: { type: 'integer' }, rank: { type: 'integer' }, sourceUrl: { type: 'string' }, fetchedAt: { type: 'string' }, updateDate: nullable('string'), sourceFormat: { type: 'string' }, collection: metricSchema, likes: metricSchema, heat: metricSchema, missingMetrics: missingMetricsSchema } } },
  conflicts: { type: 'array', items: { type: 'object', additionalProperties: true, properties: { field: { type: 'string' }, values: { type: 'array', items: { type: 'number' } } } } },
  thresholdStatus: { type: 'string', enum: ['meets', 'below', 'uncertain', 'unknown'] },
}, required: ['seriesId', 'title', 'url', 'collection'] };
const outputSchema = { type: 'object', additionalProperties: true, properties: {
  scope: { type: 'string' }, items: { type: 'array', items: itemSchema },
  fetchedAt: { type: 'string' }, fromCache: { type: 'boolean' }, note: { type: 'string' },
  coverage: { type: 'object', additionalProperties: true, properties: {
    pagesFetched: { type: 'integer' }, pagesExpected: { type: 'integer' }, uniqueSeries: { type: 'integer' }, complete: { type: 'boolean' },
    metrics: metricCoverageSchema,
    truncated: { type: 'boolean' }, failures: { type: 'array', items: { type: 'object', additionalProperties: true } },
  } },
}, required: ['items', 'fetchedAt', 'fromCache'] };
const common = {
  refresh: { type: 'boolean', description: '默认false；true跳过短期内存缓存重新读取公开网页' },
};
const paging = {
  limit: { type: 'integer', description: '返回条数，默认20，范围1–400；搜索工具默认10且最大10' },
  offset: { type: 'integer', description: '结果数组偏移，默认0；搜索中仅切分首屏窗口，不触发官网翻页' },
};
const boards = { type: 'array', items: { type: 'string', enum: BOARDS }, description: '榜单范围，默认全部四榜；综合/真人/AI/漫剧' };

/** Raw ToolDefinition input validation; Muse validates canonical output after execution. */
function validateArgs(value, properties, required = []) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Tool arguments must be an object');
  for (const key of required) if (!Object.hasOwn(value, key)) throw new TypeError(`Missing argument: ${key}`);
  for (const [key, entry] of Object.entries(value)) {
    const spec = properties[key];
    if (!spec || !Object.hasOwn(properties, key)) throw new TypeError(`Unknown argument: ${key}`);
    if (spec.type === 'integer' ? !Number.isSafeInteger(entry) : spec.type === 'array' ? !Array.isArray(entry) : typeof entry !== spec.type) throw new TypeError(`Invalid argument: ${key}`);
  }
  return value;
}

/** A metric the App search does not report. */
const UNKNOWN_METRIC = Object.freeze({ raw: null, value: null, approximate: false, precisionStep: null });

/**
 * Search by keyword: through the `hongguoAppSearch` service of muse-hongguo-download when it runs, otherwise, or when that
 * search fails, through the official site's keyword search with the App search's reason in `appSearch`.
 * @param {unknown} appSearch The service, checked here because this plugin cannot import its types.
 * @param {{ query: string, limit?: number, offset?: number }} options Validated tool arguments.
 * @param {AbortSignal} signal Cancels the search.
 * @param {() => Promise<object>} official The official site's keyword search.
 * @returns {Promise<object>} One window of results.
 */
async function search(appSearch, options, signal, official) {
  if (typeof appSearch?.find !== 'function') return official();
  const query = typeof options.query === 'string' ? options.query.trim() : '';
  if (!query || query.length > 80) return official();
  const limit = options.limit ?? 10, offset = options.offset ?? 0;
  if (limit < 1 || limit > 10 || offset < 0) throw new TypeError('search limit must be 1..10 and offset nonnegative');
  const answer = await appSearch.find(query, signal);
  if (answer.state !== 'ok') return { ...await official(), appSearch: { code: answer.code, message: answer.message } };
  const items = answer.found.map(item => ({ seriesId: item.seriesId, title: item.title, url: `https://hongguoduanju.com/detail?series_id=${item.seriesId}`,
    collection: UNKNOWN_METRIC, episodeCount: item.episodes ?? null }));
  return { scope: 'hongguo_app_search_first_page', query, items: items.slice(offset, offset + limit), availableInWindow: items.length, offset, limit,
    complete: false, fromCache: answer.cached,
    note: '红果 App 搜索第一页，按红果给的顺序；收藏数不在搜索结果里，要看就用 hongguo_detail。要下载就把 seriesId 或剧名交给 hongguo_download。' };
}

/**
 * Register four read-only tools. ctx.tools.register owns registration cleanup. `hongguo_search` may run beside other tool
 * calls, because the client's request queue still sends one request at a time, and it is bounded by `searchTimeoutMs`.
 */
export function apply(ctx, config = {}) {
  const client = new HongguoClient(config);
  ctx.effect(() => () => client.dispose(), 'hongguo: abort requests and clear memory cache');
  const definitions = [
    { name: 'hongguo_search', title: '搜索红果短剧', method: 'search',
      description: '当用户说找红果短剧、按剧名找剧时用。先用红果下载插件带的红果 App 搜索（和下载同一个匿名身份，不登录），返回第一页里的剧名、集数和 seriesId；那个搜索不可用时改读红果官网的公开关键词搜索（首屏最多10条，可能含语义推荐），结果里的 appSearch 写明为什么。拿到seriesId后可调用hongguo_detail查更多数据。不下载视频；要下载某部剧时不必先用本工具，hongguo_download 直接收剧名。',
      properties: { query: { type: 'string', description: '关键词，1–100字符' }, ...paging, ...common }, required: ['query'], search: true },
    { name: 'hongguo_rankings', title: '读取红果热播榜', method: 'rankings',
      description: '遍历所选红果官方热播榜公开分页（默认四榜各最多5页），按seriesId去重。收藏/点赞/热度分开；保留每页来源、采集时间、各项指标、缺失原因和冲突。coverage.complete只代表榜单分页；coverage.metrics分别统计已抓取观察值的指标完整性，不代表全片库。',
      properties: { boards, ...common } },
    { name: 'hongguo_detail', title: '读取红果剧集详情', method: 'detail',
      description: '当用户想查某部红果剧的数据时，按搜索或榜单给出的seriesId读取官方公开详情：简介、演员、集数、收藏与点赞源字段。仅返回请求的ID；url是官网详情页；watchPageUrl如有则为网页实际链接的官方播放页，并非视频文件或保证可播放的直链。accessibleEpisodeCount是红果网页公开能看的集数（页面给出时，否则为null），accessNote在它少于总集数时用一句话说明；不提供逐集时长。不返回用户评论或下载视频。source整数可能经过平台处理，不承诺后台精度。',
      properties: { seriesId: { type: 'string', description: '搜索或榜单返回的十进制字符串ID，不能转成JS数字' }, ...common }, required: ['seriesId'], detail: true },
    { name: 'hongguo_collections', title: '筛选百万收藏短剧', method: 'collections',
      description: '在官方公开热播榜覆盖范围内筛选收藏数，默认阈值1000000。遍历分页后去重，按最小观察收藏值降序。万/亿展示值是近似数，阈值附近和冲突跨阈值列为uncertain；默认不混入结果。不是全红果片库筛选。',
      properties: { minCollections: { type: 'integer', description: '收藏阈值，默认1000000，非负安全整数' }, includeUncertain: { type: 'boolean', description: '默认false；true把待核实条目包含在items，同时保留thresholdStatus' }, boards, ...paging, ...common } },
  ];
  for (const definition of definitions) {
    ctx.tools.register({
      name: definition.name, description: definition.description,
      parameters: { type: 'object', additionalProperties: false, properties: definition.properties, required: definition.required ?? [] },
      output: { schema: definition.detail ? itemSchema : outputSchema,
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }] },
      timeoutMs: definition.search ? client.config.searchTimeoutMs
        : (client.config.requestTimeoutMs + client.config.requestIntervalMs) * client.config.maxPages * BOARDS.length * (client.config.incompletePageRetries + 1) + 10000,
      ...(definition.search ? { isConcurrencySafe: () => true } : {}),
      async execute(args, exec) {
        const valid = validateArgs(args, definition.properties, definition.required);
        if (definition.search) return search(ctx.get?.('hongguoAppSearch'), valid, exec.signal, () => client.search(valid, exec.signal));
        return client[definition.method](valid, exec.signal);
      },
      presentCall() { return { card: 'generic', title: definition.title, kind: definition.detail ? 'read' : 'search' }; },
      presentResult(_args, result) { return { card: 'generic', title: definition.title, content: result.content }; },
    });
  }
}
