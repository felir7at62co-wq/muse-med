/**
 * Episode storage in the TOS bucket, under one prefix of its own.
 *
 * The prefix has no anonymous-read rule in the bucket policy, so an episode is readable only through a link signed
 * here, for a limited time. Nothing about the bucket is set from this module: no policy, no lifecycle, no CORS. The
 * service deletes expired episodes itself, and `selfCheck` reports when an episode has become readable without a link,
 * which happens only if somebody changes the bucket policy.
 *
 * Signing is the gateway's TOS client. An episode is uploaded as a stream through a signed upload link, so its size is
 * not bound by memory, and the local file is removed once TOS has it.
 */
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {rm, stat} from 'node:fs/promises';
import {request as httpsRequest} from 'node:https';
import {pipeline} from 'node:stream/promises';
import {createTosClient, tosV4Signature} from '../muse-accounts/tos-client.mjs';

const KEY = /^[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)*$/u;
const EMPTY_SHA256 = createHash('sha256').update('').digest('hex');
const tosDate = at => new Date(at).toISOString().replace(/\.\d{3}Z$/u, 'Z').replace(/[-:]/gu, '');

/** A failed storage request. The message carries the operation and the HTTP status, never a link or a key. */
export class StorageError extends Error {
  /**
   * @param {string} op `put`, `remove` or `selfCheck`.
   * @param {number} status HTTP status TOS answered.
   */
  constructor(op, status) {
    super(`TOS ${op} failed (HTTP ${status})`);
    this.name = 'StorageError';
    this.code = `HTTP_${status}`;
    this.status = status;
  }
}

/**
 * Send one HTTPS request and read its status; `bodyPath` streams a file as the body.
 * @param {string} url Address, signed or anonymous.
 * @param {{method: string, headers: object, bodyPath?: string, idleMs?: number}} options `idleMs` ends a request whose
 *   connection stays silent that long.
 * @returns {Promise<{status: number}>}
 */
export function httpsSend(url, {method, headers, bodyPath, idleMs = 60000}) {
  return new Promise((resolve, reject) => {
    const request = httpsRequest(url, {method, headers, timeout: idleMs}, response => {
      response.resume();
      response.once('end', () => resolve({status: response.statusCode}));
      response.once('error', reject);
    });
    request.once('timeout', () => request.destroy(Object.assign(new Error('TOS request timed out'), {code: 'ETIMEDOUT'})));
    request.once('error', reject);
    if (bodyPath) pipeline(createReadStream(bodyPath), request).catch(reject);
    else request.end();
  });
}

/**
 * Open the bucket prefix.
 * @param {object} options
 * @param {object} options.config Options for the gateway's `createTosClient`, as its `loadTosConfig` returns them.
 * @param {string} options.prefix The prefix every episode key is stored under, without slashes at either end.
 * @param {typeof httpsSend} [options.send] Sends uploads, deletions and the anonymous check.
 * @param {() => number} [options.now] Clock in milliseconds.
 * @returns The storage: `put`, `has`, `remove`, `link`, `selfCheck`.
 */
export function openTosStorage({config, prefix, send = httpsSend, now = Date.now}) {
  const client = createTosClient({...config, now});
  const full = key => {
    if (!KEY.test(key) || key.includes('..')) throw new TypeError('invalid storage key');
    return `${prefix}/${key}`;
  };

  return {
    kind: 'tos',

    /** Upload a verified file and remove the local copy. The object replaces an earlier one with the same key. */
    async put(key, sourcePath) {
      const target = full(key);
      const {size} = await stat(sourcePath);
      const upload = client.presignPut(target, {expiresSec: 3600, contentType: 'video/mp4', contentLength: size});
      const {status} = await send(upload.url, {method: 'PUT', headers: {...upload.headers, 'content-length': String(size)}, bodyPath: sourcePath});
      if (status < 200 || status > 299) throw new StorageError('put', status);
      await rm(sourcePath, {force: true});
    },
    async has(key) { return await client.headObject(full(key)) !== null; },

    /** Delete an object; one that is already gone counts as deleted. */
    async remove(key) {
      const datetime = tosDate(now()), path = `/${full(key)}`;
      const signed = {host: client.serverHost, 'x-tos-date': datetime, 'x-tos-content-sha256': EMPTY_SHA256,
        ...(config.sessionToken ? {'x-tos-security-token': config.sessionToken} : {})};
      const {signature, signedHeaders, scope} = tosV4Signature({method: 'DELETE', path, headers: signed, payloadHash: EMPTY_SHA256,
        accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey, region: config.region, datetime});
      const {host: _host, ...sent} = signed;
      const {status} = await send(`https://${client.serverHost}${path}`, {method: 'DELETE',
        headers: {...sent, authorization: `TOS4-HMAC-SHA256 Credential=${config.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`}});
      if (status !== 404 && (status < 200 || status > 299)) throw new StorageError('remove', status);
    },

    /**
     * A link that reads one object until `expiresAt`. A program on this machine gets the same link: nothing is kept on
     * the local disk for it.
     * @param {string} key Object key.
     * @param {{expiresAt: number}} options Expiry in milliseconds since the epoch.
     * @returns {Promise<{url: string, expiresAt: number}>}
     */
    async link(key, {expiresAt}) {
      const expiresSec = Math.max(1, Math.floor((expiresAt - now()) / 1000));
      return {url: client.presignGet(full(key), {expiresSec}), expiresAt: now() + expiresSec * 1000};
    },

    /**
     * Ask for a stored object without a signature; TOS must refuse.
     * @param {string} key A stored object's key.
     * @returns {Promise<{ok: boolean, status: number, message?: string}>} `ok: false` when the object is readable by anyone.
     */
    async selfCheck(key) {
      const {status} = await send(`https://${client.host}/${full(key)}`, {method: 'HEAD', headers: {}});
      return status >= 200 && status < 300 ? {ok: false, status, message: '存的片子不带链接也能读到：存储桶的公开读规则被改过，要马上处理。'} : {ok: true, status};
    },
  };
}
