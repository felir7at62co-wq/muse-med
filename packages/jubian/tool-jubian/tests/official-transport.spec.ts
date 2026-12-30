/** Offline wire tests exercise the real SDK, including its event-stream parser. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import { callOfficialMcp } from '../src/official-transport.ts'

const key = 'offline-mcp-test-key'
const endpoint = 'https://mcp.jubianai.net/api/open/mcp'
const protocolVersion = '2025-03-26'
const hello = {
  protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'jubian-mcp', version: '1.0.0' },
}
const request = { name: 'query_task', args: { taskId: 'local-task' } }
const tool = { name: 'get_balance', description: '账户余额', inputSchema: { type: 'object', properties: {} } }

interface Post {
  url: string
  init: RequestInit
  rpc: { method: string; id: number; params?: Record<string, unknown> }
}

function isRpc(value: unknown): value is Post['rpc'] {
  return typeof value === 'object' && value !== null && 'method' in value && typeof value.method === 'string'
    && (value.method === 'notifications/initialized' || ('id' in value && typeof value.id === 'number'))
}

function json(id: number, result: unknown, headers?: HeadersInit): Response {
  return Response.json({ jsonrpc: '2.0', id, result }, headers ? { headers } : {})
}

function stream(text: string): Response {
  return new Response(text, { headers: { 'content-type': 'text/event-stream; charset=utf-8' } })
}

function stub(route: (post: Post) => Response | Promise<Response> | undefined) {
  const posts: Post[] = []
  vi.stubGlobal('fetch', async (url: string | URL, init: RequestInit) => {
    if (typeof init.body !== 'string') throw new Error('Missing request body')
    const rpc: unknown = JSON.parse(init.body)
    if (!isRpc(rpc)) throw new Error('Unexpected request shape')
    const post = { url: String(url), rpc, init }
    posts.push(post)
    const returned = route(post)
    if (returned !== undefined) return returned
    if (rpc.method === 'initialize') return json(rpc.id, hello, { 'mcp-session-id': 'mock-session' })
    if (rpc.method === 'notifications/initialized') return new Response(null, { status: 202 })
    throw new Error('Unexpected offline request')
  })
  return posts
}

function calls(reply: (post: Post) => Response | Promise<Response>) {
  return stub(post => post.rpc.method === 'tools/call' ? reply(post) : undefined)
}

async function failure(operation: Promise<unknown>, code: string): Promise<void> {
  const error = await operation.then(() => undefined, (reason: unknown) => reason)
  expect(error).toBeInstanceOf(HarnessError)
  expect(error).toMatchObject({ code, name: code === 'ABORTED' ? 'AbortError' : 'OfficialMcpError' })
  expect(error).not.toHaveProperty('cause')
  expect(String(error) + JSON.stringify(error)).not.toContain(key)
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('Jubian official MCP transport', () => {
  it.each([0, 1, 2])('stops after %i authorized POSTs when authority expires', async (allowed) => {
    const posts = stub(() => undefined)
    await failure(callOfficialMcp(key, request, undefined, () => posts.length < allowed), 'ABORTED')
    expect(posts.map(post => post.rpc.method)).toEqual(['initialize', 'notifications/initialized'].slice(0, allowed))
  })

  it('negotiates once, keeps the session local and sends only the approved arguments', async () => {
    const posts = calls(({ rpc }) => json(rpc.id, {
      isError: false, structuredContent: { code: '200', success: true, data: { taskId: 'local-task' } },
    }))
    const args = { taskId: 'local-task' }
    const operation = callOfficialMcp(key, { name: 'query_task', args })
    args.taskId = 'changed'
    await expect(operation).resolves.toEqual({ taskId: 'local-task' })
    expect(posts.map(post => post.rpc.method)).toEqual(['initialize', 'notifications/initialized', 'tools/call'])
    expect(posts[0]?.rpc.params).toMatchObject({ protocolVersion, capabilities: {} })
    expect(posts[1]?.rpc).not.toHaveProperty('id')
    expect(posts[2]?.rpc.params).toEqual({ name: 'query_task', arguments: request.args })
    for (const { url, rpc, init } of posts) {
      expect(url).toBe(endpoint)
      expect(init).toMatchObject({ method: 'POST', credentials: 'omit', cache: 'no-store', redirect: 'error' })
      const headers = new Headers(init.headers)
      expect(headers.get('x-api-key')).toBe(key)
      expect(headers.has('authorization')).toBe(false)
      expect(headers.get('accept')).toContain('text/event-stream')
      expect(headers.get('mcp-session-id')).toBe(rpc.method === 'initialize' ? null : 'mock-session')
      expect(headers.get('mcp-protocol-version')).toBe(rpc.method === 'initialize' ? null : protocolVersion)
      expect(init.body).not.toContain(key)
      expect(init.signal?.aborted).toBe(true)
    }
  })

  it('accepts stateless JSON handshakes and drains paged catalogues without registering or invoking tools', async () => {
    const posts = stub(({ rpc }) => {
      if (rpc.method === 'initialize') return json(rpc.id, hello)
      if (rpc.method === 'tools/list') return json(rpc.id, rpc.params?.cursor === 'page2'
        ? { tools: [{ name: 'list_assets', inputSchema: { type: 'object' } }] }
        : { tools: [{ ...tool, ignored: true }], nextCursor: 'page2' })
      return undefined
    })
    await expect(callOfficialMcp(key, null)).resolves.toEqual({
      tools: [tool, { name: 'list_assets', description: '', inputSchema: { type: 'object' } }],
    })
    expect(posts.map(post => post.rpc.method)).toEqual(['initialize', 'notifications/initialized', 'tools/list', 'tools/list'])
    expect(posts.every(post => !new Headers(post.init.headers).has('mcp-session-id'))).toBe(true)
  })

  it('keeps simultaneous keys and their negotiated session identifiers independent', async () => {
    const posts = stub(({ rpc, init }) => {
      const user = new Headers(init.headers).get('x-api-key') === key ? 'one' : 'two'
      if (rpc.method === 'initialize') return json(rpc.id, hello, { 'mcp-session-id': user })
      if (rpc.method === 'tools/call') return json(rpc.id, { structuredContent: { user } })
      return undefined
    })
    await expect(Promise.all([callOfficialMcp(key, request), callOfficialMcp('other-offline-key', request)]))
      .resolves.toEqual([{ user: 'one' }, { user: 'two' }])
    expect(posts).toHaveLength(6)
    for (const { rpc, init } of posts) {
      const headers = new Headers(init.headers)
      const user = headers.get('x-api-key') === key ? 'one' : 'two'
      expect(headers.get('mcp-session-id')).toBe(rpc.method === 'initialize' ? null : user)
    }
  })

  it('accepts a split SSE reply and cancels the stream as soon as the result arrives', async () => {
    const cancelled = vi.fn()
    const posts = calls(({ rpc }) => {
      const result = { content: [{ type: 'text', text: JSON.stringify({ code: 0, data: [{ taskId: '样例' }] }) }] }
      const event = 'id: one\nevent: message\ndata: ' + JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result }) + '\n\n'
      const bytes = new TextEncoder().encode(event)
      const split = bytes.findIndex(byte => byte > 127) + 1
      return new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(': keepalive\ndata: {"jsonrpc":"2.0","method":"notifications/message"}\n\n'))
          controller.enqueue(bytes.subarray(0, split))
          controller.enqueue(bytes.subarray(split))
        },
        cancel: cancelled,
      }), { headers: { 'content-type': 'text/event-stream' } })
    })
    await expect(callOfficialMcp(key, request)).resolves.toEqual([{ taskId: '样例' }])
    expect(posts).toHaveLength(3)
    expect(cancelled).toHaveBeenCalledOnce()
  })

  it.each([0, '0', 200, '200'])('accepts documented business code %s without discarding zero', async (code) => {
    calls(({ rpc }) => json(rpc.id, { structuredContent: { code, data: 0 } }))
    await expect(callOfficialMcp(key, request)).resolves.toBe(0)
  })

  it.each([
    { isError: true, content: [] },
    { isError: false, success: false, structuredContent: { code: 200, data: { taskId: 'not-valid' } } },
    { isError: false, structuredContent: { isError: true } },
    { isError: false, structuredContent: { code: 500, success: true, data: { taskId: 'not-valid' } } },
    { structuredContent: { code: '0', success: false } },
    { structuredContent: { success: 'true' } },
    { structuredContent: { error: 'upstream failed' } },
    { content: [{ type: 'text', text: '{"code":"429","data":{}}' }] },
  ])('rejects failed provider outcomes despite HTTP 200 %#', async (result) => {
    const posts = calls(({ rpc }) => json(rpc.id, result))
    await failure(callOfficialMcp(key, request), 'JUBIAN_MCP_BUSINESS')
    expect(posts).toHaveLength(3)
  })

  it.each([
    [301, 'JUBIAN_MCP_HTTP'], [307, 'JUBIAN_MCP_HTTP'], [401, 'JUBIAN_MCP_AUTH'],
    [403, 'JUBIAN_MCP_AUTH'], [429, 'JUBIAN_MCP_RATE_LIMIT'], [503, 'JUBIAN_MCP_HTTP'],
  ] as const)('stops on HTTP %s without following a location, discovery challenge or retry-after', async (status, code) => {
    const posts = calls(() => new Response(key, {
      status, headers: { location: 'https://invalid.example', 'retry-after': '0', 'www-authenticate': 'Bearer realm="untrusted"' },
    }))
    await failure(callOfficialMcp(key, request), code)
    expect(posts).toHaveLength(3)
  })

  it.each([
    { ...hello, protocolVersion: 'wrong-version' }, { ...hello, capabilities: {} }, { ...hello, serverInfo: null },
    { ...hello, serverInfo: { name: 'incomplete' } },
  ])('stops on incompatible handshakes %#', async (result) => {
    const posts = stub(({ rpc }) => json(rpc.id, result))
    await failure(callOfficialMcp(key, request), 'JUBIAN_MCP_PROTOCOL')
    expect(posts).toHaveLength(1)
  })

  it('does not send a tool call after a rejected initialized notification', async () => {
    const posts = stub(({ rpc }) => rpc.method === 'notifications/initialized' ? new Response(key, { status: 403 }) : undefined)
    await failure(callOfficialMcp(key, request), 'JUBIAN_MCP_AUTH')
    expect(posts).toHaveLength(2)
  })

  it.each([
    () => new Response('invalid'),
    () => Response.json([]),
    () => new Response(null, { status: 202 }),
    (id: number) => Response.json([
      { jsonrpc: '2.0', id, result: { structuredContent: { data: 'first' } } },
      { jsonrpc: '2.0', id, error: { code: -32000, message: 'conflicting outcome' } },
    ]),
    (id: number) => json(id, { structuredContent: { data: 'reply' } }, { 'mcp-session-id': 'unexpected' }),
    (id: number) => Response.json({ jsonrpc: '2.0', id, error: { code: -32000, message: key } }),
    (id: number) => json(id + 1, { structuredContent: { code: 0 } }),
    (id: number) => json(id, { isError: 'false', structuredContent: { code: 0 } }),
    (id: number) => json(id, { content: [{ type: 'text', text: 'not-json-' + key }] }),
    (id: number) => json(id, { content: [{ type: 'text', text: '{"\\u0061uthorization":"private"}' }] }),
    (id: number) => json(id, { structuredContent: { data: { echo: 'response:' + key } } }),
    (id: number) => json(id, { content: [{ type: 'text', text: JSON.stringify({ data: key }).replace(key, '\\u006f' + key.slice(1)) }] }),
    (id: number) => json(id, { content: [] }),
    () => stream('id: 1\nretry: 1\ndata: invalid\n\n'),
  ])('rejects malformed, unmatched and credential-bearing replies %#', async (reply) => {
    const posts = calls(({ rpc }) => reply(rpc.id))
    await failure(callOfficialMcp(key, request), 'JUBIAN_MCP_PROTOCOL')
    expect(posts).toHaveLength(3)
  })

  it('ends a disconnected SSE exchange without GET, replay or fallback', async () => {
    const posts = calls(() => stream(': keepalive\n\n'))
    await failure(callOfficialMcp(key, request), 'JUBIAN_MCP_TRANSPORT')
    expect(posts).toHaveLength(3)
  })

  it('stops when a server primes SSE resumption but sends no final result', async () => {
    const posts = calls(() => stream('id: reconnect\nretry: 1\ndata: {"jsonrpc":"2.0","method":"notifications/message"}\n\n'))
    await failure(callOfficialMcp(key, request), 'JUBIAN_MCP_PROTOCOL')
    expect(posts).toHaveLength(3)
  })

  it('rejects an error-shaped catalogue even if the server also supplies tools', async () => {
    const posts = stub(({ rpc }) => rpc.method === 'tools/list' ? json(rpc.id, { tools: [tool], code: 403 }) : undefined)
    await failure(callOfficialMcp(key, null), 'JUBIAN_MCP_BUSINESS')
    expect(posts).toHaveLength(3)
  })

  it('never repeats a submission with an unknown receipt or persists the thrown value', async () => {
    const posts = calls(() => { throw new Error('untrusted upstream ' + key) })
    await failure(callOfficialMcp(key, { name: 'generate_video', args: { storyboardIds: ['mock'] } }), 'JUBIAN_MCP_TRANSPORT')
    expect(posts.map(post => post.rpc.method)).toEqual(['initialize', 'notifications/initialized', 'tools/call'])
  })

  it.each([
    { tools: [tool, tool] }, { tools: [{ ...tool, inputSchema: { type: 'string' } }] },
    { tools: [], nextCursor: 3 }, { tools: [], nextCursor: 'repeated' },
  ])('rejects invalid catalogues and repeated cursors %#', async (result) => {
    const posts = stub(({ rpc }) => rpc.method === 'tools/list' ? json(rpc.id, result) : undefined)
    await failure(callOfficialMcp(key, null), 'JUBIAN_MCP_PROTOCOL')
    expect(posts.length).toBeLessThanOrEqual(4)
  })

  it('bounds pages independently of cursor uniqueness', async () => {
    const posts = stub(({ rpc }) => rpc.method === 'tools/list' ? json(rpc.id, { tools: [], nextCursor: String(rpc.id) }) : undefined)
    await failure(callOfficialMcp(key, null), 'JUBIAN_MCP_LIMIT')
    expect(posts).toHaveLength(10)
  })

  it('bounds catalogue cardinality', async () => {
    stub(({ rpc }) => rpc.method === 'tools/list' ? json(rpc.id, { tools: Array.from({ length: 257 }, () => tool) }) : undefined)
    await failure(callOfficialMcp(key, null), 'JUBIAN_MCP_LIMIT')
  })

  it.each([
    () => new Response('{}', { headers: { 'content-length': '99999999', 'content-type': 'application/json' } }),
    () => stream('data: ' + 'a'.repeat(4_194_304)),
    (id: number) => json(id, { content: [{ type: 'text', text: '['.repeat(40) + ']'.repeat(40) }] }),
  ])('bounds declared, streamed and decoded bodies %#', async (reply) => {
    calls(({ rpc }) => reply(rpc.id))
    await failure(callOfficialMcp(key, request), 'JUBIAN_MCP_LIMIT')
  })

  it('checks caller authorization inputs and cancellation before opening a connection', async () => {
    const posts = calls(() => new Response('unexpected'))
    await failure(callOfficialMcp('line\nbreak', request), 'JUBIAN_MCP_AUTH')
    await failure(callOfficialMcp(key, { name: '../elsewhere', args: {} }), 'JUBIAN_MCP_PROTOCOL')
    await failure(callOfficialMcp(key, { name: 'query_task', args: { echo: key } }), 'JUBIAN_MCP_PROTOCOL')
    await failure(callOfficialMcp(key, { name: 'query_task', args: { taskId: Number.NaN } }), 'JUBIAN_MCP_PROTOCOL')
    await failure(callOfficialMcp(key, { name: 'query_task', args: { toJSON: () => ({ taskId: 2 }) } }), 'JUBIAN_MCP_PROTOCOL')
    await failure(callOfficialMcp(key, { name: 'query_task', args: { value: 'a'.repeat(1_048_576) } }), 'JUBIAN_MCP_LIMIT')
    await failure(callOfficialMcp(key, null, AbortSignal.abort(key)), 'ABORTED')
    expect(posts).toHaveLength(0)
  })

  it('cancels a hung POST even if the mock ignores the signal', async () => {
    const controller = new AbortController()
    const posts = calls(() => {
      controller.abort(key)
      return new Promise<Response>(() => {})
    })
    await failure(callOfficialMcp(key, request, controller.signal), 'ABORTED')
    expect(posts).toHaveLength(3)
    expect(posts.at(-1)?.init.signal?.aborted).toBe(true)
  })

  it('applies one deadline to the session and closes a stalled notification', async () => {
    vi.useFakeTimers()
    const posts = stub(({ rpc }) => rpc.method === 'notifications/initialized' ? new Promise<Response>(() => {}) : undefined)
    const pending = failure(callOfficialMcp(key, null), 'JUBIAN_MCP_TIMEOUT')
    await vi.advanceTimersByTimeAsync(30_000)
    await pending
    expect(posts).toHaveLength(2)
    expect(posts.at(-1)?.init.signal?.aborted).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })
})
