/**
 * Account-checked front door for private Muse Web hosts. Central mode serves the owner's Central Muse host to an
 * allowlist; person mode serves each listed person their own host and nobody else's.
 */
import { createServer, request } from 'node:http'
import { readFile } from 'node:fs/promises'
import { isIPv4 } from 'node:net'
import { pathToFileURL } from 'node:url'

const cookieName = '__Host-muse'
const accountIdPattern = /^[a-f0-9]{16}$/
const mountPattern = /^\/[a-z][a-z0-9-]{0,30}$/
const titlePattern = /^[^<>&"'\r\n]{1,40}$/

function loginPage(title, mount) {
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>body{color-scheme:light dark;font:16px system-ui;max-width:26rem;margin:12vh auto;padding:0 1.25rem}form,label{display:grid;gap:.5rem}form{gap:1rem;margin-top:2rem}input,button{font:inherit;padding:.55rem}</style><h1>${title}</h1><p><a href="/login" target="_blank" rel="noopener">用飞书登录</a>，完成后<a href="${mount}/">返回${title}</a>。</p><form method="post" action="${mount}/login"><label>管理员账号<input name="username" required autocomplete="username"></label><label>密码<input name="password" type="password" required autocomplete="current-password"></label><button>登录${title}</button></form></html>`
}

function respond(res, status, text = '', headers = {}) {
  if (res.destroyed) return
  res.writeHead(status, {
    'content-type': 'text/plain; charset=utf-8',
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    ...headers,
  })
  res.end(text)
}

function accountCookie(req) {
  const tokens = (req.headers.cookie ?? '').split(';').map(value => value.trim())
    .filter(value => value.startsWith(cookieName + '='))
  return tokens.length === 1 && /^__Host-muse=[a-zA-Z0-9_-]+$/.test(tokens[0]) ? tokens[0] : ''
}

function forwardHeaders(req, target, cookie, origin, upgrade = false) {
  const headers = { ...req.headers }
  const connectionFields = (headers.connection ?? '').toLowerCase().split(',').map(value => value.trim())
  for (const key of Object.keys(headers)) {
    if (connectionFields.includes(key) || /^(?:authorization|connection|cookie|forwarded|host|keep-alive|origin|proxy-.*|referer|te|trailer|transfer-encoding|upgrade|x-forwarded-.*|x-real-ip|x-muse-.*|x-account-id)$/.test(key)) {
      delete headers[key]
    }
  }
  headers.host = target.host
  if (cookie) headers.cookie = cookie
  if (req.headers.origin || upgrade) headers.origin = origin
  if (upgrade) {
    headers.connection = 'Upgrade'
    headers.upgrade = 'websocket'
  }
  return headers
}

/**
 * Files whose URL names their content: Vite's hashed bundles and the Host's revision-stamped plugin code. The
 * Host already marks the plugin code immutable (mismatched revisions are refused, never served newer bytes);
 * the bundle hash is the other half. Everything else under the mount stays uncacheable.
 */
function versionedAsset(path, status, upstreamCacheControl) {
  if (status !== 200) return false
  const route = path.split('?', 1)[0]
  if (/^\/assets\/[^/]+-[\w-]{8}\.(?:js|css|woff2?|wasm)$/u.test(route)) return true
  return route.startsWith('/plugins/') && /[?&]rev=[\w-]{6,}/u.test(path) &&
    typeof upstreamCacheControl === 'string' && /\bimmutable\b/u.test(upstreamCacheControl)
}

function responseHeaders(headers, backend, path, status, mount) {
  const result = { ...headers }
  for (const key of Object.keys(result)) {
    if (/^(?:access-control-.*|clear-site-data|connection|keep-alive|proxy-.*|set-cookie|transfer-encoding|upgrade)$/.test(key)) {
      delete result[key]
    }
  }
  if (typeof result.location === 'string') {
    const location = URL.parse(result.location, new URL(path, backend))
    if (!location || !['http:', 'https:'].includes(location.protocol)) delete result.location
    else if (location.origin === backend.origin) result.location = mount + location.pathname + location.search + location.hash
  }
  if (result['service-worker-allowed']) result['service-worker-allowed'] = mount + '/'
  // Muse: this front door is the only thing between the person and the Host, so the browser's own copy of a
  // versioned file is safe (`private`: never a shared cache) and saves re-sending about 4.5 MB on every open.
  result['cache-control'] = versionedAsset(path, status, headers['cache-control'])
    ? 'private, max-age=31536000, immutable'
    : 'private, no-store'
  result['referrer-policy'] = 'no-referrer'
  return result
}

function privateOrigin(value, loopbackOnly = false) {
  const url = new URL(value)
  const parts = url.hostname.split('.').map(Number)
  const tailnet = isIPv4(url.hostname) && parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127
  if (url.href !== url.origin + '/' || url.protocol !== 'http:' ||
      (url.hostname !== '127.0.0.1' && (loopbackOnly || !tailnet))) {
    throw new Error('Central Web requires a private HTTP origin')
  }
  return url
}

function upstreamPath(req, mount) {
  const url = req.url ?? ''
  if (!url.startsWith(mount + '/') || url.startsWith(mount + '//') || url.includes('\\')) return null
  if (!new URL(url, 'http://localhost').pathname.startsWith(mount + '/')) return null
  return url.slice(mount.length)
}

function keepAuthorized(authorize, interval, shutdown, failureLimit = 1) {
  let stopped = false
  let timer
  let failures = 0
  const tick = async () => {
    const status = await authorize()
    if (stopped) return
    // 401 and 403 are the account gateway's own answer: the session ended or lost access, so end now.
    // Anything else (a timeout or 503 while the gateway is busy) says nothing about the person; a live
    // connection rides it out until `failureLimit` checks in a row have failed, because every dropped
    // socket costs the page a full reconnect and re-download.
    if (status === 401 || status === 403) { shutdown(); return }
    failures = status === 200 ? 0 : failures + 1
    if (failures >= failureLimit) shutdown()
    else schedule()
  }
  const schedule = () => {
    timer = setTimeout(tick, interval)
    timer.unref()
  }
  schedule()
  return () => {
    stopped = true
    clearTimeout(timer)
  }
}

function boundBackendResponse(proxy, timeoutMs, onTimeout) {
  const connecting = setTimeout(onTimeout, timeoutMs).unref()
  let responding
  proxy.once('socket', socket => {
    if (socket.connecting) socket.once('connect', () => clearTimeout(connecting))
    else clearTimeout(connecting)
  })
  const sent = () => {
    clearTimeout(connecting)
    responding = setTimeout(onTimeout, timeoutMs).unref()
  }
  const stop = () => {
    clearTimeout(connecting)
    clearTimeout(responding)
    proxy.removeListener('finish', sent)
  }
  proxy.once('finish', sent)
  proxy.once('response', stop)
  proxy.once('close', stop)
  proxy.once('error', stop)
}

/**
 * Serve private Muse Web hosts under `mount` using the current Muse account session and a private Host cookie.
 * Central mode (`backendOrigin` + `getBackendCookie`) sends every allowed account to one host. Person mode (`people`)
 * sends each listed account only to its own host and redirects the owner to `ownerPath`; any other account is refused.
 * @param {object} config Trusted deployment settings and native authentication readers.
 * @returns {import('node:http').Server} A server ready to listen on loopback.
 */
export function createCentralServer({
  publicOrigin, accountsOrigin, backendOrigin, ownerAccountId, allowedAccountIds, getBackendCookie, people,
  mount = '/central', title = '中央 Muse', ownerPath = '/central/', authorizationIntervalMs = 5000,
  backendResponseTimeoutMs = 15_000, authorizationFailureLimit = 6,
}) {
  const account = privateOrigin(accountsOrigin, true)
  const origin = new URL(publicOrigin)
  const personMode = people !== undefined
  const peopleRows = personMode && typeof people === 'object' && people !== null && !Array.isArray(people)
    ? Object.entries(people) : []
  if (personMode && (peopleRows.length === 0 || backendOrigin !== undefined || getBackendCookie !== undefined ||
      allowedAccountIds !== undefined || peopleRows.some(([id, route]) => !accountIdPattern.test(id) ||
        id === ownerAccountId || typeof route?.getBackendCookie !== 'function'))) {
    throw new Error('Invalid Central Web configuration')
  }
  /** Account id → the one host that account may reach. */
  const routes = new Map(personMode
    ? peopleRows.map(([id, route]) => [id, { backend: privateOrigin(route.backendOrigin), getBackendCookie: route.getBackendCookie }])
    : [])
  const shared = personMode ? undefined : { backend: privateOrigin(backendOrigin), getBackendCookie }
  if (origin.protocol !== 'https:' || origin.href !== origin.origin + '/' ||
      !accountIdPattern.test(ownerAccountId) || (!personMode && typeof getBackendCookie !== 'function') ||
      typeof mount !== 'string' || !mountPattern.test(mount) || typeof title !== 'string' || !titlePattern.test(title) ||
      typeof ownerPath !== 'string' || !ownerPath.endsWith('/') || !mountPattern.test(ownerPath.slice(0, -1)) ||
      (personMode && ownerPath === mount + '/') ||
      (allowedAccountIds !== undefined && (!Array.isArray(allowedAccountIds) || allowedAccountIds.length === 0 ||
        allowedAccountIds.some(id => typeof id !== 'string' || !accountIdPattern.test(id)) ||
        !allowedAccountIds.includes(ownerAccountId))) ||
      !Number.isSafeInteger(authorizationIntervalMs) || authorizationIntervalMs <= 0 ||
      !Number.isSafeInteger(authorizationFailureLimit) || authorizationFailureLimit < 1 ||
      !Number.isSafeInteger(backendResponseTimeoutMs) || backendResponseTimeoutMs <= 0 || backendResponseTimeoutMs > 2_147_483_647) {
    throw new Error('Invalid Central Web configuration')
  }

  /**
   * Ask the account gateway who holds `cookie`.
   * @returns {Promise<{status: number, accountId?: string, route?: {backend: URL, getBackendCookie: () => Promise<string>}, owner?: boolean}>}
   *   `status` 200 with the account's route, 401 or 403 from the gateway's answer, 503 when it did not answer; in
   *   person mode the owner gets 403 with `owner` set.
   */
  async function authorize(cookie) {
    if (!cookie) return { status: 401 }
    try {
      const reply = await fetch(new URL('/api/muse.account', account), {
        headers: { cookie, accept: 'application/json' },
        redirect: 'manual',
        signal: AbortSignal.timeout(2500),
      })
      if (reply.status === 303 || reply.status === 401 || reply.status === 403) {
        await reply.body?.cancel()
        return { status: reply.status === 403 ? 403 : 401 }
      }
      if (reply.status !== 200 || !reply.headers.get('content-type')?.startsWith('application/json')) {
        await reply.body?.cancel()
        return { status: 503 }
      }
      const profile = await reply.json()
      const accountId = profile?.accountId
      if (profile?.environment !== 'production') return { status: 403 }
      if (personMode) {
        const route = routes.get(accountId)
        return route === undefined ? { status: 403, owner: accountId === ownerAccountId } : { status: 200, accountId, route }
      }
      const allowed = allowedAccountIds === undefined
        ? accountId === ownerAccountId && profile.admin === true
        : allowedAccountIds.includes(accountId)
      return allowed ? { status: 200, accountId, route: shared } : { status: 403 }
    } catch {
      return { status: 503 }
    }
  }

  /** Re-check a live connection: the same account must still be allowed. */
  const recheck = (cookie, accountId) => async () => {
    const result = await authorize(cookie)
    return result.status === 200 && result.accountId !== accountId ? 403 : result.status
  }
  const refusal = personMode ? '你的云上 Muse 还没开通，请联系管理员。' : `此账号没有${title}的访问权限。`

  function passwordLogin(req, res) {
    const headers = forwardHeaders(req, account, '', origin.origin)
    const proxy = request(new URL('/login', account), { method: 'POST', headers }, async reply => {
      const cookies = (reply.headers['set-cookie'] ?? []).filter(value => value.startsWith(cookieName + '='))
      reply.resume()
      if (reply.statusCode === 303 && cookies.length === 1) {
        const result = await authorize(cookies[0].split(';', 1)[0])
        if (result.status === 200) respond(res, 303, '', { location: mount + '/', 'set-cookie': cookies })
        else if (result.owner) respond(res, 303, '', { location: ownerPath, 'set-cookie': cookies })
        else respond(res, result.status, `此账号无法登录${title}。`)
      } else {
        respond(res, reply.statusCode === 429 ? 429 : 401, `登录失败，请返回${title}重试。`)
      }
    })
    proxy.setTimeout(10_000, () => proxy.destroy())
    proxy.on('error', () => respond(res, 503, '登录服务暂时不可用。'))
    res.once('close', () => proxy.destroy())
    req.pipe(proxy)
  }

  const server = createServer(async (req, res) => {
    try {
      if (req.url === mount) {
        respond(res, 308, '', { location: mount + '/' })
        return
      }
      const path = upstreamPath(req, mount)
      if (!path) { respond(res, 404); return }
      if ((!['GET', 'HEAD'].includes(req.method) || req.headers.origin) && req.headers.origin !== origin.origin) {
        respond(res, 403)
        return
      }
      if (req.method === 'POST' && path === '/login') { passwordLogin(req, res); return }
      const viewer = accountCookie(req)
      const { status, accountId, route, owner } = await authorize(viewer)
      if (status === 401 && path === '/' && ['GET', 'HEAD'].includes(req.method)) {
        respond(res, 200, loginPage(title, mount), {
          'content-type': 'text/html; charset=utf-8',
          'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
        })
        return
      }
      if (status === 401) { respond(res, 303, '', { location: '/login' }); return }
      if (owner && path === '/' && ['GET', 'HEAD'].includes(req.method)) { respond(res, 303, '', { location: ownerPath }); return }
      if (owner) { respond(res, 403, `你的 Muse 在 ${ownerPath}。`); return }
      if (status !== 200) { respond(res, status, status === 403 ? refusal : '登录服务暂时不可用。'); return }
      const { backend } = route
      const cookie = await route.getBackendCookie()
      if (!cookie) { respond(res, 503, `${title}正在准备，请稍后刷新。`); return }
      if (res.destroyed) return
      const proxy = request(backend, {
        method: req.method, path, headers: forwardHeaders(req, backend, cookie, backend.origin),
      }, reply => {
        reply.once('error', () => res.destroy())
        res.writeHead(reply.statusCode, responseHeaders(reply.headers, backend, path, reply.statusCode, mount))
        reply.pipe(res)
      })
      boundBackendResponse(proxy, backendResponseTimeoutMs, () => {
        respond(res, 504, `${title}响应超时，请稍后重试。`)
        proxy.destroy()
      })
      const stop = keepAuthorized(recheck(viewer, accountId), authorizationIntervalMs, () => {
        proxy.destroy()
        res.destroy()
      }, authorizationFailureLimit)
      res.once('close', () => { stop(); proxy.destroy() })
      proxy.on('error', () => {
        if (res.writableEnded) return
        if (res.headersSent) res.destroy()
        else respond(res, 503, `${title}暂时不可用。`)
      })
      req.pipe(proxy)
    } catch {
      if (res.headersSent) res.destroy()
      else respond(res, 503, `${title}暂时不可用。`)
    }
  })

  server.on('upgrade', async (req, socket, head) => {
    socket.on('error', () => socket.destroy())
    const reject = status => socket.end(`HTTP/1.1 ${status} Rejected\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
    try {
      const path = upstreamPath(req, mount)
      if (!path || req.headers.upgrade?.toLowerCase() !== 'websocket') { reject(404); return }
      if (req.headers.origin !== origin.origin) { reject(403); return }
      const viewer = accountCookie(req)
      const { status, accountId, route } = await authorize(viewer)
      if (status !== 200) { reject(status); return }
      const { backend } = route
      const cookie = await route.getBackendCookie()
      if (!cookie) { reject(503); return }
      if (socket.destroyed) return
      const proxy = request(backend, { path, headers: forwardHeaders(req, backend, cookie, backend.origin, true) })
      const stop = keepAuthorized(recheck(viewer, accountId), authorizationIntervalMs, () => socket.destroy(), authorizationFailureLimit)
      socket.once('close', () => { stop(); proxy.destroy() })
      proxy.setTimeout(15_000, () => proxy.destroy())
      proxy.once('error', () => reject(503))
      proxy.once('response', reply => { reply.resume(); reject(503) })
      proxy.once('upgrade', (reply, upstream, upstreamHead) => {
        if (socket.destroyed) { upstream.destroy(); return }
        upstream.setTimeout(0)
        upstream.on('error', () => socket.destroy())
        upstream.once('close', () => socket.destroy())
        socket.once('close', () => upstream.destroy())
        const handshake = ['HTTP/1.1 101 Switching Protocols', 'Upgrade: websocket', 'Connection: Upgrade']
        for (const name of ['sec-websocket-accept', 'sec-websocket-protocol', 'sec-websocket-extensions']) {
          if (reply.headers[name]) handshake.push(name + ': ' + reply.headers[name])
        }
        socket.write(handshake.join('\r\n') + '\r\n\r\n')
        if (upstreamHead.length) socket.write(upstreamHead)
        if (head.length) upstream.write(head)
        socket.pipe(upstream).pipe(socket)
      })
      proxy.end()
    } catch {
      reject(503)
    }
  })
  return server
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config = JSON.parse(await readFile(process.env.MUSE_CENTRAL_CONFIG, 'utf8'))
  const { backendCookieFile, port, people, ...settings } = config
  const cookieReader = file => {
    if (typeof file !== 'string') throw new Error('Invalid Central Web cookie location')
    return async () => (await readFile(file, 'utf8')).trim()
  }
  if (!Number.isSafeInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid Central Web port')
  createCentralServer({
    ...settings,
    ...(people === undefined
      ? { getBackendCookie: cookieReader(backendCookieFile) }
      : {
          people: Object.fromEntries(Object.entries(people).map(([id, person]) =>
            [id, { backendOrigin: person?.backendOrigin, getBackendCookie: cookieReader(person?.backendCookieFile) }])),
        }),
  }).listen(port, '127.0.0.1')
}
