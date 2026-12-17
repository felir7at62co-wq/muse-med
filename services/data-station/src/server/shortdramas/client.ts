/** The station's only reads of 短剧创作者中心: fixed GETs, one request at a time, at a measured pace, within a daily allowance. */
import { SHORTDRAMAS_ORIGIN, type ShortdramasBoard, type ShortdramasIpProbeRequest, type ShortdramasItem, type ShortdramasReason } from '../../shared/shortdramas.ts';
import { ShortdramasReadError, parseRanking, reasonForCode } from './parse.ts';

/** The source's ranking endpoint; the path is fixed and no caller can name another. */
const RANK_PATH = '/api/origin/cp/playlet/rank/list/v:version/';
/** The source's 版权 IP list and detail endpoints, with the parameters the plugin reads them with. */
const IP_LIST_PATH = '/api/origin/cp/playlet/ip/list/v:version/';
const IP_DETAIL_PATH = '/api/origin/cp/playlet/ip/detail/v:version/';
const CHOICES: Record<ShortdramasBoard, readonly [string, string]> = {
  hongguo_hot: ['1', '1'], hongguo_rating: ['1', '2'], hongguo_upcoming: ['1', '3'], douyin_hot: ['2', '1'],
};
const TIMEOUT_MS = 15_000;
const MAX_BYTES = 4_000_000;

/** What `fetch` provides; the tests supply their own. */
export type Fetcher = (url: URL, init: RequestInit) => Promise<Response>;

/**
 * Runs tasks one at a time and leaves `gapMs` between the end of one request and the start of the next, so the company account is never hurried.
 */
export class RequestGate {
  private tail: Promise<unknown> = Promise.resolve();
  private lastEnd = Number.NEGATIVE_INFINITY;
  constructor(private readonly gapMs: number, private readonly now: () => number = Date.now,
    private readonly sleep: (ms: number) => Promise<void> = ms => new Promise(resolve => setTimeout(resolve, ms))) {}

  /** Queues a task behind the ones already waiting. */
  run<T>(task: () => Promise<T>): Promise<T> {
    const result = this.tail.then(async () => {
      const wait = this.lastEnd + this.gapMs - this.now();
      if (wait > 0) await this.sleep(wait);
      try { return await task(); } finally { this.lastEnd = this.now(); }
    });
    this.tail = result.catch(() => undefined);
    return result;
  }
}

/** Reads a response body up to the size limit. */
async function readBody(response: Response): Promise<string> {
  if (!response.body) throw new ShortdramasReadError('site-changed');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.length;
    if (bytes > MAX_BYTES) { await reader.cancel().catch(() => undefined); throw new ShortdramasReadError('site-changed'); }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

const reasonForStatus = (status: number): ShortdramasReason => status === 401 ? 'login-expired' : status === 403 ? 'access-denied'
  : status === 429 ? 'rate-limited' : status >= 500 ? 'network' : 'site-changed';

/** Performs the station's single outbound read of the ranking behind a board name. */
export class ShortdramasClient {
  constructor(private readonly fetcher: Fetcher = fetch) {}

  /**
   * Reads one ranking with the given Cookie header text. This is the only function of the station that contacts the source:
   * the method is GET, the host and path are fixed, a redirect is an error, and the caller can pass nothing into the URL, the method or the headers.
   * @throws ShortdramasReadError With one fixed reason; nothing of the request or the response is attached.
   */
  async rank(board: ShortdramasBoard, cookie: string): Promise<ShortdramasItem[]> {
    const [rankChannel, rankType] = CHOICES[board];
    return parseRanking(await this.get(RANK_PATH, { rank_channel: rankChannel, rank_type: rankType, genre_type: '0', count: '100' }, cookie));
  }

  /**
   * Reads one page of the 版权 IP list or one IP's detail for a field check, with the same rules as {@link rank}.
   * The parameters come only from the validated request: digits for the type, sort, page and ids.
   * @returns The decoded response, whose `code` the source set to 0.
   * @throws ShortdramasReadError With one fixed reason; a failure code is classified by the source's message, which is not passed on.
   */
  async ipProbe(request: ShortdramasIpProbeRequest, cookie: string): Promise<Record<string, unknown>> {
    const value = request.kind === 'list'
      ? await this.get(IP_LIST_PATH, { page_no: String(request.page), page_count: '12', image_fmt: '180x240', op_channel: '2', ip_adaptation_type: request.adaptation, sort_type: request.sortType }, cookie)
      : await this.get(IP_DETAIL_PATH, { ip_id: request.ipId, book_id: request.bookId, image_fmt: '380x510', op_channel: '2', ip_adaptation_type: request.adaptation }, cookie);
    const top = typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
    if (!top || !('code' in top)) throw new ShortdramasReadError('site-changed');
    if (top.code !== 0) throw new ShortdramasReadError(reasonForCode(top.code, top.msg ?? top.message));
    return top;
  }

  /** One GET of a fixed path with the account's Cookie; 64-bit ids are kept as text. */
  private async get(path: string, params: Record<string, string>, cookie: string): Promise<unknown> {
    const url = new URL(path, SHORTDRAMAS_ORIGIN);
    url.search = new URLSearchParams({ ...params, aid: '791322' }).toString();
    let response: Response;
    try {
      response = await this.fetcher(url, { method: 'GET', headers: { cookie, accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (error) {
      // A redirect to a login page is the source's way of saying the login ended.
      const cause = error instanceof Error && error.cause instanceof Error ? error.cause.message : '';
      throw new ShortdramasReadError(/redirect/i.test(cause) ? 'login-expired' : 'network');
    }
    if (!response.ok) { await response.body?.cancel().catch(() => undefined); throw new ShortdramasReadError(reasonForStatus(response.status)); }
    const text = await readBody(response);
    // The source's 64-bit ids are numbers; keep them as text before they pass through a double.
    try { return JSON.parse(text.replace(/("(?:[a-z_]*_)?id"\s*:\s*)(\d{16,})/g, '$1"$2"')); } catch { throw new ShortdramasReadError('site-changed'); }
  }
}
