/** Feishu Bitable access for a single schedule table and view. */
const OPEN_API = 'https://open.feishu.cn/open-apis';
const URL_ID = /^[A-Za-z0-9_-]{1,128}$/u;
const TABLE_ID = /^tbl[A-Za-z0-9_-]{1,128}$/u;
const VIEW_ID = /^vew[A-Za-z0-9_-]{1,128}$/u;
const FIELD_ID = /^fld[A-Za-z0-9_-]{1,128}$/u;
const RECORD_ID = /^rec[A-Za-z0-9_-]{1,128}$/u;
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const TOKEN_REFRESH_SECONDS = 120;
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
const MAX_PAGES = 100;
const USER_ID_TYPE = 'open_id';
const STATUS_MESSAGES = {
  400: '飞书排期请求参数无效。',
  403: '飞书应用无权读取排期记录。',
  404: '飞书排期记录或视图不存在。',
  502: '暂时无法访问飞书排期表，请稍后重试。',
  504: '连接飞书排期表超时，请稍后重试。',
};

function matches(pattern, value) {
  return typeof value === 'string' && pattern.test(value);
}

function dictionary(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function failure(status, details = {}) {
  return Object.assign(new Error(STATUS_MESSAGES[status]), {status, ...details});
}

async function readJson(response, signal) {
  const mediaType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (!response.body || mediaType !== 'application/json' || Number(response.headers.get('content-length')) > MAX_RESPONSE_BYTES) {
    await response.body?.cancel();
    throw failure(502);
  }
  const reader = response.body.getReader();
  const parts = [];
  let bytes = 0;
  let complete = false;
  try {
    for (;;) {
      signal.throwIfAborted();
      const {done, value} = await reader.read();
      if (done) {
        complete = true;
        break;
      }
      bytes += value.byteLength;
      if (bytes > MAX_RESPONSE_BYTES) throw failure(502);
      parts.push(value);
    }
    return JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(Buffer.concat(parts, bytes)));
  } finally {
    if (!complete) await reader.cancel().catch(error => {
      // An aborted transport may already have closed the stream.
      void error;
    });
    reader.releaseLock();
  }
}

function exactRecord(record, id) {
  if (!matches(RECORD_ID, record?.record_id) || (id !== undefined && record.record_id !== id) || !dictionary(record.fields)) {
    throw failure(502);
  }
  return record;
}

/**
 * Open a schedule reader and writer whose credentialed requests stay within the official Feishu API.
 * @param {{appId:string,appSecret:string,appToken:string,tableId:string,viewId:string,fetch?:typeof fetch,now?:()=>number,timeoutMs?:number,maxRows?:number}} options App credentials, exact table and view IDs, and optional limits or test seams.
 * @returns {object} View metadata, ordered field lists, complete view records and exact record read, create and update methods. Exact reads distinguish absent and forbidden records. Create accepts an operation's stable UUIDv4. Errors expose HTTP status and any numeric Feishu error code.
 */
export function createFeishuScheduleApi({
  appId, appSecret, appToken, tableId, viewId,
  fetch: transport = globalThis.fetch, now = Date.now, timeoutMs = 20_000, maxRows = 10_000,
}) {
  if (!matches(URL_ID, appId) || typeof appSecret !== 'string' || !appSecret.trim() ||
      !matches(URL_ID, appToken) || !matches(TABLE_ID, tableId) || !matches(VIEW_ID, viewId) ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60_000 ||
      !Number.isSafeInteger(maxRows) || maxRows < 1 || maxRows > 50_000) {
    throw new Error('Invalid Feishu schedule configuration');
  }
  const table = '/bitable/v1/apps/' + appToken + '/tables/' + tableId;
  const records = table + '/records';
  let cachedToken;
  let pendingToken;

  async function request(path, {method = 'GET', body, token, query, missingCode, signal}) {
    const url = new URL(OPEN_API + path);
    if (query) url.search = new URLSearchParams(query).toString();
    const headers = {accept: 'application/json'};
    if (token) headers.authorization = 'Bearer ' + token;
    if (body !== undefined) headers['content-type'] = 'application/json';
    let response;
    let parsed;
    try {
      signal.throwIfAborted();
      response = await transport(url.href, {
        method, headers, body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'error', cache: 'no-store', signal,
      });
      if (response.redirected || (response.url && response.url !== url.href)) {
        await response.body?.cancel();
        throw failure(502);
      }
      parsed = await readJson(response, signal);
      signal.throwIfAborted();
    } catch (error) {
      if (signal.aborted || error?.name === 'TimeoutError') throw failure(504, {transportCode: 'timeout'});
      if (response?.status === 404 && missingCode !== undefined) throw failure(404);
      throw failure(502);
    }
    const sourceCode = Number.isSafeInteger(parsed?.code) ? parsed.code : undefined;
    if (!response.ok || sourceCode !== 0) {
      if ((response.status === 401 || sourceCode === 99991663 || sourceCode === 99991665) && cachedToken?.value === token) {
        cachedToken = undefined;
      }
      const missing = missingCode !== undefined && (sourceCode === missingCode || (response.status === 404 && sourceCode === undefined));
      throw failure(missing ? 404 : 502, sourceCode === undefined ? {} : {sourceCode});
    }
    return parsed;
  }

  async function authenticate() {
    const result = await request('/auth/v3/tenant_access_token/internal', {
      method: 'POST', body: {app_id: appId, app_secret: appSecret}, signal: AbortSignal.timeout(timeoutMs),
    });
    const {tenant_access_token: value, expire} = result;
    if (!matches(/^[A-Za-z0-9._~+/-]{1,4096}=*$/u, value) || value.length > 4096) throw failure(502);
    if (!Number.isSafeInteger(expire) || expire < 1) throw failure(502);
    cachedToken = {value, until: now() + Math.max(0, expire - TOKEN_REFRESH_SECONDS) * 1000};
    return value;
  }

  function tenantToken() {
    if (cachedToken && cachedToken.until > now()) return cachedToken.value;
    pendingToken ??= authenticate().finally(() => { pendingToken = undefined; });
    return pendingToken;
  }

  async function bitable(path, options, signal = AbortSignal.timeout(timeoutMs)) {
    const result = await request(path, {...options, token: await tenantToken(), signal});
    if (!dictionary(result.data)) throw failure(502);
    return result.data;
  }

  async function pages(path, options, {limit, pageSize, identity}) {
    const signal = AbortSignal.timeout(timeoutMs);
    const items = [];
    const keys = new Set();
    const pageTokens = new Set();
    let pageToken;
    let expectedTotal;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const query = {...options.query, page_size: String(pageSize)};
      if (pageToken) query.page_token = pageToken;
      const data = await bitable(path, {...options, query}, signal);
      const entries = data.items ?? (data.total === 0 && data.has_more === false ? [] : undefined);
      if (!Array.isArray(entries) || entries.length > pageSize || typeof data.has_more !== 'boolean') throw failure(502);
      if (data.total !== undefined) {
        if (!Number.isSafeInteger(data.total) || data.total < 0 || data.total > limit ||
            (expectedTotal !== undefined && data.total !== expectedTotal)) throw failure(502);
        expectedTotal = data.total;
      }
      for (const item of entries) {
        const key = identity(item);
        if (keys.has(key)) throw failure(502);
        keys.add(key);
        items.push(item);
      }
      if (items.length > limit) throw failure(502);
      if (!data.has_more) {
        if (expectedTotal !== undefined && items.length !== expectedTotal) throw failure(502);
        return items;
      }
      if (typeof data.page_token !== 'string' || !data.page_token || data.page_token.length > 4096 ||
          pageTokens.has(data.page_token) || !entries.length) throw failure(502);
      pageToken = data.page_token;
      pageTokens.add(pageToken);
    }
    throw failure(502);
  }

  return {
    async view() {
      const data = await bitable(table + '/views/' + viewId, {missingCode: 1254042});
      if (data.view?.view_id !== viewId || typeof data.view.view_name !== 'string') throw failure(502);
      return data.view;
    },
    fields({viewOnly = false} = {}) {
      return pages(table + '/fields', viewOnly ? {query: {view_id: viewId}} : {}, {
        limit: 1000, pageSize: 100,
        identity(field) {
          if (!matches(FIELD_ID, field?.field_id) || typeof field.field_name !== 'string' || !Number.isSafeInteger(field.type)) {
            throw failure(502);
          }
          return field.field_id;
        },
      });
    },
    list() {
      return pages(records + '/search', {
        method: 'POST', body: {view_id: viewId}, query: {user_id_type: USER_ID_TYPE},
      }, {limit: maxRows, pageSize: 500, identity: record => exactRecord(record).record_id});
    },
    async get(id) {
      if (!matches(RECORD_ID, id)) throw failure(400);
      const data = await bitable(records + '/batch_get', {
        method: 'POST', body: {record_ids: [id], user_id_type: USER_ID_TYPE}, missingCode: 1254043,
      });
      const found = data.records ?? [];
      const absent = data.absent_record_ids ?? [];
      const forbidden = data.forbidden_record_ids ?? [];
      if (![found, absent, forbidden].every(Array.isArray) || found.length + absent.length + forbidden.length !== 1) {
        throw failure(502);
      }
      if (found.length) return exactRecord(found[0], id);
      if (absent[0] === id) throw failure(404);
      if (forbidden[0] === id) throw failure(403);
      throw failure(502);
    },
    async create(fields, clientToken) {
      if (!dictionary(fields) || !matches(UUID_V4, clientToken)) throw failure(400);
      const data = await bitable(records, {
        method: 'POST', body: {fields}, query: {user_id_type: USER_ID_TYPE, client_token: clientToken},
      });
      return exactRecord(data.record);
    },
    async update(id, fields) {
      if (!matches(RECORD_ID, id) || !dictionary(fields)) throw failure(400);
      const data = await bitable(records + '/' + id, {
        method: 'PUT', body: {fields}, query: {user_id_type: USER_ID_TYPE}, missingCode: 1254043,
      });
      return exactRecord(data.record, id);
    },
  };
}
