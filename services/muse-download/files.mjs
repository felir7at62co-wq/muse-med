/**
 * The file listener of the local storage: `GET` and `HEAD /f/<token>` on a loopback port.
 *
 * It serves a stored episode only for a link the storage signed and whose time has not passed. A reverse proxy in front
 * of it makes the links reachable from outside; programs on this machine read the loopback address directly. Byte
 * ranges are served, so a player can seek and an interrupted download can continue.
 */
import {createReadStream} from 'node:fs';
import {stat} from 'node:fs/promises';
import {createServer} from 'node:http';
import {pipeline} from 'node:stream/promises';

/** One `bytes=from-to` range of a file of `size` bytes, or null when the header asks for anything else. */
function rangeOf(header, size) {
  const match = /^bytes=(\d{0,15})-(\d{0,15})$/u.exec(header ?? '');
  if (!match || (!match[1] && !match[2])) return null;
  const from = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const to = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  return from <= to && from < size ? {from, to} : 'unsatisfiable';
}

/**
 * Build the listener.
 * @param {object} options
 * @param {Function} [options.allow] Recheck access to a signed object before serving it.
 * @param {{open: (token: string) => {key: string, path: string} | null}} options.storage The local storage.
 * @param {(event: string, fields?: object) => void} [options.log] Operator log; it never receives a link.
 * @returns {{handle: Function, listen: (port: number, host?: string) => Promise<number>, close: () => Promise<void>}}
 */
export function createFiles({storage, allow = () => true, log = () => {}}) {
  async function handle(request, response) {
    const plain = (status, text, headers = {}) => { response.writeHead(status, {'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...headers}); response.end(text); };
    const path = new URL(request.url, 'http://files').pathname;
    if (!['GET', 'HEAD'].includes(request.method)) return plain(405, 'method not allowed\n', {allow: 'GET, HEAD'});
    if (!path.startsWith('/f/')) return plain(404, 'not found\n');
    const opened = storage.open(path.slice(3));
    // One answer for a wrong signature, a passed time and a deleted file: a link says nothing about what is stored.
    const info = opened ? await stat(opened.path).catch(error => { if (error.code === 'ENOENT') return null; throw error; }) : null;
    if (!info?.isFile() || !allow(opened.key)) return plain(403, '链接无效或已过期。\n');
    const range = rangeOf(request.headers.range, info.size);
    if (range === 'unsatisfiable') return plain(416, 'range not satisfiable\n', {'content-range': `bytes */${info.size}`});
    const {from, to} = range ?? {from: 0, to: info.size - 1};
    const novel = opened.key.startsWith('novels/') && opened.key.endsWith('.txt');
    response.writeHead(range ? 206 : 200, {'content-type': novel ? 'text/plain; charset=utf-8' : 'video/mp4', 'content-length': info.size ? to - from + 1 : 0, 'accept-ranges': 'bytes',
      ...(novel ? {'x-content-type-options': 'nosniff'} : {}),
      'cache-control': 'private, no-store', 'content-disposition': `attachment; filename="${novel ? opened.key.split('/').at(-1) : opened.key.split('/').slice(-3).join('-')}"`,
      ...(range ? {'content-range': `bytes ${from}-${to}/${info.size}`} : {})});
    if (request.method === 'HEAD' || !info.size) return response.end();
    try { await pipeline(createReadStream(opened.path, {start: from, end: to}), response); } catch (error) {
      // The reader went away or the file was removed mid-read; the response is already cut.
      log('file_read_cut', {code: error?.code ?? null});
    }
    return undefined;
  }

  const server = createServer((request, response) => {
    handle(request, response).catch(error => {
      log('file_error', {name: error?.name ?? 'Error', code: error?.code ?? null});
      if (!response.headersSent) response.writeHead(500, {'content-type': 'text/plain; charset=utf-8'});
      response.end();
    });
  });
  return {
    handle,
    /** Listen on a loopback port; port 0 picks a free one. Returns the port. */
    async listen(port, host = '127.0.0.1') {
      await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, () => { server.off('error', reject); resolve(); }); });
      return server.address().port;
    },
    async close() {
      if (!server.listening) return;
      server.closeAllConnections();
      await new Promise(resolve => { server.close(() => resolve()); });
    },
  };
}
