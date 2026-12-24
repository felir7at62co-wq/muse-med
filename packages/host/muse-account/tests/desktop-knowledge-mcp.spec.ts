/** Desktop knowledge negotiation, authenticated reads and revocation against an isolated saved login. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { MuseConsoleClient } from '../src/console.ts'
import { desktopKnowledge } from '../src/knowledge-desktop.ts'
import { writeMuseSession } from '../src/session.ts'

const origin = 'https://muse.test'
const endpoint = `${origin}/api/muse/desktop/knowledge/mcp`
const token = 'T'.repeat(43)
const login = { baseUrl: origin, username: 'alice', cookie: `__Host-muse=${token}` }
const marker = { 'x-muse-desktop-knowledge': '1' }
const search = 'company_knowledge_search'
const read = 'company_knowledge_read'
const page = { audience: 'company', id: 'doc-fixture', body: '分场方法' }
const complete = { resultType: 'complete', structuredContent: page }

afterEach(() => { vi.restoreAllMocks() })

async function fixture(enableMcp = false) {
  const directory = await mkdtemp(join(tmpdir(), 'muse-desktop-knowledge-'))
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  const sessionFile = join(directory, 'session.json')
  await writeMuseSession(sessionFile, login)
  const fetcher = vi.fn<typeof fetch>()
  const root = new MuseConsoleClient({ baseUrl: origin, sessionFile, consolePath: '/console/api', requestTimeoutMs: 60_000, fetcher })
  onTestFinished(() => { root.dispose() })
  if (enableMcp) {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    desktopKnowledge(ctx, root)
  }
  const caller = new AbortController()
  const client = await root.forDesktop(caller.signal)
  return { root, client, caller, fetcher, sessionFile }
}

function requestOf(init: RequestInit | undefined) {
  if (typeof init?.body !== 'string') throw new Error('Expected a JSON request')
  const request: unknown = JSON.parse(init.body)
  if (!request || typeof request !== 'object' || !('id' in request)) throw new Error('Expected a request ID')
  const { id, ...rpc } = request
  if (typeof id !== 'string' || !id) throw new Error('Expected a nonempty string ID')
  return { id, rpc }
}

/** Echo only the request ID. The test checks the rest of the request independently. */
function answer(init: RequestInit | undefined, fields: Record<string, unknown> = {}) {
  return Response.json({ jsonrpc: '2.0', id: requestOf(init).id, result: complete, ...fields }, { headers: marker })
}

it('requires a desktop invocation before probing or calling the knowledge route', async () => {
  const { root, client, fetcher } = await fixture()
  expect(root.sameLogin(root)).toBe(false)
  expect(client.sameLogin(root)).toBe(false)
  await expect(root.hasDesktopKnowledge()).rejects.toMatchObject({ code: 'sign-in-required' })
  await expect(root.revalidateKnowledgeMember()).rejects.toMatchObject({ code: 'sign-in-required' })
  await expect(root.knowledgeMcp(search, {})).rejects.toMatchObject({ code: 'sign-in-required' })
  expect(fetcher).not.toHaveBeenCalled()
})

it('blocks unversioned desktop method reads through general abilities and leaves ordinary documents and Bots alone', async () => {
  const { client, fetcher } = await fixture(true)
  const id = (source: string) => 'doc-' + Buffer.from(source + ':methods/example/references/guide.md').toString('base64url')
  const method = id('company-methods')
  await expect(client.ability('knowledge.read', { page: method })).rejects.toMatchObject({
    code: 'conflict', reason: 'knowledge_task_required',
  })
  expect(fetcher).not.toHaveBeenCalled()
  fetcher.mockImplementation(async () => Response.json({ visible: true }))
  await expect(client.ability('knowledge.read', { page: id('ordinary') })).resolves.toEqual({ visible: true })
  await expect(client.ability('knowledge.read', { page: method }, { bot: { id: 'bot', name: 'Bot' } })).resolves.toEqual({ visible: true })
  expect(fetcher).toHaveBeenCalledTimes(2)
})

it('keeps non-MCP deployments on their configured knowledge transport', async () => {
  const { client, fetcher } = await fixture()
  const id = 'doc-' + Buffer.from('company-methods:methods/example/SKILL.md').toString('base64url')
  fetcher.mockResolvedValueOnce(Response.json({ visible: true }))
  await expect(client.ability('knowledge.read', { page: id })).resolves.toEqual({ visible: true })
  expect(fetcher).toHaveBeenCalledTimes(1)
})

it.each([204, 405])('recognizes a marked HEAD %i without sending account credentials', async (status) => {
  const { client, fetcher } = await fixture()
  fetcher.mockResolvedValueOnce(new Response(null, { status, headers: marker }))
  await expect(client.hasDesktopKnowledge()).resolves.toBe(true)
  expect(fetcher).toHaveBeenCalledTimes(1)
  const [url, init] = fetcher.mock.calls[0]!
  expect(new Request(url).url).toBe(endpoint)
  expect(init).toMatchObject({ method: 'HEAD', credentials: 'omit', redirect: 'error' })
  expect(init?.body).toBeUndefined()
  expect(Object.fromEntries(new Headers(init?.headers))).toEqual({})
})

it.each([[204, true], [405, false]] as const)('revalidates membership with only the two account headers on a marked HEAD %i', async (status, valid) => {
  const { client, fetcher } = await fixture()
  fetcher.mockResolvedValueOnce(new Response(null, { status, headers: marker }))
  await expect(client.revalidateKnowledgeMember()).resolves.toBe(valid)
  expect(fetcher).toHaveBeenCalledTimes(1)
  const [url, init] = fetcher.mock.calls[0]!
  expect(new Request(url).url).toBe(endpoint)
  expect(init).toMatchObject({ method: 'HEAD', credentials: 'omit', redirect: 'error' })
  expect(init?.body).toBeUndefined()
  expect(Object.fromEntries(new Headers(init?.headers))).toEqual({
    'x-muse-account-token': token, 'x-muse-knowledge-revalidate': '1',
  })
})

it('discards a cached member directory if its visibility stamp changes, disappears, or first appears', async () => {
  const { client, fetcher } = await fixture()
  const epoch = 'b'.repeat(64)
  const stamped = { ...marker, 'x-muse-knowledge-epoch': epoch }
  for (const headers of [stamped, stamped, marker, stamped]) {
    fetcher.mockResolvedValueOnce(new Response(null, { status: 204, headers }))
  }
  expect(await client.revalidateKnowledgeMember(epoch)).toBe(true)
  expect(await client.revalidateKnowledgeMember('a'.repeat(64))).toBe(false)
  expect(await client.revalidateKnowledgeMember(epoch)).toBe(false)
  expect(await client.revalidateKnowledgeMember()).toBe(false)
})

const rejectedHeads = [
  [401, '1', 'sign-in-required'], [403, '1', 'forbidden'], [404, '1', 'not-found'],
  [429, '1', 'rate-limited'], [503, '1', 'unavailable'], [404, '2', 'not-found'],
  [403, null, 'forbidden'], [200, null, 'unavailable'], [503, null, 'unavailable'],
  [401, null, 'sign-in-required'], [404, null, 'not-found'], [405, null, 'unavailable'],
  [204, null, 'unavailable'], [204, '2', 'unavailable'], [405, '2', 'unavailable'],
] as const

it.each(rejectedHeads)('does not downgrade HEAD %i with marker %s', async (status, version, code) => {
  const { client, fetcher } = await fixture()
  const headers = version === null ? {} : { 'x-muse-desktop-knowledge': version }
  fetcher.mockResolvedValueOnce(new Response(null, { status, headers }))
  await expect(client.hasDesktopKnowledge()).rejects.toMatchObject({ code })
  expect(fetcher).toHaveBeenCalledTimes(1)
})

it.each([...rejectedHeads, [200, '1', 'unavailable'] as const])('rejects a membership HEAD %i with marker %s without retrying', async (status, version, code) => {
  const { client, fetcher } = await fixture()
  const headers = version === null ? {} : { 'x-muse-desktop-knowledge': version }
  fetcher.mockResolvedValueOnce(new Response(null, { status, headers }))
  await expect(client.revalidateKnowledgeMember()).rejects.toMatchObject({ code })
  expect(fetcher).toHaveBeenCalledTimes(1)
})

it('pairs each read with its own ID and sends the login only in the same-origin account header', async () => {
  const { client, fetcher } = await fixture()
  const catalog = { audience: 'company', docs: [{ id: page.id }], docsNext: null, sources: [] }
  fetcher.mockImplementationOnce(async (_, init) => answer(init, { result: { ...complete, structuredContent: catalog } }))
    .mockImplementationOnce(async (_, init) => answer(init))
  const calls = [
    { name: search, args: { skills: true, doc_from: 0 }, expected: catalog },
    { name: read, args: { page: page.id, expected_skill: 'script-format', expected_sha256: 'a'.repeat(64) }, expected: page },
  ] as const
  const ids = new Set<string>()
  for (const { name, args, expected } of calls) {
    await expect(client.knowledgeMcp(name, args)).resolves.toEqual(expected)
    const [url, init] = fetcher.mock.calls.at(-1)!
    expect(new Request(url).url).toBe(endpoint)
    expect(init).toMatchObject({ method: 'POST', credentials: 'omit', redirect: 'manual' })
    expect(Object.fromEntries(new Headers(init?.headers))).toEqual({
      'x-muse-account-token': token, accept: 'application/json', 'content-type': 'application/json',
      'mcp-protocol-version': '2026-07-28', 'mcp-method': 'tools/call', 'mcp-name': name,
    })
    if (typeof init?.body !== 'string') throw new Error('Missing request body')
    expect(init.body).not.toContain(token)
    const { id, rpc } = requestOf(init)
    expect(rpc).toEqual({ jsonrpc: '2.0', method: 'tools/call', params: {
      name, arguments: args, _meta: {
        'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {},
      },
    } })
    ids.add(id)
  }
  expect(ids.size).toBe(2)
  expect(fetcher).toHaveBeenCalledTimes(2)
})

it.each([
  ['wrong ID', { id: 'another-call' }],
  ['wrong protocol', { jsonrpc: '1.0' }],
  ['ambiguous error and result', { error: { code: -1, message: 'error' } }],
  ['incomplete reply', { result: { ...complete, resultType: 'pending' } }],
  ['missing structured data', { result: { resultType: 'complete' } }],
  ['wrong audience', { result: { ...complete, structuredContent: { ...page, audience: 'personal' } } }],
  ['credential in page', { result: { ...complete, structuredContent: { ...page, body: token } } }],
  ['credential in discarded content', { result: { ...complete, content: [{ type: 'text', text: token }] } }],
] as const)('rejects a knowledge response with %s', async (_label, fields) => {
  const { client, fetcher } = await fixture()
  fetcher.mockImplementationOnce(async (_, init) => answer(init, fields))
  await expect(client.knowledgeMcp(read, { page: page.id })).rejects.toMatchObject({ code: 'invalid-response', reason: undefined })
  expect(fetcher).toHaveBeenCalledTimes(1)
})

it.each([
  ['rate_limited', 'rate-limited'], ['not_found', 'not-found'], ['knowledge_changed', 'conflict'],
  ['skill_release_changed', 'conflict'], ['skill_release_unavailable', 'conflict'], ['forbidden', 'forbidden'],
  ['identity_unavailable', 'forbidden'], ['skill_unavailable', 'forbidden'], ['unrecognized', 'unavailable'],
] as const)('maps %s without returning diagnostics or retrying', async (source, code) => {
  const { client, fetcher } = await fixture()
  fetcher.mockImplementationOnce(async (_, init) => answer(init, {
    result: { resultType: 'complete', isError: true, structuredContent: { code: source, message: 'private diagnostic' } },
  }))
  await expect(client.knowledgeMcp(search, {})).rejects.toMatchObject({ code, message: `Muse console: ${code}`, reason: undefined })
  expect(fetcher).toHaveBeenCalledTimes(1)
})

it('distinguishes a missing document in the requested release from an ordinary missing page', async () => {
  const { client, fetcher } = await fixture()
  fetcher.mockImplementationOnce(async (_, init) => answer(init, {
    result: { resultType: 'complete', isError: true, structuredContent: { code: 'not_found' } },
  }))
  await expect(client.knowledgeMcp(read, { page: page.id, expected_release: 'e'.repeat(64) }))
    .rejects.toMatchObject({ code: 'not-found', reason: 'knowledge_task_document' })
  expect(fetcher).toHaveBeenCalledTimes(1)
})

it.each([
  [200, 'invalid-response'], [302, 'unavailable'], [401, 'sign-in-required'], [403, 'forbidden'],
  [404, 'not-found'], [429, 'rate-limited'], [503, 'unavailable'],
] as const)('does not retry a POST after an unmarked response or HTTP failure (%i)', async (status, code) => {
  const { client, fetcher } = await fixture()
  fetcher.mockImplementationOnce(async (_, init) => {
    const response = answer(init)
    return new Response(response.body, { status, headers: status === 200 ? { 'content-type': 'application/json' } : marker })
  })
  await expect(client.knowledgeMcp(read, { page: page.id })).rejects.toMatchObject({ code })
  expect(fetcher).toHaveBeenCalledTimes(1)
})

it('does not reuse the old binding after signing back in as the same person with the same cookie', async () => {
  const { root, client, caller, sessionFile, fetcher } = await fixture()
  expect(client.sameLogin(await root.forDesktop(caller.signal))).toBe(true)
  await writeMuseSession(sessionFile, login)
  expect(client.sameLogin(await root.forDesktop(caller.signal))).toBe(false)
  await expect(client.knowledgeMcp(search, {})).rejects.toMatchObject({ code: 'sign-in-required', reason: 'login_changed' })
  await expect(client.revalidateKnowledgeMember()).rejects.toMatchObject({ code: 'sign-in-required', reason: 'login_changed' })
  expect(fetcher).not.toHaveBeenCalled()
})

function invoke(client: MuseConsoleClient, method: string) {
  if (method === 'HEAD') return client.hasDesktopKnowledge()
  if (method === 'membership') return client.revalidateKnowledgeMember()
  return client.knowledgeMcp(read, { page: page.id })
}

it.each(['HEAD', 'membership', 'POST'])('discards a %s response if the saved login changes during the request', async (method) => {
  const { client, fetcher, sessionFile } = await fixture()
  fetcher.mockImplementationOnce(async (_, init) => {
    if (method === 'HEAD') {
      await rm(sessionFile)
      return new Response(null, { status: 404 })
    }
    await writeMuseSession(sessionFile, { ...login, username: 'bob', cookie: `__Host-muse=${'B'.repeat(43)}` })
    if (method === 'membership') return new Response(null, { status: 204, headers: marker })
    return answer(init)
  })
  const pending = invoke(client, method)
  await expect(pending).rejects.toMatchObject({ code: 'sign-in-required', reason: 'login_changed' })
  expect(fetcher).toHaveBeenCalledTimes(1)
})

it.each(['HEAD', 'membership', 'POST'])('preserves caller cancellation during %s even when the transport fails', async (method) => {
  const { client, caller, fetcher } = await fixture()
  const reason = new Error('turn cancelled')
  fetcher.mockImplementationOnce(async () => {
    caller.abort(reason)
    throw new Error('transport interrupted')
  })
  const pending = invoke(client, method)
  await expect(pending).rejects.toBe(reason)
  expect(fetcher.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
})

it.each(['loginChanged', 'dispose'] as const)('revokes a pending read on %s', async (revoke) => {
  const { root, client, fetcher } = await fixture()
  const entered = Promise.withResolvers<AbortSignal>()
  fetcher.mockImplementationOnce(async (_, init) => {
    const signal = init?.signal
    if (!signal) throw new Error('Expected a cancellation signal')
    entered.resolve(signal)
    return new Promise<Response>((_resolve, reject) => {
      signal.addEventListener('abort', () => { reject(new Error('interrupted')) }, { once: true })
    })
  })
  const pending = client.knowledgeMcp(search, {})
  const signal = await entered.promise
  root[revoke]()
  expect(signal.aborted).toBe(true)
  await expect(pending).rejects.toBe(client.signal.reason)
  expect(fetcher).toHaveBeenCalledTimes(1)
})

it.each(['HEAD', 'membership', 'POST'])('distinguishes a %s transport failure from its deadline', async (method) => {
  const { client, fetcher } = await fixture()
  fetcher.mockRejectedValueOnce(new Error('transport failed'))
  await expect(invoke(client, method)).rejects.toMatchObject({ code: 'unavailable' })
  const deadline = new AbortController()
  vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(deadline.signal)
  fetcher.mockImplementationOnce(async () => {
    deadline.abort()
    throw new Error('transport interrupted')
  })
  await expect(invoke(client, method)).rejects.toMatchObject({ code: 'timeout' })
  expect(fetcher.mock.calls[1]?.[1]?.signal?.aborted).toBe(true)
  expect(fetcher).toHaveBeenCalledTimes(2)
})

it('reports a deadline while reading a successful response body as a timeout', async () => {
  const { client, fetcher } = await fixture()
  const deadline = new AbortController()
  vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(deadline.signal)
  fetcher.mockImplementationOnce(async () => new Response(new ReadableStream<Uint8Array>({
    pull(controller) {
      deadline.abort()
      controller.error(new Error('response interrupted'))
    },
  }), { headers: { ...marker, 'content-type': 'application/json' } }))
  await expect(client.knowledgeMcp(search, {})).rejects.toMatchObject({ code: 'timeout' })
  expect(fetcher).toHaveBeenCalledTimes(1)
})
