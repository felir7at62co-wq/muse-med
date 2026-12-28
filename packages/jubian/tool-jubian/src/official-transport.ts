/**
 * One short-lived Jubian MCP session per approved operation. The SDK owns HTTP
 * framing and SSE parsing. The host owns authorization and receipt recovery.
 */
import { HarnessError } from '@deepseek-ai/dsh-llm'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/client'

const endpoint = 'https://mcp.jubianai.net/api/open/mcp'
const protocolVersion = '2025-03-26'
const toolName = /^[A-Za-z0-9_.-]{1,128}$/
const maxPages = 8
const maxTools = 256
const maxPostBytes = 1_048_576
const timeoutMs = 30_000

const failures = {
  ABORTED: 'Jubian MCP was cancelled. A dispatched operation may have been accepted.',
  JUBIAN_MCP_AUTH: 'Check the official Jubian MCP key and account permissions.',
  JUBIAN_MCP_RATE_LIMIT: 'Jubian MCP rate limit reached. No request was retried.',
  JUBIAN_MCP_HTTP: 'Jubian MCP returned an unexpected HTTP status. Check any pending receipt.',
  JUBIAN_MCP_PROTOCOL: 'Invalid Jubian MCP exchange. Check any pending receipt.',
  JUBIAN_MCP_BUSINESS: 'Jubian MCP reported an operation failure. Check the provider receipt.',
  JUBIAN_MCP_LIMIT: 'The Jubian MCP exchange exceeded its safety limits. Check any pending receipt.',
  JUBIAN_MCP_TIMEOUT: 'Jubian MCP timed out. Check any pending receipt before resubmitting.',
  JUBIAN_MCP_TRANSPORT: 'Jubian MCP connection failed. Check any pending receipt before resubmitting.',
}

/** A fixed-message failure the account boundary can forward without exposing provider data. */
export class OfficialMcpError extends HarnessError {
  /** @param code - Local failure category. Vendor bodies and cancellation reasons can contain the key. */
  constructor(code: keyof typeof failures) {
    super(failures[code], code)
    if (code === 'ABORTED') this.name = 'AbortError'
  }
}

type Operation = { readonly name: string; readonly args: Readonly<Record<string, unknown>> }
type Method = 'initialize' | 'notifications/initialized' | 'tools/list' | 'tools/call'

/** All pages share one byte budget, deadline and optional provider session. */
interface Session {
  readonly key: string
  readonly signal: AbortSignal
  readonly mayPost?: () => boolean
  sessionId?: string
  sequence: number
  remaining: number
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function invalid(): never {
  throw new OfficialMcpError('JUBIAN_MCP_PROTOCOL')
}

function overLimit(): never {
  throw new OfficialMcpError('JUBIAN_MCP_LIMIT')
}

/** Check decoded strings too. Escaping the key in JSON must not defeat the guard. */
function checkTree(root: unknown, key: string): void {
  let count = 0
  function visit(value: unknown, depth: number): void {
    if (depth > 32 || ++count > 100_000) overLimit()
    if (typeof value === 'string') {
      if (value.includes(key)) invalid()
    } else if (Array.isArray(value)) {
      if (value.length > 100_000 - count) overLimit()
      for (const child of value) visit(child, depth + 1)
    } else if (typeof value === 'object' && value !== null) {
      if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) invalid()
      for (const [name, child] of Object.entries(value)) {
        if (name === '__proto__' || name.includes(key) || /^(?:x-)?api[-_]?key$|^authorization$/i.test(name)) invalid()
        visit(child, depth + 1)
      }
    } else if (value !== null && typeof value !== 'boolean' && !Number.isFinite(value)) invalid()
  }
  visit(root, 0)
}

function httpFailure(status: number): OfficialMcpError {
  if (status === 401 || status === 403) return new OfficialMcpError('JUBIAN_MCP_AUTH')
  if (status === 429) return new OfficialMcpError('JUBIAN_MCP_RATE_LIMIT')
  return new OfficialMcpError('JUBIAN_MCP_HTTP')
}

/**
 * Each SDK stream has its own lifetime. Closing it after the first matching
 * reply also stops an SSE server that leaves the connection open indefinitely.
 * Only the negotiated session header survives into the next POST.
 */
async function exchange(session: Session, method: Method, params?: Record<string, unknown>): Promise<Record<string, unknown>> {
  session.signal.throwIfAborted()
  const notify = method === 'notifications/initialized'
  const id = ++session.sequence
  const lifetime = new AbortController()
  const signal = AbortSignal.any([session.signal, lifetime.signal])
  const reply = Promise.withResolvers<Record<string, unknown>>()
  const disconnected = () => { reply.reject(new OfficialMcpError('JUBIAN_MCP_TRANSPORT')) }
  let dispatched = false
  let json = false
  let jsonReply: Record<string, unknown> | undefined

  const transport = new StreamableHTTPClientTransport(new URL(endpoint), {
    ...(session.sessionId ? { sessionId: session.sessionId } : {}),
    ...(method === 'initialize' ? {} : { protocolVersion }),
    onInsufficientScope: 'throw',
    reconnectionOptions: { maxRetries: 0, initialReconnectionDelay: 0, maxReconnectionDelay: 0, reconnectionDelayGrowFactor: 1 },
    async fetch(url, init) {
      if (dispatched || String(url) !== endpoint || init?.method !== 'POST' || typeof init.body !== 'string') invalid()
      signal.throwIfAborted()
      if (Buffer.byteLength(init.body) > maxPostBytes) overLimit()
      const headers = new Headers(init.headers)
      headers.set('X-API-Key', session.key)
      // A new user instruction can arrive while the SDK initializes the session.
      if (session.mayPost && !session.mayPost()) throw new OfficialMcpError('ABORTED')
      dispatched = true
      let response: Response
      try {
        response = await fetch(endpoint, {
          method: 'POST', headers, body: init.body, signal, redirect: 'error', credentials: 'omit', cache: 'no-store',
        })
      } catch {
        throw new OfficialMcpError('JUBIAN_MCP_TRANSPORT')
      }
      const body = response.body?.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          session.remaining -= chunk.byteLength
          if (session.remaining < 0) {
            const error = new OfficialMcpError('JUBIAN_MCP_LIMIT')
            reply.reject(error)
            controller.error(error)
            return
          }
          controller.enqueue(chunk)
        },
      }), { signal })
      if (!response.ok || response.redirected || (response.url && response.url !== endpoint)) throw httpFailure(response.status)
      if (Number(response.headers.get('content-length')) > session.remaining) overLimit()
      if (notify) {
        if (response.status !== 202 && response.status !== 204) invalid()
        if (body && (await new Response(body).text()).trim()) invalid()
        // A 202 otherwise makes the SDK start an unsolicited background GET.
        return new Response(null, { status: 204 })
      }
      if (response.status !== 200 || !body) invalid()
      const media = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()
      if (media !== 'application/json' && media !== 'text/event-stream') invalid()
      json = media === 'application/json'
      const assigned = response.headers.get('mcp-session-id')
      if (assigned !== null && (!/^[!-~]{1,512}$/.test(assigned) || assigned.includes(session.key)
        || (method !== 'initialize' && session.sessionId !== assigned))) invalid()
      return new Response(body, { headers: response.headers })
    },
  })

  const fail = (error: unknown) => {
    reply.reject(error instanceof OfficialMcpError ? error : new OfficialMcpError('JUBIAN_MCP_PROTOCOL'))
  }
  transport.onerror = fail
  transport.onmessage = (message) => {
    if ('method' in message && !('id' in message) && message.method.startsWith('notifications/')) return
    if (jsonReply || !('id' in message) || message.id !== id || !('result' in message) || !record(message.result)) {
      fail(new OfficialMcpError('JUBIAN_MCP_PROTOCOL'))
      return
    }
    if (json) jsonReply = message.result
    else reply.resolve(message.result)
  }

  try {
    await transport.start()
    session.signal.throwIfAborted()
    session.signal.addEventListener('abort', disconnected, { once: true })
    const message = { jsonrpc: '2.0' as const, method, ...(notify ? {} : { id }), ...(params ? { params } : {}) }
    void transport.send(message, { onRequestStreamEnd: disconnected }).then(() => {
      if (notify) reply.resolve({})
      // Wait for the entire JSON batch so duplicate or conflicting results cannot win a race.
      else if (jsonReply) reply.resolve(jsonReply)
      else if (json) fail(new OfficialMcpError('JUBIAN_MCP_PROTOCOL'))
    }, fail)
    const result = await reply.promise
    if (method === 'initialize' && transport.sessionId) session.sessionId = transport.sessionId
    if (method === 'tools/list' || method === 'tools/call') checkOutcome(result)
    checkTree(result, session.key)
    return result
  } finally {
    session.signal.removeEventListener('abort', disconnected)
    lifetime.abort()
    await transport.close()
  }
}

/** Explicit cursors keep traversal bounded even if a provider repeats a page. */
async function list(session: Session) {
  const tools: { name: string; description: string; inputSchema: Record<string, unknown> }[] = []
  const names = new Set<string>()
  const cursors = new Set<string>()
  let cursor: string | undefined
  for (let page = 0; page < maxPages; page++) {
    const result = await exchange(session, 'tools/list', cursor ? { cursor } : {})
    if (!Array.isArray(result.tools)) invalid()
    if (tools.length + result.tools.length > maxTools) overLimit()
    for (const tool of result.tools) {
      if (!record(tool) || typeof tool.name !== 'string' || !toolName.test(tool.name) || names.has(tool.name)
        || (tool.description !== undefined && typeof tool.description !== 'string')
        || !record(tool.inputSchema) || tool.inputSchema.type !== 'object') invalid()
      names.add(tool.name)
      tools.push({ name: tool.name, description: tool.description ?? '', inputSchema: tool.inputSchema })
    }
    if (result.nextCursor === undefined) return { tools }
    if (typeof result.nextCursor !== 'string' || !result.nextCursor || result.nextCursor.length > 1024
      || cursors.has(result.nextCursor)) invalid()
    cursor = result.nextCursor
    cursors.add(cursor)
  }
  overLimit()
}

/** HTTP and JSON-RPC success alone do not establish business success. */
function checkOutcome(value: Record<string, unknown>): void {
  if (value.isError === true || (value.code !== undefined && ![0, 200, '0', '200'].some(code => code === value.code))
    || (value.success !== undefined && value.success !== true) || (value.error != null && value.error !== false)) {
    throw new OfficialMcpError('JUBIAN_MCP_BUSINESS')
  }
  if (value.isError !== undefined && value.isError !== false) invalid()
}

function unpack(result: Record<string, unknown>, key: string): unknown {
  let value: unknown = result.structuredContent
  if (value === undefined) {
    const blocks = result.content
    if (!Array.isArray(blocks) || blocks.length !== 1 || !record(blocks[0])
      || blocks[0].type !== 'text' || typeof blocks[0].text !== 'string') invalid()
    value = JSON.parse(blocks[0].text)
    checkTree(value, key)
  }
  if (Array.isArray(value)) return value
  if (!record(value) || !Object.keys(value).length) invalid()
  checkOutcome(value)
  return Object.hasOwn(value, 'data') ? value.data : value
}

/**
 * Run one host-authorized operation at the fixed official endpoint, without
 * registering tools or retrying. Cancellation cannot retract a dispatched job.
 * @param key - Official API key supplied for this invocation only.
 * @param request - A host-approved tool name and arguments, or null to enumerate tools.
 * @param signal - Optional caller cancellation covering the handshake and all pages.
 * @param mayPost - Synchronous Host authority check immediately before each outgoing POST.
 * @returns The bounded tool catalogue or the unwrapped provider payload.
 * @throws A redacted HarnessError for cancellation, timeout, transport, protocol or business failure.
 */
export async function callOfficialMcp(key: string, request: Operation | null, signal?: AbortSignal,
  mayPost?: () => boolean): Promise<unknown> {
  const deadline = new AbortController()
  const timer = setTimeout(() => { deadline.abort() }, timeoutMs)
  const session: Session = {
    key, signal: signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal,
    remaining: 4_194_304, sequence: 0, ...(mayPost ? { mayPost } : {}),
  }
  try {
    session.signal.throwIfAborted()
    if (typeof key !== 'string' || !/^[!-~]{1,2048}$/.test(key)) throw new OfficialMcpError('JUBIAN_MCP_AUTH')
    // Snapshot caller-owned values before awaiting a handshake.
    if (request !== null) checkTree(request, key)
    const wire = request === null ? 'null' : JSON.stringify({ name: request.name, arguments: request.args })
    if (Buffer.byteLength(wire) > maxPostBytes) overLimit()
    const operation: unknown = JSON.parse(wire)
    if (operation !== null) {
      if (!record(operation) || typeof operation.name !== 'string' || !toolName.test(operation.name) || !record(operation.arguments)) invalid()
      checkTree(operation, key)
    }
    const hello = await exchange(session, 'initialize', {
      protocolVersion, capabilities: {}, clientInfo: { name: 'muse-jubian', version: '1.0.0' },
    })
    if (hello.protocolVersion !== protocolVersion || !record(hello.capabilities) || !record(hello.capabilities.tools)
      || !record(hello.serverInfo) || typeof hello.serverInfo.name !== 'string' || !hello.serverInfo.name
      || typeof hello.serverInfo.version !== 'string' || !hello.serverInfo.version) invalid()
    await exchange(session, 'notifications/initialized')
    if (operation === null) return await list(session)
    return unpack(await exchange(session, 'tools/call', operation), key)
  } catch (error) {
    if (signal?.aborted) throw new OfficialMcpError('ABORTED')
    if (deadline.signal.aborted) throw new OfficialMcpError('JUBIAN_MCP_TIMEOUT')
    // Never attach a foreign error or payload as cause. Session logs can persist it.
    if (error instanceof OfficialMcpError) throw error
    throw new OfficialMcpError('JUBIAN_MCP_PROTOCOL')
  } finally {
    clearTimeout(timer)
  }
}
