/** Reads a bounded JSON response from the configured Muse site's authenticated services. */
import {cookieValue} from './gateway.mjs';

const READ_TIMEOUT_MS = 15_000;

function fail(status, message) {
  return Object.assign(new Error(message), {status});
}

async function readJson(response, limit) {
  if (!response.body) throw new Error('Missing JSON response body');
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  let complete = false;
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) { complete = true; break; }
      size += value.byteLength;
      if (size > limit) throw new Error('JSON response exceeds its size limit');
      chunks.push(value);
    }
    return JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(Buffer.concat(chunks, size)));
  } finally {
    if (!complete) await reader.cancel().catch(error => {
      // The request may already have closed the stream.
      void error;
    });
    reader.releaseLock();
  }
}

/**
 * Read a fixed service path using only the current viewer's Muse session cookie.
 * @param {{origin:string,cookieName:string,fetch?:typeof fetch,limit?:number}} options Configured public Muse origin, cookie name, transport and byte limit.
 * @returns {(cookieHeader:string|undefined,request:{path:string,signal?:AbortSignal})=>Promise<object>} JSON reader. Authentication failures, missing data and upstream failures carry HTTP statuses.
 */
export function createConsoleSourceReader({origin, cookieName, fetch: request = globalThis.fetch, limit = 64 * 1024}) {
  const base = new URL(origin);
  const loopback = base.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(base.hostname);
  if ((base.protocol !== 'https:' && !loopback) || base.username || base.password ||
      base.pathname !== '/' || base.search || base.hash) throw new Error('Expected a configured Muse origin');
  return async (cookieHeader, {path, signal}) => {
    signal?.throwIfAborted();
    const value = cookieValue(cookieHeader, cookieName);
    if (!value) throw fail(403, '请登录 Muse 后重试。');
    const endpoint = new URL(path, base);
    if (endpoint.origin !== base.origin || endpoint.username || endpoint.password) throw new Error('Console service path left the configured origin');
    const timeout = AbortSignal.timeout(READ_TIMEOUT_MS);
    const bounded = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let response;
    try {
      response = await request(endpoint.href, {
        method: 'GET', redirect: 'error', cache: 'no-store', signal: bounded,
        headers: {cookie: cookieName + '=' + value, accept: 'application/json'},
      });
      bounded.throwIfAborted();
      const mediaType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
      if (response.status === 200 && !response.redirected && mediaType === 'application/json' &&
          !(Number(response.headers.get('content-length')) > limit)) {
        const result = await readJson(response, limit);
        bounded.throwIfAborted();
        return result;
      }
      if (response.body) await response.body.cancel();
    } catch (error) {
      signal?.throwIfAborted();
      throw Object.assign(new Error('暂时无法读取制作资料，请稍后重试。', {cause: error}), {status: 502});
    }
    if (response.status === 401 || response.status === 403) throw fail(403, '当前账号没有读取此项制作资料的权限。');
    if (response.status === 404) throw fail(404, '制作资料不存在或当前账号无法读取。');
    throw fail(502, '暂时无法读取制作资料，请稍后重试。');
  };
}
