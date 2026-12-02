/** Exact Session and local file evidence for historical generation reuse. */
import { createHash } from 'node:crypto'
import * as files from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { createToolResultMessage, createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import SessionStore, { SessionId, SessionLogOffset, type Session, type SessionEventMap } from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import { TOOL_BODY_META_KEY } from '@deepseek-ai/dsh-tools/pipeline'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { createHistoricalVideoSourceVerifier } from '../src/prior-video-source.ts'

vi.mock('node:fs/promises', async original => ({ ...await original<typeof import('node:fs/promises')>() }))
afterEach(() => { vi.restoreAllMocks() })

const hash = (value: string | Buffer): string => createHash('sha256').update(value).digest('hex')
const original = 'https://example.invalid/original.mp4'
const identity = { scriptId: 101, episodeId: 21, storyboardId: 201, taskId: 301, subtaskId: 401, firstResultId: 501 }
const originalFact = { ...identity, originalUrlSha256: hash(original) }
const lookup = { method: 'sources', script_id: identity.scriptId, storyboard_id: identity.storyboardId }
const downloadArgs = { method: 'download', media_kind: 'video', media_url: original, resume: true }

async function fixture() {
  const root = await files.mkdtemp(join(tmpdir(), 'muse-historical-source-'))
  onTestFinished(() => files.rm(root, { recursive: true, force: true }))
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjections)
  const available = Promise.withResolvers<Awaited<ReturnType<typeof createHistoricalVideoSourceVerifier>>>()
  await ctx.plugin({ name: 'historical-source-injection', inject: ['sessionProjections'], async apply(scope: Context) {
    available.resolve(await createHistoricalVideoSourceVerifier(scope))
  } }).await()
  const verify = await available.promise
  const projectDir = await files.realpath(root)
  const sourcePath = join(projectDir, 'original.mp4')
  const receiptPath = join(projectDir, 'original-receipt.json')
  const bytes = Buffer.from('000000106674797069736f6d00000000', 'hex')
  const saved = { version: 1, path: sourcePath, source_sha256: hash(original), sha256: `sha256:${hash(bytes)}`,
    kind: 'video', media_type: 'video/mp4', bytes: bytes.length }
  const receipt = { ...saved, download_receipt_path: receiptPath, reused: false }
  await Promise.all([files.writeFile(sourcePath, bytes), files.writeFile(receiptPath, JSON.stringify(saved))])
  const session = ctx.sessions.create()
  let step = 0
  const start = (name: string, args: string | Readonly<Record<string, string | number | boolean>>, owner = session) => {
    const callId = ToolCallId(`source-proof-${String(++step)}`)
    const address = { turn: 1, step }
    owner.append('tool/call', { ...address, callId, name, arguments: typeof args === 'string' ? args : JSON.stringify(args) })
    return (meta?: SessionEventMap['tool/result']['meta'], isError = false) => {
      owner.append('tool/result', { ...address, message: createToolResultMessage({ callId, isError, content: [] }),
        ...(meta === undefined ? {} : { meta }) }, { surfaceOp: 'append' })
    }
  }
  const markSource = () => {
    start('jubian_video', lookup)({ [TOOL_BODY_META_KEY]: { historical_video_sources: [originalFact] } })
  }
  const markDownload = () => {
    start('jubian_media', downloadArgs)({ [TOOL_BODY_META_KEY]: receipt })
  }
  const input = { ...identity, sourcePath, projectDir }
  const check = (signal = new AbortController().signal) => verify(session, input, signal)
  return { ctx, session, verify, start, markSource, markDownload, input, check, saved, receipt, receiptPath, sourcePath }
}

it('accepts only a successful matching read and does not revive an older superseded call', async () => {
  const f = await fixture()
  const nonCanonical = ToolCallId('noncanonical-source')
  // @ts-expect-error A malformed in-memory event can bypass the persisted argument field's string type.
  f.session.append('tool/call', { turn: 1, step: 99, name: 'jubian_video', callId: nonCanonical, arguments: { method: 'tasks' } })
  f.session.append('tool/result', { turn: 1, step: 99, message: createToolResultMessage({ callId: nonCanonical, isError: false, content: [] }),
    meta: { [TOOL_BODY_META_KEY]: { historical_video_sources: [originalFact] } } }, { surfaceOp: 'append' })
  f.start('jubian_video', '{malformed')({ [TOOL_BODY_META_KEY]: { historical_video_sources: [originalFact] } })
  f.start('jubian_video', { method: 'tasks' })({ [TOOL_BODY_META_KEY]: { historical_video_sources: [originalFact] } })
  await expect(f.check()).rejects.toThrow('HISTORICAL_VIDEO_SOURCE_RESULT')
  const download = f.start('jubian_media', downloadArgs)
  const oldest = f.start('jubian_video', lookup)
  const otherCard = f.start('jubian_video', { ...lookup, storyboard_id: lookup.storyboard_id + 1 })
  const newest = f.start('jubian_video', JSON.stringify(lookup))
  oldest({ [TOOL_BODY_META_KEY]: { historical_video_sources: [originalFact] } })
  otherCard({ [TOOL_BODY_META_KEY]: { historical_video_sources: [originalFact] } })
  await expect(f.check()).rejects.toThrow('HISTORICAL_VIDEO_SOURCE_RESULT')
  newest({ [TOOL_BODY_META_KEY]: { historical_video_sources: [originalFact] } })
  download({ [TOOL_BODY_META_KEY]: f.receipt })
  await expect(f.check()).resolves.toMatchObject({ path: f.sourcePath, receiptPath: f.receiptPath })
  const failedRefresh = f.start('jubian_video', lookup)
  failedRefresh({ [TOOL_BODY_META_KEY]: { historical_video_sources: [originalFact] } }, true)
  await expect(f.check()).rejects.toThrow('HISTORICAL_VIDEO_SOURCE_RESULT')
})

it('adopts another registered worker’s original and fresh download only within the same script, workspace and actual bytes', async () => {
  const f = await fixture(), worker = f.ctx.sessions.create(), outside = f.ctx.sessions.create(), signal = new AbortController().signal
  const workspace = { id: 'test-ws', path: f.input.projectDir, sessionIds: [f.session.id, worker.id] }
  f.ctx.provide('workspaceRegistry', { list: () => [workspace], get: () => workspace } as never)
  f.markSource()
  f.markDownload()
  const config = join(f.input.projectDir, 'project_config.json')
  await files.writeFile(config, JSON.stringify({ jubian_script_id: identity.scriptId + 1 }))
  await expect(f.verify(worker, f.input, signal)).rejects.toThrow('HISTORICAL_VIDEO_SOURCE_RESULT')
  await files.writeFile(config, JSON.stringify({ jubian_script_id: identity.scriptId }))
  await expect(f.verify(worker, f.input, signal)).resolves.toMatchObject({ path: f.sourcePath, receiptPath: f.receiptPath })
  await expect(f.verify(outside, f.input, signal)).rejects.toThrow('HISTORICAL_VIDEO_SOURCE_RESULT')
  await files.writeFile(f.sourcePath, 'changed bytes')
  await expect(f.verify(worker, f.input, signal)).rejects.toThrow('HISTORICAL_VIDEO_SOURCE_CHANGED')
})

it('requires unique project membership and agreeing project and receipt identities across native and archived workers', async () => {
  const f = await fixture(), receiver = f.ctx.sessions.create(), second = f.ctx.sessions.create()
  const child = f.ctx.sessions.create(undefined, { meta: { origin: 'subagent', parentSession: receiver.id } })
  const expired = SessionId('expired'), closed = SessionId('closed'), signal = new AbortController().signal
  const root = { id: 'a', path: f.input.projectDir, sessionIds: [expired, child.id, closed, receiver.id, second.id] }
  let ambiguous = false, listed = true, missing = true, stale = false
  f.ctx.provide('workspaceRegistry', { list: () => ambiguous ? [root, root] : [root], get: () => listed ? root : undefined } as never)
  f.ctx.provide('sessionQuery', { async inspectSession(id: string, inspect: (session: Session) => unknown) {
    if (id === expired) throw Object.assign(Error('Archive unavailable'), { code: missing ? 'SESSION_QUERY_SESSION_NOT_FOUND' : 'IO' })
    if (stale) f.start('jubian_video', lookup, receiver)
    return inspect(f.session)
  } } as never)
  const config = join(f.input.projectDir, 'project_config.json')
  const check = () => f.verify(receiver, f.input, signal)
  f.markSource()
  f.markDownload()
  f.start('jubian_media', downloadArgs)({})
  f.session.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [] }), { surfaceOp: 'append' })
  const events = f.session.snapshotEvents()
  const fork = f.ctx.sessions.create(undefined, {
    seed: events, inheritedEventCount: SessionLogOffset(events.length), meta: { isSeeded: true },
  })
  await expect(f.verify(fork, f.input, signal)).rejects.toThrow('HISTORICAL_VIDEO_SOURCE_RESULT')
  await expect(check()).rejects.toThrow('HISTORICAL_VIDEO_SOURCE_RESULT')
  for (const raw of ['{', '{}', '{"script_id":"invalid"}', '{"script_id":101,"jubian_script_id":102}']) {
    await files.writeFile(config, raw)
    await expect(check()).rejects.toThrow('HISTORICAL_VIDEO_SOURCE_RESULT')
  }
  await files.writeFile(config, '\uFEFF{"script_id":"101"}')
  root.path = tmpdir()
  await expect(check()).resolves.toMatchObject({ path: f.sourcePath })
  const foreign = await files.mkdtemp(join(tmpdir(), 'historical-source-other-'))
  onTestFinished(() => files.rm(foreign, { recursive: true, force: true }))
  root.path = foreign
  await expect(check()).rejects.toThrow('HISTORICAL_VIDEO_SOURCE_RESULT')
  root.path = f.input.projectDir
  ambiguous = true
  await expect(check()).rejects.toThrow('HISTORICAL_VIDEO_SOURCE_RESULT')
  ambiguous = false
  listed = false
  await expect(check()).rejects.toThrow('HISTORICAL_VIDEO_SOURCE_RESULT')
  listed = true
  missing = false
  await expect(check()).rejects.toThrow('Archive unavailable')
  missing = true
  await expect(check()).resolves.toMatchObject({ path: f.sourcePath })
  f.start('jubian_video', lookup, second)({ [TOOL_BODY_META_KEY]: { historical_video_sources: [originalFact] } })
  await expect(check()).resolves.toMatchObject({ path: f.sourcePath })
  const other = (overrides: object) => {
    f.start('jubian_media', downloadArgs, second)({ [TOOL_BODY_META_KEY]: { ...f.receipt, ...overrides } })
  }
  other({ bytes: f.receipt.bytes + 1 })
  await expect(check()).rejects.toThrow('HISTORICAL_VIDEO_SOURCE_CHANGED')
  other({ sha256: 'sha256:' + '7'.repeat(64) })
  await expect(check()).rejects.toThrow('HISTORICAL_VIDEO_SOURCE_CHANGED')
  other({})
  await expect(check()).resolves.toMatchObject({ sha256: hash(Buffer.from('000000106674797069736f6d00000000', 'hex')) })
  stale = true
  await expect(check()).rejects.toThrow('HISTORICAL_VIDEO_SOURCE_CHANGED')
})

it.each([
  [{ ...originalFact, scriptId: identity.scriptId + 1 }],
  [{ ...originalFact, storyboardId: identity.storyboardId + 1 }],
  [originalFact, { ...originalFact, episodeId: originalFact.episodeId + 1 }],
  [originalFact, originalFact],
])('rejects contradictory original identity facts from a successful tool call', async (...facts) => {
  const f = await fixture()
  f.start('jubian_video', lookup)({ [TOOL_BODY_META_KEY]: { historical_video_sources: facts } })
  f.markDownload()
  await expect(f.check()).rejects.toThrow('HISTORICAL_VIDEO_SOURCE_RESULT')
})

it('rejects unmatched download arguments, a different URL fingerprint, and invalid Session input', async () => {
  const f = await fixture()
  f.markSource()
  f.start('jubian_media', { ...downloadArgs, resume: false })({ [TOOL_BODY_META_KEY]: f.receipt })
  f.start('jubian_media', { ...downloadArgs, media_url: `${original}?other` })({ [TOOL_BODY_META_KEY]: f.receipt })
  await expect(f.check()).rejects.toThrow('HISTORICAL_VIDEO_SOURCE_DOWNLOAD')
  const signal = new AbortController().signal
  for (const input of [{ ...f.input, sourcePath: 'relative.mp4' }, { ...f.input, projectDir: 'relative' },
    { ...f.input, taskId: 0 }]) {
    await expect(f.verify(f.session, input, signal)).rejects.toThrow('HISTORICAL_VIDEO_SOURCE_SESSION')
  }
  await expect(f.verify(undefined, f.input, signal)).rejects.toThrow('HISTORICAL_VIDEO_SOURCE_SESSION')
  const subagent = f.ctx.sessions.create(undefined, { meta: { origin: 'subagent', parentSession: f.session.id } })
  await expect(f.verify(subagent, f.input, signal)).rejects.toThrow('HISTORICAL_VIDEO_SOURCE_SESSION')
})

it('uses absolute file identity on both Windows and other platforms while keeping the bound URL', async () => {
  const f = await fixture()
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')
  if (descriptor === undefined) throw new Error('Missing platform descriptor')
  f.markSource()
  for (const platform of ['win32', 'linux']) {
    Object.defineProperty(process, 'platform', { ...descriptor, value: platform })
    try {
      f.markDownload()
      await expect(f.check()).resolves.toMatchObject({ path: f.sourcePath, urlSha256: hash(original) })
    } finally { Object.defineProperty(process, 'platform', descriptor) }
  }
})

it('refuses paths outside the project, a bad receipt, and a receipt removed after resolution', async () => {
  const f = await fixture()
  f.markSource()
  f.markDownload()
  const outsideProject = await files.mkdir(join(f.input.projectDir, 'other'), { recursive: true })
  if (outsideProject === undefined) throw new Error('Could not create the fixture project')
  await expect(f.verify(f.session, { ...f.input, projectDir: outsideProject }, new AbortController().signal))
    .rejects.toThrow('HISTORICAL_VIDEO_SOURCE_CHANGED')
  await files.writeFile(f.receiptPath, JSON.stringify({ ...f.saved, source_sha256: 'a'.repeat(64) }))
  await expect(f.check()).rejects.toThrow('HISTORICAL_VIDEO_SOURCE_CHANGED')
  await files.writeFile(f.receiptPath, JSON.stringify(f.saved))
  const lstat = files.lstat
  vi.spyOn(files, 'lstat').mockImplementation((path, options) => path === f.receiptPath
    ? Promise.reject(Object.assign(new Error('Fixture receipt removed'), { code: 'ENOENT' })) : lstat(path, options))
  await expect(f.check()).rejects.toThrow('HISTORICAL_VIDEO_SOURCE_CHANGED')
})

it('rejects a media file whose size already disagrees with its downloaded receipt', async () => {
  const f = await fixture()
  f.markSource()
  f.markDownload()
  await files.truncate(f.sourcePath, f.saved.bytes - 1)
  await expect(f.check()).rejects.toThrow('HISTORICAL_VIDEO_SOURCE_CHANGED')
})

it.each(['open', 'read', 'settle'] as const)('rejects a file version change at %s', async (stage) => {
  const f = await fixture()
  f.markSource()
  f.markDownload()
  const open = files.open
  vi.spyOn(files, 'open').mockImplementation(async (path, flags, mode) => {
    const handle = await open(path, flags, mode)
    if (path !== f.sourcePath) return handle
    const stat = handle.stat.bind(handle)
    const wrapped = vi.spyOn(handle, 'stat')
    if (stage === 'open') wrapped.mockImplementationOnce(async (options) => {
      const snapshot = await stat(options)
      return Object.assign(snapshot, { mtimeMs: Number(snapshot.mtimeMs) + 1 })
    })
    if (stage === 'read') wrapped.mockImplementationOnce(async (options) => {
      const snapshot = await stat(options)
      await files.truncate(f.sourcePath, f.saved.bytes - 1)
      return snapshot
    })
    if (stage === 'settle') wrapped.mockImplementationOnce(stat).mockImplementationOnce(async (options) => {
      const snapshot = await stat(options)
      return Object.assign(snapshot, { ctimeMs: Number(snapshot.ctimeMs) + 1 })
    })
    return handle
  })
  await expect(f.check()).rejects.toThrow('HISTORICAL_VIDEO_SOURCE_CHANGED')
})
