/**
 * The internal interface, served on a Unix socket for the gateway's MCP door and the console.
 *
 * The service does not sign anyone in. Whoever can open the socket file is trusted to say which account a request is
 * for, so the socket's owner and mode decide who that is; the service never sees a token or a cookie.
 *
 * Requests are `POST` with a JSON object as the body, so an account never appears in an address.
 *
 * | Request | Body | Answer |
 * |---|---|---|
 * | `POST /v1/start` | `account`, one of `title`, `series_id`, `url`; `episodes`, `quality`, `pages`, `client`, `agent` | the new job |
 * | `POST /v1/job` | `account`, `job_id` | one job |
 * | `POST /v1/jobs` | `account`; `state`, `limit`, `cursor` | the account's jobs |
 * | `POST /v1/links` | `account`, `job_id`; `episodes`, `ttl_sec`, `loopback` | time-limited links |
 * | `POST /v1/stop` | `account`, `job_id` | the stopped job |
 * | `POST /v1/usage` | `from`, `to` (milliseconds), `account_id` | usage per person |
 * | `GET /v1/status` | | what the service is doing now |
 * | `GET /healthz` | | liveness |
 *
 * HTTP 200 carries the JSON object asked for. HTTP 4xx is a refusal the caller can act on, as `{ok: false, code, reason}`
 * with `reason` a Chinese sentence for a person and, for a name that matched no single drama, `candidates`. HTTP 500 is
 * a fault of the service and says nothing about its cause.
 */
import {chmod, rm} from 'node:fs/promises';
import {createServer} from 'node:http';

const MAX_BODY = 64 * 1024;
/** HTTP status of each refusal code; a refusal without an entry is 422. */
const STATUS = {
  invalid_request: 400, not_found: 404, title_not_found: 404, episode_not_found: 404, title_ambiguous: 409, title_not_exact: 409,
  search_failed: 424, search_unavailable: 424, search_refused: 429, search_paused: 429, search_pending: 429,
  novels_disabled: 503, busy: 429, idempotency_conflict: 409, not_ready: 409, expired: 409, source_refused: 429,
  source_limited: 429, daily_limit: 429, network_disabled: 503, source_missing: 404, novel_denied: 403,
  authorization_required: 403, source_failed: 424, internal_error: 500,
};

const refuse = (code, reason) => ({ok: false, code, reason});

async function body(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY) throw Object.assign(new Error('请求正文太大。'), {status: 413});
    chunks.push(chunk);
  }
  if (!size) return {};
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch (error) { void error; /* answered as a malformed body below */ }
  throw Object.assign(new Error('请求正文要是一个 JSON 对象。'), {status: 400});
}

/**
 * Build the interface.
 * @param {object} options
 * @param {object} options.jobs The job manager.
 * @param {object} options.store The service database, for usage.
 * @param {() => object} [options.status] More fields for `GET /v1/status`, such as the latest housekeeping run.
 * @param {(event: string, fields?: object) => void} [options.log] Operator log.
 * @returns {{handle: Function, listen: (path: string, mode?: number) => Promise<void>, close: () => Promise<void>}}
 */
export function createApi({jobs, store, novels = null, status = () => ({}), log = () => {}}) {
  const moment = value => (Number.isSafeInteger(value) && value >= 0 ? value : undefined);
  const calls = {
    start: input => jobs.start(input),
    job: (input, accountId) => jobs.get(accountId, input.job_id),
    jobs: (input, accountId) => jobs.list(accountId, {state: typeof input.state === 'string' ? input.state : undefined, limit: input.limit, cursor: input.cursor}),
    links: (input, accountId) => jobs.links(accountId, input.job_id, {episodes: input.episodes, ...(input.ttl_sec === undefined ? {} : {ttl_sec: input.ttl_sec}), loopback: input.loopback === true}),
    stop: (input, accountId) => jobs.stop(accountId, input.job_id),
  };

  async function route(request, signal) {
    const path = new URL(request.url, 'http://service').pathname;
    if (request.method === 'GET' && path === '/healthz') return {ok: true};
    if (request.method === 'GET' && path === '/v1/status') return {ok: true, ...jobs?.status(), ...status(),
      capabilities: {novels: novels?.capabilities() ?? {version: 1, enabled: false, chapterPagination: false, sourceBlocked: false}}};
    const novel = /^\/v1\/novels\/(search|info|submit|job|links|stop|access)$/u.exec(path)?.[1];
    if (request.method === 'POST' && novel) {
      if (!novels) return refuse('novels_disabled', '小说下载未启用，请联系服务维护者。');
      const input = await body(request);
      const operation = novel === 'job' ? 'get' : novel;
      if (operation === 'access' && !novels.access) return refuse('novels_disabled', '小说管理未开启。');
      return novels[operation](input, signal);
    }
    const name = /^\/v1\/([a-z]+)$/u.exec(path)?.[1];
    if (request.method !== 'POST' || !(name === 'usage' || Object.hasOwn(calls, name))) return refuse('not_found', '没有这个接口。');
    const input = await body(request);
    if (name === 'usage') {
      const range = {from: moment(input.from), to: moment(input.to), accountId: typeof input.account_id === 'string' && input.account_id ? input.account_id : undefined};
      return {ok: true, people: store ? store.usage(range) : [], jobs: store ? store.usageJobs(range) : [],
        ...(novels ? {novels: novels.usage(range)} : {})};
    }
    if (!jobs) return refuse('not_found', '没有这个接口。');
    const accountId = input.account?.id;
    if (typeof accountId !== 'string' || !accountId) return refuse('invalid_request', '缺少 account.id（这次请求是哪个账号的）。');
    return calls[name](input, accountId);
  }

  async function handle(request, response) {
    let code = 200, answer;
    const controller = new AbortController();
    const abort = () => { if (!response.writableEnded) controller.abort(); };
    response.once('close', abort);
    try {
      answer = await route(request, controller.signal);
      if (answer?.ok === false) code = STATUS[answer.code] ?? 422;
    } catch (error) {
      code = error?.status ?? 500;
      answer = code === 500 ? refuse('internal_error', '下载服务内部出错。') : refuse('invalid_request', error.message);
      if (code === 500) log('api_error', {name: error?.name ?? 'Error'});
    }
    response.off('close', abort);
    const text = JSON.stringify(answer);
    response.writeHead(code, {'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(text), 'cache-control': 'no-store'});
    response.end(text);
  }

  const server = createServer(handle);
  return {
    handle,
    /** Serve on a Unix socket file; a stale file from an earlier run is replaced, and the file gets `mode`. */
    async listen(path, mode = 0o660) {
      await rm(path, {force: true});
      await new Promise((resolve, reject) => { server.once('error', reject); server.listen(path, () => { server.off('error', reject); resolve(); }); });
      await chmod(path, mode);
    },
    async close() {
      if (!server.listening) return;
      server.closeAllConnections();
      await new Promise(resolve => { server.close(() => resolve()); });
    },
  };
}
