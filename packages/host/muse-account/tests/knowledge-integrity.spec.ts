/** Desktop transport faults must not publish a partial skill or follow a stale attachment cursor. */
import { createHash } from 'node:crypto'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { TOOL_BODY_META_KEY } from '@deepseek-ai/dsh-tools/pipeline'
import { expect, it, onTestFinished, vi } from 'vitest'
import { MuseConsoleClient } from '../src/console.ts'
import { DesktopKnowledge, taskId, type CompanyLink } from '../src/knowledge-desktop.ts'
import { KNOWLEDGE_TOOL, mountMuseKnowledgeTool } from '../src/knowledge-tool.ts'

const source = 'company-methods'
const release = 'a'.repeat(64)
const task = '1'.repeat(64)
const text = '第一🌕第二'
const split = 4
const sha = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex')
const path = 'methods/sample/references/guide.md'
const link = { target: 'references/guide.md', id: 'doc-' + Buffer.from(source + ':' + path).toString('base64url'),
  source, path, sha256: sha('---\nprivacy: company\n---\n' + text) }

// Calculate the wire proofs from the fixture's published text independently of the Host.
function slice(from: number, more: number | null, linkedDocs: CompanyLink[] = [], body = text.slice(from, more ?? text.length)) {
  const refs = linkedDocs.map(item => [item.target, item.id, item.source, item.path, item.sha256])
  const segmentSha256 = sha(JSON.stringify([link.id, link.sha256, release, from, more, body, refs]))
  return { audience: 'company', readOnly: true, ...link, skillRelease: release, taskBound: true, linkedDocs, body,
    bodyChars: text.length, bodySha256: sha(text), from, more, segmentSha256 }
}

function consoleFixture() {
  const client = new MuseConsoleClient({ baseUrl: 'https://unused.invalid', sessionFile: '/unused', consolePath: '/console', requestTimeoutMs: 1000 })
  onTestFinished(() => { client.dispose() })
  vi.spyOn(client, 'forDesktop').mockResolvedValue(client)
  vi.spyOn(client, 'sameLogin').mockImplementation(other => other === client)
  const probe = vi.spyOn(client, 'hasDesktopKnowledge').mockResolvedValue(true)
  const mcp = vi.spyOn(client, 'knowledgeMcp').mockRejectedValue(new Error('Unexpected request'))
  const ability = vi.spyOn(client, 'ability').mockRejectedValue(new Error('Legacy request'))
  return { client, probe, mcp, ability }
}

async function setup() {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await mountAgentLoopTestDependencies(ctx)
  const harness = await mountAgentLoopTestHarness(ctx)
  const agent = await harness.create(SessionId('integrity-reader'))
  const fixture = consoleFixture()
  const boundary: { active: boolean; start: number; from?: { id: string; start: number; providers?: readonly string[] } } = {
    active: true, start: 3,
  }
  const desktop = new DesktopKnowledge(fixture.client, () => boundary)
  mountMuseKnowledgeTool(ctx, fixture.client, desktop)
  const signal = new AbortController().signal
  const open = () => desktop.open(agent, signal)
  const read = (from: number) => desktop.reference(agent, link.id, from, signal)
  let calls = 0
  const invoke = (page: string, from = 0) => executeToolFixture(ctx, { agent, name: KNOWLEDGE_TOOL,
    callId: ToolCallId('attachment-' + String(++calls)), signal, arguments: { do: 'read', page, from } })
  return { ...fixture, desktop, agent, boundary, open, read, invoke }
}

it('checks both the UTF-16 cursor and the complete text after frontmatter removal', () => {
  const { client } = consoleFixture()
  const desktop = new DesktopKnowledge(client, () => ({ start: 0, active: true }))
  const first = slice(0, split, [link])
  expect(desktop.links(first, release, task, 0, '')).toEqual([link])
  const last = slice(split, null)
  expect(desktop.links(last, release, task, split, first.body)).toEqual([])
  expect(() => desktop.links(last, release, task, split, '一二三四')).toThrow()
  expect(() => desktop.links(last, release, task, split, '')).toThrow()
  expect(() => desktop.links(last, release, task, split - 1, first.body.slice(0, -1))).toThrow()
})

it('rejects missing, substituted and truncated pages before handing their references to the loader', () => {
  const { client } = consoleFixture()
  const desktop = new DesktopKnowledge(client, () => ({ start: 0, active: true }))
  const first = slice(0, split, [link])
  const errors = {
    'absent references': { ...first, linkedDocs: undefined },
    'dropped references': { ...first, linkedDocs: [] },
    'changed reference': { ...first, linkedDocs: [{ ...link, target: 'incorrect' }] },
    'foreign reference': slice(0, split, [{ ...link, source: 'other' }]),
    'one altered character': { ...first, body: '第七🌕' },
    'unverified segment': { ...first, segmentSha256: undefined },
    'unverified body': { ...first, bodySha256: undefined },
    'invalid length': { ...first, bodyChars: split },
    'premature end': slice(0, null, [], first.body),
    'skipped page': slice(0, split + 1, [], first.body),
    'stalled cursor': slice(0, 0),
    'split code point': slice(0, split - 1),
    'unbound task': { ...first, taskBound: false },
    'withdrawn release': { ...first, skillRelease: undefined },
    'different release': { ...first, skillRelease: 'f'.repeat(64) },
    'wrong whole body': slice(0, null, [], '第一🌕第七'),
  }
  for (const [fault, page] of Object.entries(errors)) {
    expect(() => desktop.links(page, release, task, 0, ''), fault).toThrow()
  }
})

it('never silently switches to ordinary knowledge after a failed probe or an unbound method lookup', async () => {
  const { boundary, open, probe, read, mcp, ability } = await setup()
  probe.mockResolvedValueOnce(false)
  await expect(open()).rejects.toMatchObject({ code: 'unavailable', reason: 'knowledge_protocol' })
  boundary.active = false
  await expect(read(0)).rejects.toMatchObject({ code: 'conflict', reason: 'knowledge_task_required' })
  expect(probe).toHaveBeenCalledTimes(2)
  expect(mcp).not.toHaveBeenCalled()
  expect(ability).not.toHaveBeenCalled()
})

it('requires the company binding of a carried provider, even if a personal provider is carried too', async () => {
  const { boundary, desktop, agent, open, mcp, ability } = await setup()
  const previous = { id: 'source-session', start: 8 }
  const catalog = { audience: 'company', sources: [{ unavailable: false }], docsNext: null, docs: [],
    taskBound: false, skillRelease: release }
  boundary.from = { ...previous, providers: ['filesystem'] }
  const localKey = desktop.taskOf(agent)
  mcp.mockResolvedValueOnce(catalog)
  await expect(open()).resolves.not.toHaveProperty('resume')
  boundary.from = { ...previous, providers: ['filesystem', 'company-knowledge'] }
  expect(desktop.taskOf(agent)).not.toBe(localKey)
  mcp.mockResolvedValueOnce(catalog)
  await expect(open()).rejects.toMatchObject({ code: 'conflict' })
  expect(mcp).toHaveBeenCalledTimes(2)
  expect(mcp).toHaveBeenLastCalledWith('company_knowledge_search', {
    skills: true, source, task_ref: taskId(previous.id, previous.start), doc_from: 0,
  })
  mcp.mockResolvedValueOnce({ ...catalog, taskBound: true })
  await expect(open()).resolves.toMatchObject({ resume: taskId(previous.id, previous.start), task: taskId(agent.id, boundary.start) })
  boundary.from = { id: agent.id, start: boundary.start, providers: ['company-knowledge'] }
  await expect(open()).rejects.toMatchObject({ code: 'conflict' })
  expect(mcp).toHaveBeenCalledTimes(3)
  expect(ability).not.toHaveBeenCalled()
})

it('verifies a complete attachment in order without caching text or advancing past an invalid segment', async () => {
  const { desktop, agent, open, read, mcp, ability } = await setup()
  const reader = await open()
  desktop.remember(agent, reader, [link], release)
  const first = slice(0, split)
  mcp.mockResolvedValueOnce(first)
  await expect(read(0)).resolves.toMatchObject({ answer: { result: { body: first.body, more: split } } })
  expect(mcp).toHaveBeenCalledWith('company_knowledge_read', {
    page: link.id, expected_sha256: link.sha256, expected_release: release, task_ref: reader.task, from: 0,
  })
  await expect(read(split + 1)).rejects.toMatchObject({ reason: 'knowledge_cursor' })
  expect(mcp).toHaveBeenCalledTimes(1)
  desktop.remember(agent, reader, [link], release)
  const last = slice(split, null)
  for (const fault of [
    { ...last, linkedDocs: undefined }, { ...last, bodySha256: '0'.repeat(64) },
    { ...last, body: '第七' }, slice(split, null, [], '第七'),
  ]) {
    mcp.mockResolvedValueOnce(fault)
    await expect(read(split)).rejects.toMatchObject({ reason: 'knowledge_integrity' })
  }
  mcp.mockResolvedValueOnce(last)
  await expect(read(split)).resolves.toMatchObject({ answer: { result: { body: last.body, more: null } } })
  await expect(read(split)).rejects.toMatchObject({ reason: 'knowledge_cursor' })
  mcp.mockResolvedValueOnce({ ...first, taskBound: false })
  await expect(read(0)).rejects.toMatchObject({ code: 'conflict' })
  expect(mcp).toHaveBeenCalledTimes(7)
  expect(ability).not.toHaveBeenCalled()
})

it('discards an attachment if its task changes before the response arrives', async () => {
  const { desktop, agent, boundary, open, read, mcp, ability } = await setup()
  desktop.remember(agent, await open(), [link], release)
  mcp.mockImplementationOnce(async () => {
    boundary.start++
    return slice(0, null)
  })
  await expect(read(0)).rejects.toMatchObject({ code: 'conflict' })
  await expect(read(0)).rejects.toMatchObject({ code: 'conflict' })
  expect(mcp).toHaveBeenCalledTimes(1)
  expect(ability).not.toHaveBeenCalled()
})

it('preserves only the checked task start and edition on each successful company attachment segment', async () => {
  const { desktop, agent, open, invoke, mcp, boundary } = await setup()
  desktop.remember(agent, await open(), [link], release)
  const marker = { kind: 'company-skill-attachment', release, taskStart: boundary.start }
  for (const page of [slice(0, split), slice(split, null)]) {
    mcp.mockResolvedValueOnce(page)
    const result = await invoke(link.id, page.from)
    expect(result.meta).toEqual({ ...marker, [TOOL_BODY_META_KEY]: marker })
    expect(result.value).toMatchObject({ state: 'done', result: { result: { body: page.body } } })
    expect(JSON.stringify(result.content)).toContain(page.body)
    expect(JSON.stringify(result.content)).not.toContain('company-skill-attachment')
  }
})

it('does not mark an ordinary response, a method body, or a failed attachment as a verified reference', async () => {
  const { desktop, agent, open, invoke, mcp, ability } = await setup()
  const methodPath = 'methods/sample/SKILL.md'
  const method = { ...link, path: methodPath, id: 'doc-' + Buffer.from(source + ':' + methodPath).toString('base64url') }
  desktop.remember(agent, await open(), [link, method], release)
  const page = slice(0, null)
  for (const fault of [
    { ...page, taskBound: false }, { ...page, readOnly: false }, { ...page, body: '错误文字' },
    { ...page, path: undefined }, { ...page, path: methodPath },
  ]) {
    mcp.mockResolvedValueOnce(fault)
    const failed = await invoke(link.id)
    expect(failed.value).toMatchObject({ state: 'failed' })
    expect(failed.meta).toBeUndefined()
  }
  const proof = sha(JSON.stringify([method.id, method.sha256, release, 0, null, text, []]))
  mcp.mockResolvedValueOnce({ ...page, ...method, segmentSha256: proof })
  const body = await invoke(method.id)
  expect(body.value).toMatchObject({ state: 'done' })
  expect(body.meta).toBeUndefined()
  ability.mockResolvedValueOnce({ result: page, attachment: { kind: 'company-skill-attachment', release, taskStart: 3 } })
  const ordinary = await invoke('ordinary')
  expect(ordinary.value).toMatchObject({ state: 'done' })
  expect(ordinary.meta).toBeUndefined()
})
