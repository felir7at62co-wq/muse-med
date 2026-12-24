/** Real Loader, local filesystem, attachment storage and FFmpeg over synthetic media only. */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { appendFileSync, copyFileSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, truncateSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { boot } from '@deepseek-ai/dsh-app-boot'
import Sessions, { SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session'
import Tools, { type ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import { TOOL_BODY_META_KEY, ToolExecutionPipeline } from '@deepseek-ai/dsh-tools/pipeline'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import Projections from '@deepseek-ai/dsh-session-projection'
import Query from '@deepseek-ai/dsh-session-query'
import * as JsonlPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import { FsError } from '@deepseek-ai/dsh-fs'
import FileSystem from '@deepseek-ai/dsh-fs-local'
import Attachments from '@deepseek-ai/dsh-attachment-local'
import Subprocess from '@deepseek-ai/dsh-subprocess-local'
import SandboxPolicy from '@deepseek-ai/dsh-sandbox-policy'
import { SandboxProvider, type ConfinedArgv, type SandboxMode, type SandboxPolicy as ExecutionPolicy } from '@deepseek-ai/dsh-sandbox'
import type { FsVersion } from '@deepseek-ai/dsh-fs'
import { createToolResultMessage, createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import SessionVideo, { type Config } from '../src/index.ts'
import type { SessionVideoSourceId } from '../src/types.ts'
import { brandString } from '@deepseek-ai/dsh-brand'
import { digest, sourceStateSchema } from '../src/sources.ts'

const roots: string[] = []
const contexts: Context[] = []
const readReleases: (() => void)[] = []
afterEach(async () => {
  const errors: unknown[] = []
  for (const release of readReleases.splice(0)) { try { release() } catch (error) { errors.push(error) } }
  try { vi.restoreAllMocks() } catch (error) { errors.push(error) }
  try { vi.unstubAllGlobals() } catch (error) { errors.push(error) }
  const disposed = await Promise.allSettled(contexts.splice(0).map(async (ctx) => { await ctx.fiber.dispose() }))
  for (const result of disposed) if (result.status === 'rejected') errors.push(result.reason)
  for (const root of roots.splice(0)) { try { rmSync(root, { recursive: true, force: true }) } catch (error) { errors.push(error) } }
  if (errors.length) throw new AggregateError(errors, 'Session video fixture cleanup failed')
})

async function openFixture(root: string, overrides: Partial<Config> = {}, persistenceRoot?: string, mode: SandboxMode = 'danger-full-access') {
  const routes = new Map<string, { fetch(request: Request): Response | Promise<Response> }>()
  const configPath = join(root, 'cordis.yml')
  writeFileSync(configPath, JSON.stringify([
    { name: 'cordis:sessions' }, { name: 'cordis:projections' }, { name: 'cordis:query' }, { name: 'cordis:prompt' }, { name: 'cordis:tools' },
    ...(persistenceRoot === undefined ? [] : [{ name: 'cordis:history', config: { root: persistenceRoot, compression: 'none' } }]),
    { name: 'cordis:fs', config: { cwd: root } }, { name: 'cordis:attachments', config: { dshHome: root } },
    { name: 'cordis:subprocess' }, { name: 'cordis:policy', config: { mode, workspaceRoot: root } },
    { id: 'video', name: 'cordis:video', config: { analysisWidth: 64, ...overrides } },
  ]))
  const ctx = await boot('dsh', configPath, [], (host) => {
    host.provide('connection', { fetch: { register(route: { path: string; fetch(request: Request): Promise<Response> }) {
      routes.set(route.path, route); return () => routes.delete(route.path)
    } } } as never)
    Object.assign(host.loader.builtins, { sessions: Sessions, projections: Projections, query: Query, fs: FileSystem,
      attachments: Attachments, subprocess: Subprocess, policy: SandboxPolicy, video: SessionVideo,
      tools: Tools, prompt: SystemPrompt, history: JsonlPersistence })
  })
  contexts.push(ctx)
  return { ctx, routes }
}

async function fixture(overrides: Partial<Config> = {}, mode: SandboxMode = 'danger-full-access', includeCwd = true) {
  const root = mkdtempSync(join(tmpdir(), 'session-video-loader-')); roots.push(root)
  const file = join(root, 'three-shots.mp4')
  execFileSync('ffmpeg', ['-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'color=c=black:s=64x64:r=10:d=1',
    '-f', 'lavfi', '-i', 'color=c=white:s=64x64:r=10:d=1', '-f', 'lavfi', '-i', 'color=c=black:s=64x64:r=10:d=1',
    '-filter_complex_threads', '1', '-filter_complex', '[0:v][1:v][2:v]concat=n=3:v=1:a=0', '-c:v', 'libx264', '-threads', '1', '-pix_fmt', 'yuv420p', file])
  const { ctx, routes } = await openFixture(root, overrides, undefined, mode)
  const session = ctx.sessions.create(SessionId('fixture-session'), { meta: includeCwd ? { cwd: root } : {} })
  const signal = new AbortController().signal
  const user = (text: string) => session.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }), { surfaceOp: 'append' })
  const tool = (name: string, args: Record<string, unknown>, value: unknown) => {
    const callId = ToolCallId(`call-${session.seq}`)
    session.append('tool/call', { turn: 1, step: 1, name, callId, arguments: JSON.stringify(args) })
    session.append('tool/result', { turn: 1, step: 1, message: createToolResultMessage({ callId, content: [{ type: 'text', text: JSON.stringify(value) }], isError: false }) }, { surfaceOp: 'append' })
  }
  return { root, file, ctx, session, signal, user, tool, routes }
}

async function localPlayback(overrides: Partial<Config> = {}) {
  const f = await fixture(overrides)
  f.user('@three-shots.mp4')
  const source = (await f.ctx.sessionVideo.list(f.session.id, f.signal)).sources[0]
  const route = f.routes.get('/api/session-video')
  if (!route || !source?.playbackUrl) throw Error('Expected a recorded local playback route')
  return { ...f, source, route, url: new URL(source.playbackUrl, 'http://localhost/') }
}

function expectToolFailure(result: ToolExecutionResult, name: string, code: string, message: string): void {
  expect(result).toMatchObject({ isError: true, error: { info: { name, code } } })
  expect(JSON.stringify(result.content)).toContain(message)
}

/** Hold the return of a real read so cancellation and disposal have an observable boundary. */
function holdPlaybackRead(ctx: Context) {
  const entered = Promise.withResolvers<AbortSignal>(), gate = Promise.withResolvers<undefined>()
  const settled = Promise.withResolvers<undefined>()
  const release = () => { gate.resolve(undefined) }
  readReleases.push(release)
  const read = ctx.fs.readByteRange.bind(ctx.fs)
  void entered.promise.catch(() => {})
  vi.spyOn(ctx.fs, 'readByteRange').mockImplementationOnce(async (...args) => {
    try {
      const bytes = await read(...args), signal = args[2]
      if (!signal) throw Error('Playback read has no owning cancellation signal')
      entered.resolve(signal)
      await gate.promise
      return bytes
    } catch (error) { entered.reject(error); throw error }
    finally { settled.resolve(undefined) }
  })
  return { entered: entered.promise, release, settled: settled.promise }
}

it('detects three shot intervals through the real Loader and preserves original bytes', async () => {
  const f = await fixture()
  f.user('@three-shots.mp4')
  const before = readFileSync(f.file)
  const inventory = await f.ctx.sessionVideo.list(f.session.id, f.signal)
  expect(inventory.complete).toBe(true)
  expect(inventory.sources).toHaveLength(1)
  const source = inventory.sources[0]!
  expect(source.status).toBe('local')
  const spawn = vi.spyOn(f.ctx.subprocess, 'spawn')
  const result = await f.ctx.sessionVideo.detect(f.session.id, source.id, source.version!, f.signal)
  expect(result.state).toBe('ready')
  expect(result.shots.map(shot => [shot.startSeconds, shot.endSeconds])).toEqual([[0, 1], [1, 2], [2, 3]])
  expect(spawn).toHaveBeenCalledTimes(2)
  expect(await f.ctx.sessionVideo.detect(f.session.id, source.id, source.version!, f.signal)).toEqual(result)
  expect(spawn).toHaveBeenCalledTimes(2)
  expect(readFileSync(f.file)).toEqual(before)
  const route = f.routes.get('/api/session-video')!
  const response = await route.fetch(new Request(`http://localhost/${source.playbackUrl}`, { headers: { range: 'bytes=0-15' } }))
  expect(response.status).toBe(206)
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array(before.subarray(0, 16)))
  const fiber = [...f.ctx.loader.entries()].find(entry => entry.options.id === 'video')?.fiber
  await fiber?.dispose()
  expect(f.routes.size).toBe(0)
})

it('binds observed authored-shot timing to exact bytes and drops it when the source changes', async () => {
  const f = await fixture(), evidence = join(f.root, 'production.json')
  f.user('@three-shots.mp4'); writeFileSync(evidence, JSON.stringify({ episode: 46, shots: [10, 11, 12] }))
  const source = (await f.ctx.sessionVideo.list(f.session.id, f.signal)).sources[0]!
  const args = { method: 'bind', source_id: source.id, source_version: source.version,
    sha256: createHash('sha256').update(readFileSync(f.file)).digest('hex'), evidence_paths: [evidence],
    production: { scriptId: 4660, episodeNumber: 46, packageIndex: 3, shotNumbers: [10, 11, 12],
      shotRanges: [{ shotNumber: 12, startSeconds: 1, endSeconds: 2 }] } }
  const run = (arguments_: Record<string, unknown>) => executeToolFixture(f.ctx, {
    callId: ToolCallId('bind-fixture'), name: 'muse_video', arguments: arguments_, signal: f.signal,
    agent: { id: f.session.id, session: f.session } as never,
  })
  expectToolFailure(await run({ ...args, sha256: '0'.repeat(64) }), 'SessionVideoError',
    'SESSION_VIDEO_HASH_MISMATCH', 'SHA-256 does not match')
  const invalidRange = { ...args.production, shotRanges: [{ shotNumber: 12, startSeconds: 1, endSeconds: 4 }] }
  expectToolFailure(await run({ ...args, production: invalidRange }), 'ToolArgsError', 'INVALID_ARGS', 'Observed shot intervals')
  const result = await run(args)
  expect(result.isError, JSON.stringify(result.content)).toBe(false)
  if (typeof result.value !== 'string') throw Error('Missing binding result')
  f.tool('muse_video', args, JSON.parse(result.value))
  expect((await f.ctx.sessionVideo.list(f.session.id, f.signal)).sources[0]?.production).toEqual(args.production)
  appendFileSync(f.file, 'new-version')
  expect((await f.ctx.sessionVideo.list(f.session.id, f.signal)).sources[0]?.production).toBeUndefined()
})

it('returns only selected-interval images and rejects a wider review or a complete-video scan', async () => {
  const f = await fixture({ reviewFrames: 2 }); f.user('@three-shots.mp4')
  const source = (await f.ctx.sessionVideo.list(f.session.id, f.signal)).sources[0]!
  const owner = { id: f.session.id, session: f.session } as never
  f.user(`<muse-video-selection>${JSON.stringify([{ source_id: source.id, source_version: source.version,
    start_seconds: 1, end_seconds: 2 }])}</muse-video-selection>\n<!-- muse-video-review: use the bounded review -->`)
  const run = (name: string, args: Record<string, unknown>) => executeToolFixture(f.ctx, {
    callId: ToolCallId('review-fixture'), name, arguments: args, signal: f.signal, agent: owner,
  })
  const args = { method: 'review', source_id: source.id, source_version: source.version, start_seconds: 1, end_seconds: 2 }
  const wider = await run('muse_video', { ...args, start_seconds: 0 })
  expectToolFailure(wider, 'SessionVideoError', 'SESSION_VIDEO_REVIEW_SCOPE_DENIED', 'Review exceeds')
  const result = await run('muse_video', args)
  expect(result.isError, JSON.stringify(result.content)).toBe(false)
  expect(result.content.filter(block => block.type === 'image')).toHaveLength(2)
  if (typeof result.value !== 'string') throw Error('Missing review result')
  expect(JSON.parse(result.value)).toMatchObject({
    interval: { start_seconds: 1, end_seconds: 2 },
    frames: [{ requested_seconds: 1.25 }, { requested_seconds: 1.75 }],
    production: null,
    references: { screenplay: { status: 'unavailable' }, character_bindings: { status: 'unavailable' } },
    dialogue: { status: 'no_audio_track' },
    media: { width: 64, height: 64, average_fps: 10 },
  })
  f.ctx.tools.register({ name: 'video_inspect', description: 'Forbidden scan fixture', parameters: {},
    output: { schema: { type: 'string' }, render: () => [] }, execute: async () => { throw Error('scan reached its body') } })
  const scan = await run('video_inspect', {})
  expectToolFailure(scan, 'SessionVideoError', 'SESSION_VIDEO_REVIEW_SCOPE_DENIED', 'Use muse_video review')
  f.ctx.tools.register({ name: 'pwsh', description: 'Forbidden script fixture', parameters: {},
    output: { schema: { type: 'string' }, render: () => [] }, execute: async () => { throw Error('script reached its body') } })
  expectToolFailure(await run('pwsh', {}), 'SessionVideoError', 'SESSION_VIDEO_REVIEW_SCOPE_DENIED', 'Use muse_video review')
  f.tool('muse_video', { method: 'bind' }, { binding: { key: `${source.eventSeq}:0`, sourceVersion: source.version,
    production: { scriptId: 4660, episodeId: 460, storyboardId: 51 } } })
  f.ctx.tools.register({ name: 'jubian_storyboard', description: 'Storyboard read fixture', parameters: {},
    output: { schema: { type: 'string' }, render: () => [] }, execute: async () => 'saved card' })
  expectToolFailure(await run('jubian_storyboard', { method: 'get', storyboard_id: 52 }),
    'SessionVideoError', 'SESSION_VIDEO_REVIEW_SCOPE_DENIED', 'Use muse_video review')
  expectToolFailure(await run('jubian_storyboard', { method: 'save', storyboard_id: 51 }),
    'SessionVideoError', 'SESSION_VIDEO_REVIEW_SCOPE_DENIED', 'Use muse_video review')
  for (const target of [
    { source_id: 'other-video', source_version: source.version },
    { source_id: source.id, source_version: 'previous-version' },
  ]) {
    f.user(`<muse-video-selection>${JSON.stringify([{ ...target, start_seconds: 1, end_seconds: 2 }])}</muse-video-selection>\n<!-- muse-video-review: use the bounded review -->`)
    expectToolFailure(await run('jubian_storyboard', { method: 'get', storyboard_id: 51 }),
      'SessionVideoError', 'SESSION_VIDEO_REVIEW_SCOPE_DENIED', 'Use muse_video review')
  }
  f.user(`<muse-video-selection>${JSON.stringify([{ source_id: source.id, source_version: source.version,
    start_seconds: 1, end_seconds: 2 }])}</muse-video-selection>\n<!-- muse-video-review: use the bounded review -->`)
  expect(await run('jubian_storyboard', { method: 'get', storyboard_id: 51 })).toMatchObject({ isError: false, value: 'saved card' })
  f.user('<!-- muse-video-review: missing selection -->')
  expectToolFailure(await run('muse_video', args), 'SessionVideoError', 'SESSION_VIDEO_REVIEW_SCOPE_DENIED', 'requires a current user selection')
  expectToolFailure(await run('pwsh', {}), 'SessionVideoError', 'SESSION_VIDEO_REVIEW_SCOPE_DENIED', 'Use muse_video review')
  f.user('Now make the requested local edit.')
  expect(JSON.stringify((await run('pwsh', {})).content)).toContain('script reached its body')
  const fiber = [...f.ctx.loader.entries()].find(entry => entry.options.id === 'video')?.fiber
  await fiber?.dispose()
  expect(f.ctx.tools.get('muse_video')).toBeUndefined()
})

it('returns only overlapping authored shots and distinguishes an audio track from transcript evidence', async () => {
  const f = await fixture({ reviewFrames: 2 })
  const audio = join(f.root, 'with-audio.mp4')
  execFileSync('ffmpeg', ['-v', 'error', '-nostdin', '-i', f.file, '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=16000:duration=3',
    '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac', '-threads', '1', audio])
  f.tool('jubian_media', { method: 'download', media_kind: 'video', task_id: 17, subtask_id: 170 }, { path: audio })
  const source = (await f.ctx.sessionVideo.list(f.session.id, f.signal)).sources[0]!
  const shotRanges = [{ shotNumber: 10, startSeconds: 0, endSeconds: 1 }, { shotNumber: 11, startSeconds: 1, endSeconds: 2 }]
  const production = { scriptId: 4660, episodeId: 460, storyboardId: 51, shotNumbers: [10, 11] }
  const bind = (value: typeof production & { shotRanges?: typeof shotRanges }) => {
    f.tool('muse_video', { method: 'bind' }, { binding: { key: `${source.eventSeq}:0`, sourceVersion: source.version, production: value } })
  }
  bind({ ...production, shotRanges })
  const review = async (args: Record<string, number>) => {
    const result = await executeToolFixture(f.ctx, { callId: ToolCallId('review-authored-ranges'), name: 'muse_video',
      arguments: { method: 'review', source_id: source.id, source_version: source.version, ...args }, signal: f.signal,
      agent: { id: f.session.id, session: f.session } as never })
    expect(result.isError, JSON.stringify(result.content)).toBe(false)
    if (typeof result.value !== 'string') throw Error('Missing review result')
    const reviewed: unknown = JSON.parse(result.value)
    return reviewed
  }
  expect(await review({ start_seconds: 1, end_seconds: 2 })).toMatchObject({
    production: { ...production, shotNumbers: [11], shotRanges: [shotRanges[1]] }, dialogue: { status: 'unavailable' },
  })
  bind(production)
  expect(await review({ start_seconds: 0, end_seconds: 3 })).toMatchObject({ production: { ...production, shotRanges: [] } })
})

it('classifies inventory as parallel and reports missing ownership, arguments, evidence and source versions', async () => {
  const f = await fixture({}, 'danger-full-access', false)
  const owner = { id: f.session.id, session: f.session } as never
  const input = { callId: ToolCallId('video-validation'), name: 'muse_video', signal: f.signal, agent: owner }
  const run = (args: Record<string, unknown>) => executeToolFixture(f.ctx, { ...input, arguments: args })
  const pipeline = new ToolExecutionPipeline(f.ctx)
  expect(pipeline.executionMode({ ...input, arguments: { method: 'list' } })).toEqual({ kind: 'parallel' })
  expect(pipeline.executionMode({ ...input, arguments: { method: 'review' } })).toEqual({ kind: 'exclusive' })
  const anonymous = { callId: input.callId, name: input.name, signal: input.signal, arguments: { method: 'list' } }
  expectToolFailure(await executeToolFixture(f.ctx, anonymous), 'ToolContextUnavailableError',
    'TOOL_CONTEXT_UNAVAILABLE', 'initiating conversation')
  expect((await run({ method: 'list' })).isError).toBe(false)
  expectToolFailure(await run({ method: 'bind' }), 'ToolArgsError', 'INVALID_ARGS', 'source_id and source_version')
  f.user('@three-shots.mp4')
  const source = (await f.ctx.sessionVideo.list(f.session.id, f.signal)).sources[0]!
  const args = { method: 'bind', source_id: source.id, source_version: source.version }
  expectToolFailure(await run({ ...args, source_version: 'old' }), 'SessionVideoError',
    'SESSION_VIDEO_SOURCE_UNAVAILABLE', 'changed or is unavailable')
  expectToolFailure(await run(args), 'ToolArgsError', 'INVALID_ARGS', 'requires production')
  const evidence = join(f.root, 'production.json'); writeFileSync(evidence, '{}')
  const binding = { ...args, sha256: createHash('sha256').update(readFileSync(f.file)).digest('hex'),
    production: { scriptId: 10 }, evidence_paths: [evidence] }
  expect((await run(binding)).isError).toBe(false)
  expectToolFailure(await run({ ...binding, evidence_paths: [f.root] }), 'SessionVideoError',
    'SESSION_VIDEO_EVIDENCE_UNAVAILABLE', 'evidence is unavailable')
  const stat = f.ctx.fs.stat.bind(f.ctx.fs)
  vi.spyOn(f.ctx.fs, 'stat').mockImplementation(async (target, signal) => {
    const info = await stat(target, signal)
    if (target.displayPath === evidence) appendFileSync(f.file, 'changed')
    return info
  })
  expectToolFailure(await run(binding), 'SessionVideoError', 'SESSION_VIDEO_SOURCE_CHANGED', 'changed during binding')
})

it('bounds observed production fields before persisting a binding', async () => {
  const f = await fixture({ maxShots: 1, maxResultBytes: 1024 }); f.user('@three-shots.mp4')
  const source = (await f.ctx.sessionVideo.list(f.session.id, f.signal)).sources[0]!
  const evidence = join(f.root, 'production.json'); writeFileSync(evidence, '{}')
  const args = { method: 'bind', source_id: source.id, source_version: source.version,
    sha256: createHash('sha256').update(readFileSync(f.file)).digest('hex'), evidence_paths: [evidence] }
  const range = { shotNumber: 1, startSeconds: 0, endSeconds: 1 }
  for (const production of [
    { scriptId: 10, shotNumbers: [1, 2] },
    { scriptId: 10, shotRanges: [range] },
    { scriptId: 10, shotNumbers: [1], shotRanges: [range, range] },
  ]) {
    const result = await executeToolFixture(f.ctx, { callId: ToolCallId('bounded-bind'), name: 'muse_video',
      arguments: { ...args, production }, signal: f.signal, agent: { id: f.session.id, session: f.session } as never })
    expectToolFailure(result, 'ToolArgsError', 'INVALID_ARGS', 'Observed shot intervals')
  }
})

it('reports additional model-argument constraints with the standard argument error identity', async () => {
  const f = await fixture()
  const result = await executeToolFixture(f.ctx, { callId: ToolCallId('video-extra-validation'), name: 'muse_video',
    arguments: { method: 'bind', sha256: 'not-a-sha256', production: { scriptId: 10,
      shotRanges: [{ shotNumber: 1, startSeconds: 2, endSeconds: 1 }] } }, signal: f.signal,
    agent: { id: f.session.id, session: f.session } as never })
  expectToolFailure(result, 'ToolArgsError', 'INVALID_ARGS', 'sha256:')
  expect(JSON.stringify(result.content)).toContain('production.shotRanges.0:')
})

it.each([
  { name: 'invalid probe JSON', script: 'process.stdout.write("not-json")' },
  { name: 'invalid probe dimensions', script: 'process.stdout.write(JSON.stringify({streams:[],format:{duration:3}}))' },
  { name: 'nonzero process exit', script: 'process.stderr.write("probe refused input");process.exitCode=7' },
  { name: 'excessive process output', script: 'process.stdout.write("x".repeat(2048))' },
])('classifies $name from the real subprocess path as a failed video operation', async ({ script }) => {
  const f = await fixture({ maxOutputBytes: 1024 }); f.user('@three-shots.mp4')
  const source = (await f.ctx.sessionVideo.list(f.session.id, f.signal)).sources[0]!
  const spawn = f.ctx.subprocess.spawn.bind(f.ctx.subprocess)
  vi.spyOn(f.ctx.subprocess, 'spawn').mockImplementationOnce(spec => spawn({ ...spec, argv: [process.execPath, '-e', script] }))
  const result = await executeToolFixture(f.ctx, { callId: ToolCallId('video-media-failure'), name: 'muse_video',
    arguments: { method: 'review', source_id: source.id, source_version: source.version }, signal: f.signal,
    agent: { id: f.session.id, session: f.session } as never })
  expectToolFailure(result, 'SessionVideoError', 'SESSION_VIDEO_OPERATION_FAILED', 'Video operation failed:')
  expect(JSON.stringify(result.content)).toContain('Check the source and media tools before retrying.')
})

it('preserves typed dependency failures and wraps foreign failures with their original cause', async () => {
  const f = await fixture(); f.user('@three-shots.mp4')
  const source = (await f.ctx.sessionVideo.list(f.session.id, f.signal)).sources[0]!
  const args = { method: 'bind', source_id: source.id, source_version: source.version, production: { scriptId: 10 },
    sha256: createHash('sha256').update(readFileSync(f.file)).digest('hex'), evidence_paths: [f.file] }
  const definition = f.ctx.tools.get('muse_video')
  if (definition === undefined) throw Error('Video tool is unavailable')
  const execute = definition.execute.bind(definition)
  let thrown: unknown
  vi.spyOn(definition, 'execute').mockImplementation(async (args, exec) => {
    try { return await execute(args, exec) } catch (error: unknown) { thrown = error; throw error }
  })
  const read = vi.spyOn(f.ctx.fs, 'readBytes')
  const typed = new FsError('Video bytes are not readable', 'FS_PERMISSION_DENIED')
  for (const failure of [typed, new Error('Foreign storage failure'), 'Foreign storage refusal']) {
    read.mockRejectedValueOnce(failure)
    const result = await executeToolFixture(f.ctx, { callId: ToolCallId('video-storage-failure'), name: 'muse_video', arguments: args,
      signal: f.signal, agent: { id: f.session.id, session: f.session } as never })
    if (failure === typed) {
      expectToolFailure(result, 'FsError', 'FS_PERMISSION_DENIED', typed.message)
      expect(thrown).toBe(typed)
    } else {
      expectToolFailure(result, 'SessionVideoError', 'SESSION_VIDEO_OPERATION_FAILED', 'Foreign storage')
      expect(thrown).toMatchObject({ name: 'SessionVideoError', cause: failure })
    }
  }
})

it.each(['signal-reason', 'abort-error', 'independent-refusal'] as const)
('distinguishes %s from other failures after caller cancellation', async (kind) => {
  const f = await fixture(); f.user('@three-shots.mp4')
  const source = (await f.ctx.sessionVideo.list(f.session.id, f.signal)).sources[0]!
  const controller = new AbortController(), reason = new Error('Caller cancelled this video operation')
  const entered = Promise.withResolvers<undefined>(), release = Promise.withResolvers<undefined>()
  readReleases.push(() => { release.resolve(undefined) })
  vi.spyOn(f.ctx.subprocess, 'resolveExecutable').mockImplementationOnce(async () => {
    entered.resolve(undefined); await release.promise
    throw kind === 'signal-reason' ? reason : kind === 'abort-error'
      ? new DOMException('Video operation aborted', 'AbortError') : 'Independent processor refusal'
  })
  const pending = executeToolFixture(f.ctx, { callId: ToolCallId('video-tool-cancellation'), name: 'muse_video',
    arguments: { method: 'review', source_id: source.id, source_version: source.version }, signal: controller.signal,
    agent: { id: f.session.id, session: f.session } as never })
  try { await entered.promise; controller.abort(reason) } finally { release.resolve(undefined) }
  if (kind === 'independent-refusal') {
    expectToolFailure(await pending, 'SessionVideoError', 'SESSION_VIDEO_OPERATION_FAILED', 'Independent processor refusal')
  } else {
    expectToolFailure(await pending, 'AbortError', 'ABORTED', kind === 'signal-reason' ? reason.message : 'Video operation aborted')
  }
})

it('keeps an independent process-cleanup failure routable after the caller cancels', async () => {
  const f = await fixture(); f.user('@three-shots.mp4')
  const source = (await f.ctx.sessionVideo.list(f.session.id, f.signal)).sources[0]!
  const controller = new AbortController(), entered = Promise.withResolvers<undefined>(), release = Promise.withResolvers<undefined>()
  readReleases.push(() => { release.resolve(undefined) })
  const cleanup = new Error('Video process cleanup failed'), spawn = f.ctx.subprocess.spawn.bind(f.ctx.subprocess)
  vi.spyOn(f.ctx.subprocess, 'spawn').mockImplementationOnce((spec) => {
    const child = spawn(spec), waitForExit = child.waitForExit.bind(child)
    vi.spyOn(child, 'waitForExit').mockImplementation(async () => {
      await waitForExit(); entered.resolve(undefined); await release.promise
      throw cleanup
    })
    return child
  })
  const pending = executeToolFixture(f.ctx, { callId: ToolCallId('video-tool-cleanup-failure'), name: 'muse_video',
    arguments: { method: 'review', source_id: source.id, source_version: source.version }, signal: controller.signal,
    agent: { id: f.session.id, session: f.session } as never })
  try { await entered.promise; controller.abort(new Error('Caller cancelled')) } finally { release.resolve(undefined) }
  expectToolFailure(await pending, 'SessionVideoError', 'SESSION_VIDEO_OPERATION_FAILED', cleanup.message)
})

it('gives a sampled issue time and exact whole-video scope for advice cards', async () => {
  const f = await fixture({ reviewFrames: 2 })
  f.session.append('deliverables/presented', { turn: 1, callId: ToolCallId('presented-review'), files: [{ path: f.file }] })
  const source = (await f.ctx.sessionVideo.list(f.session.id, f.signal)).sources[0]!
  if (source.version === null) throw Error('Presented review video has no version')
  const owner = { id: f.session.id, session: f.session } as never
  const run = (args: Record<string, unknown>) => executeToolFixture(f.ctx, { callId: ToolCallId('whole-review'),
    name: 'muse_video', arguments: { method: 'review', source_id: source.id, source_version: source.version, ...args }, signal: f.signal, agent: owner })
  const reviewLink = `dsh-resource://session-video/session/${encodeURIComponent(f.session.id)}?${new URLSearchParams({
    source: source.id, version: source.version,
  })}`
  f.user(`<muse-video-selection>${JSON.stringify([{ source_id: source.id, source_version: source.version,
    review_link: reviewLink }])}</muse-video-selection>`)
  const whole = await run({})
  expect(whole.isError).toBe(false)
  if (typeof whole.value !== 'string') throw Error('Missing whole-video review result')
  const wholeReview: unknown = JSON.parse(whole.value)
  expect(wholeReview).toMatchObject({ review_link: reviewLink, frames: [{ requested_seconds: 0.75 }, { requested_seconds: 2.25 }] })
  expect(wholeReview).toHaveProperty('notice',
    expect.stringContaining(`[Shot advice](<${reviewLink}&at=SECONDS&problem=TEXT&basis=TEXT&suggestion=TEXT>)`))
  expect(whole.value).toContain('Set at to the relevant sampled requested_seconds.')
  expect(whole.value).toContain('This review is read-only. Wait for a separate user edit or generation request.')
  const trailing = await run({ start_seconds: 2.8, end_seconds: 3 })
  expect(trailing.isError).toBe(false)
  expect(trailing.content.filter(item => item.type === 'image')).toHaveLength(1)
  if (typeof trailing.value !== 'string') throw Error('Missing trailing-frame review result')
  const description: unknown = JSON.parse(trailing.value)
  expect(description).toMatchObject({ unavailable_seconds: [expect.any(Number)] })
  expectToolFailure(await run({ start_seconds: 2.99, end_seconds: 3 }), 'SessionVideoError',
    'SESSION_VIDEO_NO_DECODABLE_FRAME', 'no decodable frame')
  expectToolFailure(await run({ start_seconds: 2, end_seconds: 1 }), 'ToolArgsError', 'INVALID_ARGS', 'Review interval is invalid')
  f.user('A separate request without a selected interval.')
  expectToolFailure(await run({ end_seconds: 4 }), 'ToolArgsError', 'INVALID_ARGS', 'Review interval is invalid')
})

it('refuses oversized review images and concurrent work, and discards images from a changed source', async () => {
  const limited = await fixture({ maxSourcePixels: 1 }); limited.user('@three-shots.mp4')
  const tooLarge = (await limited.ctx.sessionVideo.list(limited.session.id, limited.signal)).sources[0]!
  const invalid = await executeToolFixture(limited.ctx, { callId: ToolCallId('oversized-review'), name: 'muse_video',
    arguments: { method: 'review', source_id: tooLarge.id, source_version: tooLarge.version }, signal: limited.signal,
    agent: { id: limited.session.id, session: limited.session } as never })
  expectToolFailure(invalid, 'SessionVideoError', 'SESSION_VIDEO_LIMIT_REACHED', 'dimensions exceed')
  const f = await fixture({ reviewFrames: 2, maxConcurrent: 1 }); f.user('@three-shots.mp4')
  const source = (await f.ctx.sessionVideo.list(f.session.id, f.signal)).sources[0]!
  const run = () => executeToolFixture(f.ctx, { callId: ToolCallId('changing-review'), name: 'muse_video',
    arguments: { method: 'review', source_id: source.id, source_version: source.version }, signal: f.signal,
    agent: { id: f.session.id, session: f.session } as never })
  const entered = Promise.withResolvers<undefined>(), release = Promise.withResolvers<undefined>()
  const save = f.ctx.attachments.saveImage.bind(f.ctx.attachments)
  vi.spyOn(f.ctx.attachments, 'saveImage').mockImplementation(async (input) => {
    entered.resolve(undefined); await release.promise
    const image = await save(input); appendFileSync(f.file, 'changed'); return image
  })
  const pending = run()
  try {
    await entered.promise
    expectToolFailure(await run(), 'SessionVideoError', 'SESSION_VIDEO_BUSY', 'processing is busy')
  } finally { release.resolve(undefined); await pending }
  expectToolFailure(await pending, 'SessionVideoError', 'SESSION_VIDEO_SOURCE_CHANGED', 'changed during review')
})

it.each(['read-only', 'workspace-write', 'danger-full-access'] as const)
('keeps first detection and playback on the inventoried version under %s', async (mode) => {
  const f = await fixture({ reviewFrames: 2 }, mode)
  f.user('@three-shots.mp4')
  let workspaceGrant = false
  const policies: ExecutionPolicy[] = []
  const stat = f.ctx.fs.stat.bind(f.ctx.fs)
  vi.spyOn(f.ctx.fs, 'stat').mockImplementation(async (...args) => {
    const info = await stat(...args)
    // Windows workspace-write ACL materialization changes metadata even when video bytes are unchanged.
    return workspaceGrant && info !== undefined ? { ...info, version: brandString<FsVersion>(digest(`${info.version}:workspace-acl`)) } : info
  })
  class MetadataChangingSandbox extends SandboxProvider {
    async confine(argv: readonly string[], policy: ExecutionPolicy, signal?: AbortSignal): Promise<ConfinedArgv> {
      signal?.throwIfAborted()
      policies.push(policy)
      if (policy.mode === 'workspace-write') workspaceGrant = true
      return { argv: [...argv], enforcement: 'full', denialSignatures: [], runnerFailureRules: [] }
    }
  }
  await f.ctx.plugin(MetadataChangingSandbox).await()
  const source = (await f.ctx.sessionVideo.list(f.session.id, f.signal)).sources[0]!
  const before = readFileSync(f.file)
  const result = await f.ctx.sessionVideo.detect(f.session.id, source.id, source.version!, f.signal)
  expect(result).toMatchObject({ state: 'ready', sourceVersion: source.version })
  expect(result.shots).toHaveLength(3)
  expect(policies.map(policy => policy.mode)).toEqual(mode === 'danger-full-access' ? [] : ['read-only', 'read-only'])
  expect(policies.every(policy => policy.workspaceRoot === f.root && policy.sessionId === f.session.id)).toBe(true)
  expect(workspaceGrant).toBe(false)
  const review = await executeToolFixture(f.ctx, { callId: ToolCallId('confined-review'), name: 'muse_video',
    arguments: { method: 'review', source_id: source.id, source_version: source.version }, signal: f.signal,
    agent: { id: f.session.id, session: f.session } as never })
  expect(review.isError, JSON.stringify(review.content)).toBe(false)
  expect(policies.every(policy => policy.mode === 'read-only')).toBe(true)
  expect((await f.ctx.sessionVideo.list(f.session.id, f.signal)).sources[0]?.version).toBe(source.version)
  expect(readFileSync(f.file)).toEqual(before)
  const response = await f.routes.get('/api/session-video')!.fetch(
    new Request(`http://localhost/${source.playbackUrl}`, { headers: { range: 'bytes=0-15' } }))
  expect(response.status).toBe(206)
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array(before.subarray(0, 16)))
})

it('exposes recorded episode identities through the real inventory without provider queries', async () => {
  const f = await fixture()
  const fetch = vi.fn(() => { throw new Error('production grouping must not query a provider') })
  vi.stubGlobal('fetch', fetch)
  f.tool('jubian_video', { method: 'task', task_id: 17 }, { task: { task_id: 17, script_id: 10, episode_id: 131 } })
  f.tool('jubian_media', { method: 'download', media_kind: 'video', task_id: 17, subtask_id: 170 }, { path: f.file })
  const before = (await f.ctx.sessionVideo.list(f.session.id, f.signal)).sources[0]!
  expect(before.production).toEqual({ scriptId: 10, taskId: 17, subtaskId: 170, episodeId: 131 })
  f.tool('jubian_model', { method: 'episodes', script_id: 10 }, {
    episodes: { total: 1, rows: [{ episode_id: 131, episode_count: 31, name: 'Episode 31' }] },
  })
  const after = (await f.ctx.sessionVideo.list(f.session.id, f.signal)).sources[0]!
  expect(after.production).toEqual({ ...before.production, episodeNumber: 31 })
  expect(after.id).toBe(before.id)
  expect(after.version).toBe(before.version)
  expect(fetch).not.toHaveBeenCalled()
})

describe('native batch receipt inventory', () => {
  const identity = { scriptId: 10, storyboardId: 51, taskId: 151, subtaskId: 251 }
  const incomplete = 'video batch download proof incomplete'
  const limitIssue = 'video batch metadata limit reached'

  function clip(root: string, card = 51, attempt = 0) {
    const url = `https://101.aigc.jubianai.net/${card}.mp4`
    const fingerprint = createHash('sha256').update(url).digest('hex')
    const bytes = Buffer.concat([Buffer.from('000000106674797069736f6d00000000', 'hex'), Buffer.from(String(card))])
    const stem = join(root, `卡片-${card}`)
    const requested = stem + '.mov'
    const path = attempt === 0 ? stem + '.mp4' : `${stem}-resume-${fingerprint.slice(0, 12)}-${attempt}.mp4`
    const task = { task_id: card + 100, subtask_id: card + 200 }
    const download = { source_sha256: fingerprint, sha256: 'sha256:' + createHash('sha256').update(bytes).digest('hex'),
      bytes: bytes.length, download_receipt_path: `${requested}.jubian-video-${fingerprint.slice(0, 16)}.json` }
    return { bytes, download, request: { storyboard_id: card, media_url: url, output_path: requested },
      source: { ...task, video_url: url, status: 'succeeded' },
      item: { ...task, ...download, storyboard_id: card, requested_path: requested, path, kind: 'video', media_type: 'video/mp4', reused: false } }
  }

  type Clip = ReturnType<typeof clip>
  function batch(root: string, clips: Clip[]) {
    return {
      args: { method: 'download_batch', script_id: 10, project_dir: root, downloads: clips.map(entry => entry.request) },
      result: { script_id: 10, results: clips.map(({ item, download }) => ({
        ...download, storyboard_id: item.storyboard_id, path: item.path, kind: item.kind,
        media_type: item.media_type, reused: item.reused, status: 'downloaded',
      })) },
      proof: { version: 1, script_id: 10, output_root: root, items: clips.map((entry, index) => ({ ...entry.item, index })) },
    }
  }

  async function inventory(config: (root: string) => Partial<Config> = () => ({})) {
    const root = mkdtempSync(join(realpathSync.native(tmpdir()), 'session-batch-'))
    roots.push(root)
    const { ctx, routes } = await openFixture(root, config(root))
    const session = ctx.sessions.create(SessionId('batch-playback'), { meta: { cwd: root } })
    const signal = new AbortController().signal
    const list = () => ctx.sessionVideo.list(session.id, signal)
    const state = () => sourceStateSchema.parse(ctx.sessionProjections.checkpoint(session).sessionVideoSources?.val)
    const call = (name: string, args: unknown) => {
      const callId = ToolCallId('call-' + session.seq)
      session.append('tool/call', { turn: 1, step: 1, name, callId, arguments: JSON.stringify(args) })
      return callId
    }
    const finish = (callId: ToolCallId, result: unknown, proof?: ReturnType<typeof batch>['proof']) => {
      const message = createToolResultMessage({ callId, isError: false, content: [{ type: 'text', text: JSON.stringify(result) }] })
      session.append('tool/result', { turn: 1, step: 1, message,
        ...(proof === undefined ? {} : { meta: { [TOOL_BODY_META_KEY]: { media_batch_downloads: proof } } }) }, { surfaceOp: 'append' })
    }
    const original = (entry: Clip) => {
      const card = { script_id: 10, storyboard_id: entry.request.storyboard_id }
      finish(call('jubian_video', { method: 'sources', ...card }), { sources: { ...card, sources: [entry.source] } })
    }
    const record = ({ args, result, proof }: ReturnType<typeof batch>) => {
      const callId = call('jubian_media', args)
      finish(callId, result, proof)
      return callId
    }
    return { root, ctx, routes, session, signal, list, state, call, finish, original, record }
  }

  async function pair(attempt = 0) {
    const fixture = await inventory()
    const first = clip(fixture.root, 51, attempt), second = clip(fixture.root, 52)
    fixture.original(first)
    fixture.original(second)
    const request = batch(fixture.root, [first, second])
    return { ...fixture, first, second, request, other: request.args.downloads[1]!, proofItem: request.proof.items[1]! }
  }

  type Fault = [string, (fixture: Awaited<ReturnType<typeof pair>>) => void]

  it.each<Fault>([
    ['a relative path', ({ other }) => { other.output_path = 'relative.mp4' }],
    ['a foreign origin', ({ other }) => { other.media_url = 'https://example.invalid/clip.mp4' }],
    ['a duplicate card', ({ other, first }) => { other.storyboard_id = first.request.storyboard_id }],
    ['a duplicate URL', ({ other, first }) => { other.media_url = first.request.media_url }],
    ['a colliding MP4 target', ({ other, first }) => { other.output_path = first.item.path }],
  ])('settles a batch with %s without admitting even a matching first receipt', async (_problem, invalidate) => {
    const fixture = await pair()
    invalidate(fixture)
    const { args, result, proof } = fixture.request
    const before = fixture.state()
    const callId = fixture.call('jubian_media', args)
    const pending = fixture.state().calls
    expect(pending).toMatchObject([{ id: callId, method: 'download_batch' }])
    expect(pending[0]?.batch).toBeUndefined()
    fixture.finish(callId, result, proof)
    expect(fixture.state()).toEqual(before)
  })

  it('distinguishes a serial fallback from claimed downloads without a native receipt', async () => {
    const fixture = await inventory()
    const first = clip(fixture.root)
    fixture.original(first)
    const { args, result } = batch(fixture.root, [first])
    const before = fixture.state()
    const attachment = await fixture.ctx.attachments.saveFile({ name: 'unrelated.mp4', data: first.bytes })
    const callId = fixture.call('jubian_media', args)
    fixture.session.append('tool/result', { turn: 1, step: 1, message: createToolResultMessage({ callId, isError: false, content: [
      { type: 'text', text: JSON.stringify({ status: 'serial_fallback', downloaded: 0, results: [{ status: 'not_started' }] }) },
      { type: 'file', attachment },
    ] }) }, { surfaceOp: 'append' })
    expect(fixture.state()).toEqual(before)
    fixture.finish(fixture.call('jubian_media', args), result)
    expect(fixture.state()).toEqual({ ...before, complete: false, issues: [incomplete] })
  })

  it.each<Fault>([
    ['invalid size', ({ proofItem }) => { proofItem.bytes = 0 }],
    ['wrong project', ({ request }) => { request.proof.script_id++ }],
    ['duplicate index', ({ proofItem }) => { proofItem.index = 0 }],
    ['duplicate target', ({ proofItem, first }) => { proofItem.path = first.item.path.replace('.mp4', '.MP4') }],
    ['unrelated output root', ({ request, root }) => { request.proof.output_root = join(root, 'other') }],
  ])('rejects the whole proof on %s instead of trusting a prefix', async (_problem, invalidate) => {
    const fixture = await pair()
    invalidate(fixture)
    const before = fixture.state()
    fixture.record(fixture.request)
    expect(fixture.state()).toEqual({ ...before, complete: false, issues: [incomplete] })
  })

  it.each<Fault>([
    ['missing item', ({ request }) => { request.proof.items.pop() }],
    ['foreign sidecar', ({ proofItem, first }) => { proofItem.download_receipt_path = first.download.download_receipt_path }],
    ['unissued suffix', ({ proofItem, root }) => { proofItem.path = clip(root, 52, 100).item.path }],
    ['changed subtask', ({ proofItem }) => { proofItem.subtask_id++ }],
    ['URL from another card', ({ other, proofItem }) => { other.storyboard_id = 53; proofItem.storyboard_id = 53 }],
    ['ambiguous original', ({ original, second }) => { original({ ...second, source: { ...second.source, task_id: 999 } }) }],
  ])('retains just the proven card on %s and never adds a second issue or source on retry', async (_problem, invalidate) => {
    const fixture = await pair(99)
    invalidate(fixture)
    const { first, request } = fixture
    const callId = fixture.record(request)
    const state = fixture.state()
    expect(state).toMatchObject({ complete: false, issues: [incomplete], calls: [] })
    expect(state.sources.filter(source => source.nativeDownload)).toMatchObject([
      { callId, path: first.item.path, production: identity, nativeDownload: { ...first.download, output_root: fixture.root } },
    ])
    fixture.record(request)
    expect(fixture.state()).toEqual(state)
  })

  it.each(['pending', 'downloaded'] as const)('counts %s receipts in bytes and retains the exact prefix on repeated overflow', async (kind) => {
    const count = 8
    const fixture = await inventory((root) => {
      const entries = Array.from({ length: count }, (_entry, index) => {
        const entry = clip(root, 51 + index)
        return kind === 'pending' ? { script_id: 10, entries: [{ storyboard_id: entry.item.storyboard_id,
          source_sha256: entry.download.source_sha256, requested_path: entry.item.requested_path }] }
          : { ...entry.download, output_root: root }
      })
      return { maxResultBytes: Buffer.byteLength(JSON.stringify(entries)) }
    })
    const entries = Array.from({ length: count + 2 }, (_entry, index) => clip(fixture.root, 51 + index))
    for (const entry of entries) fixture.original(entry)
    if (kind === 'pending') fixture.call('jubian_video', { method: 'sources', script_id: 10, storyboard_id: 51 })
    const add = (entry: Clip) => {
      const request = batch(fixture.root, [entry])
      if (kind === 'pending') fixture.call('jubian_media', request.args)
      else fixture.record(request)
    }
    const retained = () => {
      const state = fixture.state()
      return kind === 'pending' ? state.calls.filter(call => call.batch) : state.sources.filter(source => source.nativeDownload)
    }
    for (const entry of entries.slice(0, count)) add(entry)
    const prefix = retained()
    expect(prefix).toHaveLength(count)
    expect(fixture.state()).toMatchObject({ complete: true, issues: [] })
    for (const entry of entries.slice(count)) {
      add(entry)
      expect(retained()).toEqual(prefix)
      expect(fixture.state()).toMatchObject({ complete: false, issues: [limitIssue] })
    }
  })

  async function stored(maxSources = 2) {
    const fixture = await inventory(() => ({ maxSources }))
    const entry = clip(fixture.root, 51, 1)
    const occupied = clip(fixture.root).item.path
    writeFileSync(occupied, 'prior output')
    writeFileSync(entry.item.path, entry.bytes)
    fixture.original(entry)
    const callId = fixture.record(batch(fixture.root, [entry]))
    const read = fixture.ctx.fs.readByteRange.bind(fixture.ctx.fs)
    const reads = vi.spyOn(fixture.ctx.fs, 'readByteRange')
    const transport = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Inventory must stay local'))
    return { ...fixture, entry, occupied, callId, read, reads, transport }
  }

  it('verifies the resumed file once per version, drops unavailable grouping and denies stale playback without overwriting', async () => {
    const fixture = await stored()
    const { entry, reads, occupied } = fixture
    const receipt = JSON.stringify({ version: 1, source_sha256: entry.download.source_sha256, path: entry.item.path,
      kind: entry.item.kind, media_type: entry.item.media_type, bytes: entry.bytes.length, sha256: entry.download.sha256 })
    writeFileSync(entry.download.download_receipt_path, receipt)
    const files = readdirSync(fixture.root).sort()
    const initial = await fixture.list()
    expect(initial).toMatchObject({ complete: true, issues: [], sources: [
      { status: 'remote-only', remoteUrl: entry.request.media_url, production: identity },
      { status: 'local', path: entry.item.path, callId: fixture.callId, production: identity, issue: null },
    ] })
    const source = initial.sources[1]!
    const route = fixture.routes.get('/api/session-video')
    if (!source.playbackUrl || !route) throw Error('Missing native playback route')
    const url = new URL(source.playbackUrl, 'http://localhost/')
    const reused = { ...entry, item: { ...entry.item, reused: true } }
    fixture.record(batch(fixture.root, [reused]))
    expect(await fixture.list()).toEqual(initial)
    expect(reads).toHaveBeenCalledOnce()
    fixture.finish(fixture.call('jubian_catalog', { method: 'episodes', script_id: 10 }),
      { episodes: { rows: [{ episode_id: 131, episode_count: 31 }, { episode_id: 132, episode_count: 32 }] } })
    const limited = await fixture.list()
    expect(limited).toMatchObject({ complete: false, issues: ['video production metadata limit reached'] })
    expect(limited.sources[1]).toMatchObject({ id: source.id, version: source.version, playbackUrl: source.playbackUrl, status: 'local' })
    expect(limited.sources[1]?.production).toBeUndefined()
    const playback = await route.fetch(new Request(url))
    expect(playback.status).toBe(200)
    expect(Buffer.from(await playback.arrayBuffer())).toEqual(entry.bytes)
    expect(reads).toHaveBeenCalledTimes(2)
    appendFileSync(entry.item.path, 'changed')
    const changed = (await fixture.list()).sources[1]
    expect(changed).toMatchObject({ id: source.id, status: 'unsupported', playbackUrl: null, version: null,
      issue: 'Downloaded video no longer matches its recorded receipt' })
    const denied = await route.fetch(new Request(url))
    expect(denied.status).toBe(409)
    expect(await denied.text()).toBe('Video source changed; reload it')
    expect(reads).toHaveBeenCalledTimes(2)
    expect(fixture.transport).not.toHaveBeenCalled()
    expect(readdirSync(fixture.root).sort()).toEqual(files)
    expect(readFileSync(entry.download.download_receipt_path, 'utf8')).toBe(receipt)
    expect(readFileSync(occupied, 'utf8')).toBe('prior output')
    expect(readFileSync(entry.item.path)).toEqual(Buffer.concat([entry.bytes, Buffer.from('changed')]))
  })

  it('never shares a cached verification with another receipt for the same file version', async () => {
    const { root, entry, list, record, reads, transport } = await stored(3)
    const initial = await list()
    const otherHash = clip(root, 52).download.sha256
    const altered = { ...entry, download: { ...entry.download, sha256: otherHash }, item: { ...entry.item, sha256: otherHash } }
    const callId = record(batch(root, [altered]))
    const next = await list()
    expect(next.sources.slice(0, 2)).toEqual(initial.sources)
    expect(next.sources[1]).toMatchObject({ status: 'local', production: identity })
    expect(next.sources[2]).toMatchObject({ callId, path: entry.item.path, status: 'unsupported', version: null, playbackUrl: null,
      issue: 'Downloaded video no longer matches its recorded receipt' })
    expect(next.sources[2]?.production).toBeUndefined()
    expect(next.sources[2]?.id).not.toBe(next.sources[1]?.id)
    expect(reads).toHaveBeenCalledTimes(2)
    record(batch(root, [altered]))
    expect(await list()).toEqual(next)
    expect(reads).toHaveBeenCalledTimes(2)
    expect(transport).not.toHaveBeenCalled()
    expect(readFileSync(entry.item.path)).toEqual(entry.bytes)
  })

  it.each(['removed before lstat', 'short read', 'changed after read'] as const)(
    'withholds playback and original card when %s, then verifies the repaired file', async (fault) => {
      const { ctx, entry, list, occupied, read, reads, transport } = await stored()
      const path = entry.item.path
      const stat = ctx.fs.stat.bind(ctx.fs)
      const stats = vi.spyOn(ctx.fs, 'stat')
      if (fault === 'removed before lstat') {
        stats.mockImplementationOnce(async (...args) => {
          const info = await stat(...args)
          renameSync(path, path + '.moved')
          return info
        })
      } else {
        reads.mockImplementationOnce(async (...args) => {
          if (fault === 'short read') truncateSync(path, entry.bytes.length - 1)
          const bytes = await read(...args)
          if (fault === 'changed after read') appendFileSync(path, 'changed')
          return bytes
        })
      }
      const blocked = (await list()).sources[1]!
      expect(blocked).toMatchObject({ status: 'unsupported', path, version: null, playbackUrl: null,
        issue: 'Downloaded video no longer matches its recorded receipt' })
      expect(blocked.production).toBeUndefined()
      const attempts = fault === 'removed before lstat' ? 0 : 1
      expect(reads).toHaveBeenCalledTimes(attempts)
      expect(stats).toHaveBeenCalledTimes(fault === 'changed after read' ? 2 : 1)
      if (fault === 'removed before lstat') renameSync(path + '.moved', path)
      else writeFileSync(path, entry.bytes)
      const repaired = (await list()).sources[1]
      expect(repaired).toMatchObject({ id: blocked.id, status: 'local', production: identity, issue: null })
      expect(repaired?.playbackUrl).toContain('api/session-video?')
      expect(reads).toHaveBeenCalledTimes(attempts + 1)
      expect(readFileSync(occupied, 'utf8')).toBe('prior output')
      expect(readFileSync(path)).toEqual(entry.bytes)
      expect(transport).not.toHaveBeenCalled()
    })

  it.each([null, 'relative'] as const)('never substitutes a workspace file for a %s Host path in a restored receipt', async (kind) => {
    const { ctx, session, signal, state, entry, root, reads, transport } = await stored()
    const checkpoint = ctx.sessionProjections.checkpoint(session)
    const cached = checkpoint.sessionVideoSources
    if (!cached) throw Error('Missing video checkpoint')
    const value = state()
    const path = kind === null ? null : basename(entry.item.path)
    const sources = value.sources.map(source => source.nativeDownload ? { ...source, path } : source)
    const events = session.snapshotEvents()
    const restored = ctx.sessions.prepare(SessionId('restored-batch'), { seed: events, meta: { cwd: root } })
    ctx.sessionProjections.hydrate(restored, { ...checkpoint,
      sessionVideoSources: { ...cached, val: { ...value, sources } },
    }, events, SessionLogOffset(0))
    const detach = ctx.sessions.enter(restored)
    try {
      ctx.sessions.announce(restored)
      const resolve = vi.spyOn(ctx.fs, 'resolve')
      const restoredInventory = await ctx.sessionVideo.list(restored.id, signal)
      expect(restoredInventory.sources[1]).toMatchObject({ status: 'missing', path, version: null, playbackUrl: null,
        issue: 'Stored video is unavailable in this filesystem' })
      expect(restoredInventory.sources[1]?.production).toBeUndefined()
      expect(resolve).not.toHaveBeenCalled()
      expect(reads).not.toHaveBeenCalled()
      expect(transport).not.toHaveBeenCalled()
      expect(readFileSync(entry.item.path)).toEqual(entry.bytes)
    } finally { detach() }
  })
})

it('rebuilds legacy source checkpoints from recorded production facts', async () => {
  const f = await fixture()
  f.tool('jubian_model', { method: 'episodes', script_id: 10 }, {
    episodes: { total: 1, rows: [{ episode_id: 131, episode_count: 31 }] },
  })
  f.tool('jubian_video', { method: 'task', task_id: 17 }, { task: { task_id: 17, script_id: 10, episode_id: 131 } })
  f.tool('jubian_media', { method: 'download', media_kind: 'video', task_id: 17 }, { path: f.file })
  await f.ctx.sessionVideo.list(f.session.id, f.signal)
  const checkpoint = f.ctx.sessionProjections.checkpoint(f.session)
  const cached = checkpoint.sessionVideoSources
  if (cached === undefined) throw new Error('source checkpoint is missing')
  const legacy = { ...checkpoint, sessionVideoSources: { ...cached,
    ver: Number.parseInt(digest(JSON.stringify([1, 500, 4 * 1024 * 1024])).slice(0, 12), 16),
    val: { sources: [], calls: [], complete: true, issues: [] },
  } }
  const restored = f.ctx.sessionProjections.restore(legacy, f.session.snapshotEvents(), SessionLogOffset(0),
    f.session.header, SessionLogOffset(0))
  const state = sourceStateSchema.parse(restored.checkpoint.sessionVideoSources?.val)
  expect(Object.values(state.productionBySource ?? {})).toEqual([{ scriptId: 10, taskId: 17, episodeId: 131, episodeNumber: 31 }])
})

it('resolves uploaded video attachments outside the workspace and refuses foreign source ids and stale versions', async () => {
  const f = await fixture()
  const attachment = await f.ctx.attachments.saveFile({ data: readFileSync(f.file), name: 'upload.mp4' })
  f.session.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [{ type: 'file', attachment }] }), { surfaceOp: 'append' })
  const source = (await f.ctx.sessionVideo.list(f.session.id, f.signal)).sources[0]!
  expect(source).toMatchObject({ origin: 'attachment', status: 'local' })
  expect(source.path).toContain('attachments')
  expect((await f.ctx.sessionVideo.detect(f.session.id, source.id, 'stale', f.signal)).issue).toContain('changed')
  expect((await f.ctx.sessionVideo.detect(f.session.id, brandString<SessionVideoSourceId>('foreign'), source.version!, f.signal)).state).toBe('failed')
  const route = f.routes.get('/api/session-video')!
  expect((await route.fetch(new Request(`http://localhost/${source.playbackUrl}&path=/private/other.mp4`))).status).toBe(400)
  const aborted = new AbortController(); aborted.abort(new Error('fixture cancelled'))
  await expect(f.ctx.sessionVideo.detect(f.session.id, source.id, source.version!, aborted.signal)).rejects.toThrow('fixture cancelled')
})

it('downloads only a successful logged Jubian URL through the bounded existing seam, then detects the real video', async () => {
  const f = await fixture()
  const url = 'https://101.aigc.jubianai.net/session-video-fixture.mp4'
  f.tool('jubian_video', { method: 'subtasks', task_id: 7 }, { subtasks: { rows: [{ parent_task_id: 7, status: 'succeeded', video_url: url }] } })
  const source = (await f.ctx.sessionVideo.list(f.session.id, f.signal)).sources[0]!
  expect(source).toMatchObject({ status: 'remote-only', playbackUrl: url, remoteUrl: url })
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    expect(input instanceof Request ? input.url : input.toString()).toBe(url)
    expect(init).toMatchObject({ credentials: 'omit', redirect: 'error' })
    expect(new Headers(init?.headers).has('authorization')).toBe(false)
    return new Response(readFileSync(f.file))
  })
  vi.stubGlobal('fetch', fetch)
  const result = await f.ctx.sessionVideo.detect(f.session.id, source.id, source.version!, f.signal)
  expect(result.state).toBe('ready')
  expect(result.shots).toHaveLength(3)
  expect(fetch).toHaveBeenCalledTimes(1)
  const local = (await f.ctx.sessionVideo.list(f.session.id, f.signal)).sources[0]!
  expect(local.status).toBe('local')
  expect(local.version).not.toBe(source.version)
  expect(result.sourceVersion).toBe(local.version)
})

it('binds a re-downloaded provider URL to new content after its cache entry is evicted', async () => {
  const f = await fixture({ maxCachedAnalyses: 1 })
  const urls = ['https://101.aigc.jubianai.net/first.mp4', 'https://101.aigc.jubianai.net/second.mp4']
  f.tool('jubian_video', { method: 'subtasks', task_id: 7 }, { subtasks: { rows: urls.map(video_url =>
    ({ parent_task_id: 7, status: 'succeeded', video_url })) } })
  const bytes = readFileSync(f.file)
  let firstDownloads = 0
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : input.toString()
    if (url === urls[0]) return new Response(++firstDownloads === 1 ? bytes : Buffer.concat([bytes, Buffer.from('new-content')]))
    expect(url).toBe(urls[1])
    return new Response(bytes)
  }))
  const remote = (await f.ctx.sessionVideo.list(f.session.id, f.signal)).sources
  const first = await f.ctx.sessionVideo.detect(f.session.id, remote[0]!.id, remote[0]!.version!, f.signal)
  const oldLocal = (await f.ctx.sessionVideo.list(f.session.id, f.signal)).sources[0]!
  expect(first.sourceVersion).toBe(oldLocal.version)
  await f.ctx.sessionVideo.detect(f.session.id, remote[1]!.id, remote[1]!.version!, f.signal)
  const evicted = (await f.ctx.sessionVideo.list(f.session.id, f.signal)).sources[0]!
  expect(evicted.status).toBe('remote-only')
  const second = await f.ctx.sessionVideo.detect(f.session.id, evicted.id, evicted.version!, f.signal)
  const newLocal = (await f.ctx.sessionVideo.list(f.session.id, f.signal)).sources[0]!
  expect(firstDownloads).toBe(2)
  expect(second.state).toBe('ready')
  expect(second.sourceVersion).toBe(newLocal.version)
  expect(second.sourceVersion).not.toBe(first.sourceVersion)
  expect(second.shots[0]?.id).not.toBe(first.shots[0]?.id)
  const route = f.routes.get('/api/session-video')!
  expect((await route.fetch(new Request(`http://localhost/${oldLocal.playbackUrl}`))).status).toBe(409)
  expect((await f.ctx.sessionVideo.detect(f.session.id, oldLocal.id, oldLocal.version!, f.signal)).state).toBe('failed')
})

it('recovers a provider source when its cached attachment alias is removed', async () => {
  const f = await fixture()
  const url = 'https://101.aigc.jubianai.net/deleted-attachment.mp4'
  f.tool('jubian_video', { method: 'subtasks', task_id: 7 }, { subtasks: { rows: [
    { parent_task_id: 7, status: 'succeeded', video_url: url },
  ] } })
  const fetch = vi.fn(async () => new Response(readFileSync(f.file)))
  vi.stubGlobal('fetch', fetch)
  const initial = (await f.ctx.sessionVideo.list(f.session.id, f.signal)).sources[0]!
  expect((await f.ctx.sessionVideo.detect(f.session.id, initial.id, initial.version!, f.signal)).state).toBe('ready')
  const local = (await f.ctx.sessionVideo.list(f.session.id, f.signal)).sources[0]!
  expect(local.path).not.toBeNull()
  rmSync(local.path!)
  const missing = (await f.ctx.sessionVideo.list(f.session.id, f.signal)).sources[0]!
  expect(missing).toMatchObject({ status: 'remote-only', version: initial.version, playbackUrl: url })
  const result = await f.ctx.sessionVideo.detect(f.session.id, missing.id, missing.version!, f.signal)
  const restored = (await f.ctx.sessionVideo.list(f.session.id, f.signal)).sources[0]!
  expect(result.state).toBe('ready')
  expect(restored.status).toBe('local')
  expect(result.sourceVersion).toBe(restored.version)
  expect(fetch).toHaveBeenCalledTimes(2)
})

it.each(['bytes', 'metadata'] as const)('reports executable failure and source %s mutation without caching invented cut ranges', async (kind) => {
  const f = await fixture()
  f.user('@three-shots.mp4')
  const source = (await f.ctx.sessionVideo.list(f.session.id, f.signal)).sources[0]!
  const resolve = vi.spyOn(f.ctx.subprocess, 'resolveExecutable').mockRejectedValueOnce(new Error('fixture missing ffprobe'))
  expect(await f.ctx.sessionVideo.detect(f.session.id, source.id, source.version!, f.signal)).toMatchObject({ state: 'failed', shots: [], issue: 'fixture missing ffprobe' })
  resolve.mockRestore()
  const before = readFileSync(f.file)
  let metadataChanged = false
  const stat = f.ctx.fs.stat.bind(f.ctx.fs)
  vi.spyOn(f.ctx.fs, 'stat').mockImplementation(async (...args) => {
    const info = await stat(...args)
    return metadataChanged && info !== undefined ? { ...info, version: brandString<FsVersion>(digest(`${info.version}:external-metadata`)) } : info
  })
  const original = f.ctx.subprocess.spawn.bind(f.ctx.subprocess)
  vi.spyOn(f.ctx.subprocess, 'spawn').mockImplementation((spec) => {
    if (/(?:^|[/\\])ffmpeg(?:\.exe)?$/iu.test(spec.argv[0] ?? '')) {
      if (kind === 'bytes') appendFileSync(f.file, 'fixture-version-change')
      else metadataChanged = true
    }
    return original(spec)
  })
  const changed = await f.ctx.sessionVideo.detect(f.session.id, source.id, source.version!, f.signal)
  expect(changed.state).toBe('failed')
  expect(changed.shots).toEqual([])
  expect(changed.issue).toContain('changed during detection')
  if (kind === 'metadata') expect(readFileSync(f.file)).toEqual(before)
})

it('refuses unsupported provider origins and oversized downloads before spawning an analyzer', async () => {
  const f = await fixture({ maxSourceBytes: 64 })
  const fetch = vi.fn(async () => new Response(readFileSync(f.file)))
  vi.stubGlobal('fetch', fetch)
  const spawn = vi.spyOn(f.ctx.subprocess, 'spawn')
  f.tool('jubian_video', { method: 'subtasks', task_id: 7 }, { subtasks: { rows: [
    { parent_task_id: 7, status: 'succeeded', video_url: 'http://127.0.0.1/private.mp4' },
    { parent_task_id: 7, status: 'succeeded', video_url: 'https://101.aigc.jubianai.net/oversized.mp4' },
  ] } })
  const sources = (await f.ctx.sessionVideo.list(f.session.id, f.signal)).sources
  expect(sources[0]?.status).toBe('unsupported')
  expect((await f.ctx.sessionVideo.detect(f.session.id, sources[0]!.id, sources[0]!.version!, f.signal)).state).toBe('failed')
  expect(fetch).not.toHaveBeenCalled()
  const oversized = await f.ctx.sessionVideo.detect(f.session.id, sources[1]!.id, sources[1]!.version!, f.signal)
  expect(oversized.state).toBe('failed')
  expect(oversized.shots).toEqual([])
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(spawn).not.toHaveBeenCalled()
  expect((await f.ctx.sessionVideo.list(f.session.id, f.signal)).sources[1]?.status).toBe('remote-only')
})

it('cancels and joins a running process before another detection uses the slot', async () => {
  const f = await fixture({ maxConcurrent: 1 })
  f.user('@three-shots.mp4')
  const source = (await f.ctx.sessionVideo.list(f.session.id, f.signal)).sources[0]!
  const started = Promise.withResolvers<undefined>()
  let child: ReturnType<Context['subprocess']['spawn']> | undefined
  const original = f.ctx.subprocess.spawn.bind(f.ctx.subprocess)
  const spawn = vi.spyOn(f.ctx.subprocess, 'spawn').mockImplementation((spec) => {
    if (/(?:^|[/\\])ffmpeg(?:\.exe)?$/iu.test(spec.argv[0] ?? '')) {
      child = original({ ...spec, argv: [process.execPath, '-e', 'setInterval(() => {}, 1000)'] })
      started.resolve(undefined)
      return child
    }
    return original(spec)
  })
  const controller = new AbortController()
  const pending = f.ctx.sessionVideo.detect(f.session.id, source.id, source.version!, controller.signal)
  await started.promise
  expect((await f.ctx.sessionVideo.detect(f.session.id, source.id, source.version!, f.signal)).issue).toContain('busy')
  controller.abort(new Error('fixture cancelled during command'))
  await expect(pending).rejects.toThrow('fixture cancelled during command')
  await child?.waitForExit()
  spawn.mockRestore()
  expect((await f.ctx.sessionVideo.detect(f.session.id, source.id, source.version!, f.signal)).state).toBe('ready')
})

it('replays persisted source checkpoints when deployment inventory limits change', async () => {
  const original = await fixture({ maxSources: 2 })
  original.user('@first.mp4 @second.mp4')
  expect((await original.ctx.sessionVideo.list(original.session.id, original.signal)).sources).toHaveLength(2)
  const checkpoint = original.ctx.sessionProjections.checkpoint(original.session)
  const restricted = await fixture({ maxSources: 1 })
  const restored = restricted.ctx.sessionProjections.restore(checkpoint, original.session.snapshotEvents(), SessionLogOffset(0),
    original.session.header, SessionLogOffset(0))
  const state = sourceStateSchema.parse(restored.checkpoint.sessionVideoSources?.val)
  expect(state.sources).toHaveLength(1)
  expect(state.complete).toBe(false)
})

it('binds playback to its conversation and exact current file version', async () => {
  const f = await localPlayback(), before = readFileSync(f.file)
  const read = vi.spyOn(f.ctx.fs, 'readByteRange'), spawn = vi.spyOn(f.ctx.subprocess, 'spawn')
  const foreign = f.ctx.sessions.create(SessionId('other-conversation'), { meta: { cwd: f.root } })
  const foreignUrl = new URL(f.url); foreignUrl.searchParams.set('sessionId', foreign.id)
  expect((await f.route.fetch(new Request(foreignUrl))).status).toBe(404)
  expect(read).not.toHaveBeenCalled()
  appendFileSync(f.file, 'real-source-version-change')
  expect((await f.route.fetch(new Request(f.url))).status).toBe(409)
  expect(read).not.toHaveBeenCalled()
  const latest = (await f.ctx.sessionVideo.list(f.session.id, f.signal)).sources[0]
  expect(latest?.version).not.toBe(f.source.version)
  if (!latest?.playbackUrl) throw Error('Expected refreshed local playback URL')
  const response = await f.route.fetch(new Request(new URL(latest.playbackUrl, f.url)))
  expect(response.status).toBe(200)
  expect(Buffer.from(await response.arrayBuffer())).toEqual(Buffer.concat([before, Buffer.from('real-source-version-change')]))
  expect(spawn).not.toHaveBeenCalled()
})

it('refuses playback whose real source changed before its own metadata read', async () => {
  const f = await localPlayback({ maxPlaybackStreams: 1 }), before = readFileSync(f.file)
  const stat = f.ctx.fs.stat.bind(f.ctx.fs), read = vi.spyOn(f.ctx.fs, 'readByteRange')
  let sourceStats = 0
  const mutation = vi.spyOn(f.ctx.fs, 'stat').mockImplementation(async (...args) => {
    if (args[0].displayPath === f.source.path && ++sourceStats === 2) appendFileSync(f.file, 'changed-before-metadata')
    return stat(...args)
  })
  try {
    const response = await f.route.fetch(new Request(f.url))
    expect(sourceStats).toBe(2)
    expect(response.status).toBe(409)
    expect(await response.text()).toBe('Video source changed; reload it')
    expect(read).not.toHaveBeenCalled()
    expect(readFileSync(f.file)).toEqual(Buffer.concat([before, Buffer.from('changed-before-metadata')]))
  } finally { mutation.mockRestore() }
})

it('aborts a playback body whose real source changed before its first byte read', async () => {
  const f = await localPlayback({ maxPlaybackStreams: 1 }), before = readFileSync(f.file)
  const stat = f.ctx.fs.stat.bind(f.ctx.fs), read = vi.spyOn(f.ctx.fs, 'readByteRange')
  let sourceStats = 0
  const mutation = vi.spyOn(f.ctx.fs, 'stat').mockImplementation(async (...args) => {
    if (args[0].displayPath === f.source.path && ++sourceStats === 3) appendFileSync(f.file, 'changed-before-first-read')
    return stat(...args)
  })
  try {
    const response = await f.route.fetch(new Request(f.url))
    expect(sourceStats).toBe(3)
    expect(response.status).toBe(200)
    await expect(response.arrayBuffer()).rejects.toThrow('Video changed during playback')
    expect(read).not.toHaveBeenCalled()
  } finally { mutation.mockRestore() }
  const source = (await f.ctx.sessionVideo.list(f.session.id, f.signal)).sources[0]
  if (!source?.playbackUrl) throw Error('Expected current playback URL after a rejected first read')
  const current = await f.route.fetch(new Request(new URL(source.playbackUrl, f.url)))
  expect(current.status).toBe(200)
  expect(Buffer.from(await current.arrayBuffer())).toEqual(Buffer.concat([before, Buffer.from('changed-before-first-read')]))
})

it('returns exact full, open and suffix byte ranges while HEAD performs no byte read', async () => {
  const f = await localPlayback({ playbackChunkBytes: 127 }), bytes = readFileSync(f.file)
  const read = vi.spyOn(f.ctx.fs, 'readByteRange')
  for (const range of [undefined, 'bytes=16-', 'bytes=-16', `bytes=0-${bytes.length + 100}`]) {
    const start = range === 'bytes=16-' ? 16 : range === 'bytes=-16' ? bytes.length - 16 : 0
    const response = await f.route.fetch(new Request(f.url, { headers: range ? { range } : {} }))
    expect(response.status).toBe(range ? 206 : 200)
    expect(response.headers.get('content-length')).toBe(String(bytes.length - start))
    expect(response.headers.get('content-range')).toBe(range ? `bytes ${start}-${bytes.length - 1}/${bytes.length}` : null)
    expect(response.headers.get('content-type')).toBe('video/mp4')
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes.subarray(start))
    const readsBeforeHead = read.mock.calls.length
    const head = await f.route.fetch(new Request(f.url, { method: 'HEAD', headers: range ? { range } : {} }))
    expect(head.status).toBe(response.status)
    expect([...head.headers]).toEqual([...response.headers])
    expect((await head.arrayBuffer()).byteLength).toBe(0)
    expect(read).toHaveBeenCalledTimes(readsBeforeHead)
  }
  expect(readFileSync(f.file)).toEqual(bytes)
})

it('rejects ambiguous source coordinates and invalid byte ranges without opening a stream', async () => {
  const f = await localPlayback(), bytes = readFileSync(f.file), read = vi.spyOn(f.ctx.fs, 'readByteRange')
  const duplicated = new URL(f.url); duplicated.searchParams.append('sourceId', f.source.id)
  expect((await f.route.fetch(new Request(duplicated))).status).toBe(400)
  for (const range of ['bytes=-', 'bytes=3-2', `bytes=${bytes.length}-`, 'bytes=0-1,2-3', 'bytes=9007199254740992-']) {
    const response = await f.route.fetch(new Request(f.url, { headers: { range } }))
    expect(response.status).toBe(416)
    expect(response.headers.get('content-range')).toBe(`bytes */${bytes.length}`)
  }
  expect(read).not.toHaveBeenCalled()
  expect(readFileSync(f.file)).toEqual(bytes)
})

it('keeps a cancelled playback slot owned until its real pending read returns', async () => {
  const f = await localPlayback({ maxPlaybackStreams: 1, playbackChunkBytes: 64 }), before = readFileSync(f.file)
  const held = holdPlaybackRead(f.ctx), response = await f.route.fetch(new Request(f.url))
  if (!response.body) throw Error('Expected a playback body')
  const signal = await held.entered, reader = response.body.getReader()
  let cancelled = false
  const cancellation = reader.cancel().then(() => { cancelled = true })
  try {
    expect(signal.aborted).toBe(true)
    expect((await f.route.fetch(new Request(f.url))).status).toBe(429)
    expect(cancelled).toBe(false)
    held.release()
    await cancellation
    const next = await f.route.fetch(new Request(f.url))
    expect(next.status).toBe(200)
    expect(Buffer.from(await next.arrayBuffer())).toEqual(before)
    expect(createHash('sha256').update(readFileSync(f.file)).digest('hex')).toBe(createHash('sha256').update(before).digest('hex'))
  } finally { held.release(); await cancellation }
})

it('rejects a real source change between the byte read and its final version check', async () => {
  const f = await localPlayback({ maxPlaybackStreams: 1 }), before = readFileSync(f.file)
  const held = holdPlaybackRead(f.ctx), response = await f.route.fetch(new Request(f.url))
  await held.entered
  const outcome = response.arrayBuffer().then(bytes => ({ bytes }), (error: unknown) => ({ error }))
  try {
    appendFileSync(f.file, 'changed-after-read')
    held.release()
    const read = await outcome
    if (!('error' in read)) throw Error('Playback accepted source bytes changed during its read')
    expect(String(read.error)).toContain('changed during playback')
    expect((await f.route.fetch(new Request(f.url))).status).toBe(409)
    const source = (await f.ctx.sessionVideo.list(f.session.id, f.signal)).sources[0]
    if (!source?.playbackUrl) throw Error('Expected current source URL after rejected playback')
    const current = await f.route.fetch(new Request(new URL(source.playbackUrl, f.url)))
    expect(current.status).toBe(200)
    expect(Buffer.from(await current.arrayBuffer())).toEqual(Buffer.concat([before, Buffer.from('changed-after-read')]))
  } finally { held.release(); await outcome }
})

it('aborts playback and waits for its real pending read before completing plugin unload', async () => {
  const f = await localPlayback(), before = readFileSync(f.file)
  const held = holdPlaybackRead(f.ctx), response = await f.route.fetch(new Request(f.url))
  if (!response.body) throw Error('Expected a playback body')
  const outcome = response.body.getReader().read().then(value => ({ value }), (error: unknown) => ({ error }))
  const signal = await held.entered, aborted = Promise.withResolvers<undefined>()
  signal.addEventListener('abort', () => { aborted.resolve(undefined) }, { once: true })
  const fiber = [...f.ctx.loader.entries()].find(entry => entry.options.id === 'video')?.fiber
  if (!fiber) throw Error('Expected the real video plugin fiber')
  let unloaded = false
  const disposal = fiber.dispose().then(() => { unloaded = true })
  try {
    await aborted.promise
    expect(unloaded).toBe(false)
    held.release()
    await disposal
    const read = await outcome
    if (!('error' in read)) throw Error('Playback returned data after plugin unload')
    expect(String(read.error)).toContain('Session video plugin stopped')
    expect(f.routes.size).toBe(0)
    expect(createHash('sha256').update(readFileSync(f.file)).digest('hex')).toBe(createHash('sha256').update(before).digest('hex'))
  } finally { held.release(); await disposal; await outcome }
})

it('refuses already aborted GET and HEAD playback before reading source bytes', async () => {
  const f = await localPlayback(), before = readFileSync(f.file)
  const read = vi.spyOn(f.ctx.fs, 'readByteRange'), spawn = vi.spyOn(f.ctx.subprocess, 'spawn')
  const caller = new AbortController(); caller.abort(new Error('Playback request already cancelled'))
  for (const method of ['GET', 'HEAD']) {
    const response = await f.route.fetch(new Request(f.url, { method, signal: caller.signal }))
    expect(response.status).toBe(499)
    expect(await response.text()).toBe(method === 'HEAD' ? '' : 'Playback request already cancelled')
  }
  expect(read).not.toHaveBeenCalled(); expect(spawn).not.toHaveBeenCalled()
  const next = await f.route.fetch(new Request(f.url))
  expect(next.status).toBe(200)
  expect(Buffer.from(await next.arrayBuffer())).toEqual(before)
})

it('contains a string cancellation reason before playback without reading source bytes', async () => {
  const f = await localPlayback({ maxPlaybackStreams: 1 }), before = readFileSync(f.file)
  const read = vi.spyOn(f.ctx.fs, 'readByteRange'), spawn = vi.spyOn(f.ctx.subprocess, 'spawn')
  const caller = new AbortController(); caller.abort('Caller cancelled playback')
  for (const method of ['GET', 'HEAD']) {
    const response = await f.route.fetch(new Request(f.url, { method, signal: caller.signal }))
    expect(response.status).toBe(499)
    expect(await response.text()).toBe(method === 'HEAD' ? '' : 'Video unavailable')
  }
  expect(read).not.toHaveBeenCalled(); expect(spawn).not.toHaveBeenCalled()
  const next = await f.route.fetch(new Request(f.url))
  expect(next.status).toBe(200)
  expect(Buffer.from(await next.arrayBuffer())).toEqual(before)
  expect(readFileSync(f.file)).toEqual(before)
})

it('releases a playback slot when the caller cancels after real metadata returns before the body starts', async () => {
  const f = await localPlayback({ maxPlaybackStreams: 1 }), before = readFileSync(f.file)
  const caller = new AbortController(), reason = new Error('Caller cancelled after metadata')
  const read = vi.spyOn(f.ctx.fs, 'readByteRange'), spawn = vi.spyOn(f.ctx.subprocess, 'spawn')
  const stat = f.ctx.fs.stat.bind(f.ctx.fs)
  let sourceStats = 0
  const inspection = vi.spyOn(f.ctx.fs, 'stat').mockImplementation(async (...args) => {
    const info = await stat(...args)
    if (args[0].displayPath === f.source.path && ++sourceStats === 2) caller.abort(reason)
    return info
  })
  try {
    const response = await f.route.fetch(new Request(f.url, { signal: caller.signal }))
    expect(sourceStats).toBe(2)
    expect(caller.signal.reason).toBe(reason)
    expect(response.status).toBe(200)
    await expect(response.arrayBuffer()).rejects.toBe(reason)
    expect(read).not.toHaveBeenCalled(); expect(spawn).not.toHaveBeenCalled()
  } finally { inspection.mockRestore() }
  const next = await f.route.fetch(new Request(f.url))
  expect(next.status).toBe(200)
  expect(Buffer.from(await next.arrayBuffer())).toEqual(before)
  expect(readFileSync(f.file)).toEqual(before)
})

it('propagates caller abort during playback and releases its slot after the owned read settles', async () => {
  const f = await localPlayback({ maxPlaybackStreams: 1 }), before = readFileSync(f.file)
  const held = holdPlaybackRead(f.ctx), caller = new AbortController(), reason = new Error('Caller stopped playback')
  const response = await f.route.fetch(new Request(f.url, { signal: caller.signal }))
  const outcome = response.arrayBuffer().then(bytes => ({ bytes }), (error: unknown) => ({ error }))
  try {
    const signal = await held.entered
    caller.abort(reason)
    expect(signal.reason).toBe(reason)
    const read = await outcome
    if (!('error' in read)) throw Error('Playback completed after caller cancellation')
    expect(read.error).toBe(reason)
    expect((await f.route.fetch(new Request(f.url))).status).toBe(429)
    held.release(); await held.settled
    const next = await f.route.fetch(new Request(f.url))
    expect(next.status).toBe(200)
    expect(Buffer.from(await next.arrayBuffer())).toEqual(before)
  } finally { caller.abort(reason); held.release(); await held.settled; await outcome }
})

it('propagates a real missing-file read and recovers through the current source URL', async () => {
  const f = await localPlayback({ maxPlaybackStreams: 1 }), before = readFileSync(f.file), retained = f.file + '.retained'
  let moved = false, observed: unknown
  const restore = () => { if (moved) { renameSync(retained, f.file); moved = false } }
  readReleases.push(restore)
  const read = f.ctx.fs.readByteRange.bind(f.ctx.fs)
  vi.spyOn(f.ctx.fs, 'readByteRange').mockImplementationOnce(async (...args) => {
    renameSync(f.file, retained); moved = true
    try { return await read(...args) } catch (error) { observed = error; throw error }
  })
  const response = await f.route.fetch(new Request(f.url))
  const outcome = response.arrayBuffer().then(bytes => ({ bytes }), (error: unknown) => ({ error }))
  try {
    const result = await outcome
    if (!('error' in result)) throw Error('Playback accepted a missing source')
    expect(moved).toBe(true); expect(readFileSync(retained)).toEqual(before)
    expect(observed).toMatchObject({ code: 'FS_NOT_FOUND' }); expect(result.error).toBe(observed)
    restore()
    const source = (await f.ctx.sessionVideo.list(f.session.id, f.signal)).sources[0]
    if (!source?.playbackUrl) throw Error('Restored source has no current playback URL')
    const next = await f.route.fetch(new Request(new URL(source.playbackUrl, f.url)))
    expect(next.status).toBe(200)
    expect(Buffer.from(await next.arrayBuffer())).toEqual(before)
  } finally { restore(); await outcome }
})

it('refuses an actual zero-byte read after source truncation and restores playback from the current fingerprint', async () => {
  const f = await localPlayback({ maxPlaybackStreams: 1 }), before = readFileSync(f.file)
  let truncated = false, observedLength: number | undefined
  const restore = () => { if (truncated) { writeFileSync(f.file, before); truncated = false } }
  readReleases.push(restore)
  const read = f.ctx.fs.readByteRange.bind(f.ctx.fs)
  vi.spyOn(f.ctx.fs, 'readByteRange').mockImplementationOnce(async (...args) => {
    truncateSync(f.file, 0); truncated = true
    const bytes = await read(...args)
    observedLength = bytes.length
    return bytes
  })
  const response = await f.route.fetch(new Request(f.url))
  const outcome = response.arrayBuffer().then(bytes => ({ bytes }), (error: unknown) => ({ error }))
  try {
    const result = await outcome
    if (!('error' in result)) throw Error('Playback accepted an empty source read')
    expect(truncated).toBe(true); expect(readFileSync(f.file).length).toBe(0); expect(observedLength).toBe(0)
    expect(String(result.error)).toContain('changed during playback')
    restore()
    const source = (await f.ctx.sessionVideo.list(f.session.id, f.signal)).sources[0]
    if (!source?.playbackUrl) throw Error('Restored video has no current playback URL')
    const next = await f.route.fetch(new Request(new URL(source.playbackUrl, f.url)))
    expect(next.status).toBe(200)
    expect(Buffer.from(await next.arrayBuffer())).toEqual(before)
  } finally { restore(); await outcome }
})

it('refuses real probed duration and pixel limits before starting cut detection', async () => {
  for (const limits of [{ maxDurationSeconds: 1 }, { maxSourcePixels: 1 }]) {
    const f = await localPlayback(limits), before = readFileSync(f.file), spawn = vi.spyOn(f.ctx.subprocess, 'spawn')
    if (!f.source.version) throw Error('Expected source version before detection')
    const result = await f.ctx.sessionVideo.detect(f.session.id, f.source.id, f.source.version, f.signal)
    expect(result).toMatchObject({ state: 'failed', shots: [], issue: 'Video duration or dimensions exceed the configured detection limit' })
    expect(spawn).toHaveBeenCalledOnce()
    expect(spawn.mock.calls[0]?.[0].argv[0]).toMatch(/(?:^|[/\\])ffprobe(?:\.exe)?$/iu)
    expect(readFileSync(f.file)).toEqual(before)
  }
})

it('evicts an old analysis at the configured cache bound and reanalyzes its unchanged real source', async () => {
  const f = await fixture({ maxCachedAnalyses: 1 }), before = readFileSync(f.file), second = join(f.root, 'second.mp4')
  copyFileSync(f.file, second)
  f.user('@three-shots.mp4 @second.mp4')
  const sources = (await f.ctx.sessionVideo.list(f.session.id, f.signal)).sources
  const a = sources[0], b = sources[1]
  if (!a?.version || !b?.version) throw Error('Expected two versioned real sources')
  const spawn = vi.spyOn(f.ctx.subprocess, 'spawn')
  const initial = await f.ctx.sessionVideo.detect(f.session.id, a.id, a.version, f.signal)
  expect(initial.state).toBe('ready')
  expect(initial.shots.map(shot => [shot.startSeconds, shot.endSeconds])).toEqual([[0, 1], [1, 2], [2, 3]])
  expect(await f.ctx.sessionVideo.detect(f.session.id, a.id, a.version, f.signal)).toEqual(initial)
  expect(spawn).toHaveBeenCalledTimes(2)
  expect((await f.ctx.sessionVideo.detect(f.session.id, b.id, b.version, f.signal)).state).toBe('ready')
  expect(spawn).toHaveBeenCalledTimes(4)
  expect(await f.ctx.sessionVideo.detect(f.session.id, a.id, a.version, f.signal)).toEqual(initial)
  expect(spawn).toHaveBeenCalledTimes(6)
  expect(readFileSync(f.file)).toEqual(before); expect(readFileSync(second)).toEqual(before)
})

it('lists absent, directory and oversized recorded videos without starting detection', async () => {
  const f = await fixture({ maxSourceBytes: 1 }), spawn = vi.spyOn(f.ctx.subprocess, 'spawn')
  mkdirSync(join(f.root, 'directory.mp4'))
  f.user('@missing.mp4 @directory.mp4 @three-shots.mp4')
  const sources = (await f.ctx.sessionVideo.list(f.session.id, f.signal)).sources
  expect(sources).toMatchObject([
    { path: 'missing.mp4', status: 'missing', playbackUrl: null, issue: 'Recorded video file is missing' },
    { path: 'directory.mp4', status: 'missing', playbackUrl: null, issue: 'Recorded video file is missing' },
    { path: 'three-shots.mp4', status: 'unsupported', playbackUrl: null, issue: 'Recorded video exceeds the configured byte limit' },
  ])
  expect(spawn).not.toHaveBeenCalled()
})

it('serves the recorded filename media type and refuses an empty local video', async () => {
  const f = await fixture()
  for (const extension of ['webm', 'mov']) copyFileSync(f.file, join(f.root, `source.${extension}`))
  writeFileSync(join(f.root, 'empty.mp4'), '')
  f.user('@source.webm @source.mov @empty.mp4')
  const sources = (await f.ctx.sessionVideo.list(f.session.id, f.signal)).sources
  const route = f.routes.get('/api/session-video')!
  const read = vi.spyOn(f.ctx.fs, 'readByteRange')
  for (const [index, type] of ['video/webm', 'video/quicktime'].entries()) {
    const source = sources[index]!
    const response = await route.fetch(new Request(new URL(source.playbackUrl!, 'http://localhost/'), { method: 'HEAD' }))
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe(type)
    expect(response.headers.get('content-length')).toBe(String(readFileSync(f.file).length))
    expect((await response.arrayBuffer()).byteLength).toBe(0)
  }
  const empty = await route.fetch(new Request(new URL(sources[2]!.playbackUrl!, 'http://localhost/')))
  expect(empty.status).toBe(404)
  expect(await empty.text()).toBe('Video has no readable bytes')
  expect(read).not.toHaveBeenCalled()
})

it('rejects non-JSON output from a real analyzer process and retains its unchanged source', async () => {
  const f = await fixture({ ffprobePath: process.execPath })
  f.user('@three-shots.mp4')
  const source = (await f.ctx.sessionVideo.list(f.session.id, f.signal)).sources[0]!, before = readFileSync(f.file)
  const spawn = vi.spyOn(f.ctx.subprocess, 'spawn')
  const result = await f.ctx.sessionVideo.detect(f.session.id, source.id, source.version!, f.signal)
  expect(result.state).toBe('failed')
  expect(result.shots).toEqual([])
  expect(result.issue).toContain('not valid JSON')
  expect(spawn).toHaveBeenCalledOnce()
  expect(readFileSync(f.file)).toEqual(before)
  expect((await f.ctx.sessionVideo.list(f.session.id, f.signal)).sources[0]).toEqual(source)
})

it('evicts downloaded provider videos at the configured bound and downloads the old source again', async () => {
  const f = await fixture({ maxCachedAnalyses: 1 })
  const urls = ['https://101.aigc.jubianai.net/first.mp4', 'https://101.aigc.jubianai.net/second.mp4']
  f.tool('jubian_video', { method: 'subtasks', task_id: 7 }, { subtasks: { rows: urls.map(video_url => ({
    parent_task_id: 7, status: 'succeeded', video_url,
  })) } })
  const fetch = vi.fn(async (_input: RequestInfo | URL) => new Response(readFileSync(f.file)))
  vi.stubGlobal('fetch', fetch)
  const sources = (await f.ctx.sessionVideo.list(f.session.id, f.signal)).sources
  for (const index of [0, 1, 0]) {
    const source = sources[index]!
    expect((await f.ctx.sessionVideo.detect(f.session.id, source.id, source.version!, f.signal)).state).toBe('ready')
  }
  expect(fetch).toHaveBeenCalledTimes(3)
  expect(fetch.mock.calls.map(call => call[0])).toEqual(urls.concat(urls[0]!))
  const current = (await f.ctx.sessionVideo.list(f.session.id, f.signal)).sources
  expect(current.map(source => source.status)).toEqual(['local', 'remote-only'])
})

it('keeps provider-only playback unavailable until detection has saved a local source', async () => {
  const f = await fixture(), url = 'https://101.aigc.jubianai.net/provider-only.mp4'
  f.tool('jubian_video', { method: 'sources' }, { sources: { sources: [{ status: 'succeeded', video_url: url }] } })
  const source = (await f.ctx.sessionVideo.list(f.session.id, f.signal)).sources[0]!
  expect(source).toMatchObject({ status: 'remote-only', playbackUrl: url })
  if (source.version === null) throw Error('Provider source has no inventory version')
  const query = new URLSearchParams({ sessionId: f.session.id, sourceId: source.id, version: source.version })
  const route = f.routes.get('/api/session-video')!
  const fetch = vi.fn(); vi.stubGlobal('fetch', fetch)
  const read = vi.spyOn(f.ctx.fs, 'readByteRange'), spawn = vi.spyOn(f.ctx.subprocess, 'spawn')
  for (const method of ['GET', 'HEAD']) {
    const response = await route.fetch(new Request(`http://localhost/api/session-video?${query}`, { method }))
    expect(response.status).toBe(404)
    expect(await response.text()).toBe(method === 'HEAD' ? '' : 'Local video unavailable')
  }
  expect(fetch).not.toHaveBeenCalled(); expect(read).not.toHaveBeenCalled(); expect(spawn).not.toHaveBeenCalled()
})

it('lists a real persisted cold Session after reopening without a live owner or header cwd', async () => {
  const f = await fixture(), history = join(f.root, 'history'), id = SessionId('persisted-video-session')
  await f.ctx.plugin(JsonlPersistence, { root: history, compression: 'none' })
  const session = f.ctx.sessions.create(id)
  session.append('user/message', createUserMessage({ source: { kind: 'user' },
    content: [{ type: 'text', text: '@three-shots.mp4' }] }), { surfaceOp: 'append' })
  const before = readFileSync(f.file)
  const writer = await f.ctx.sessionPersistence.create(session.header, { inheritedEventCount: session.inheritedEventCount })
  try { await writer.append(session.snapshotEvents()) } finally { await writer.close() }
  await f.ctx.fiber.dispose()
  const { ctx } = await openFixture(f.root, {}, history)
  const query = vi.spyOn(ctx.sessionQuery, 'readSession'), resolve = vi.spyOn(ctx.fs, 'resolve')
  expect(ctx.sessions.get(id)).toBeUndefined()
  const inventory = await ctx.sessionVideo.list(id, f.signal)
  expect(query).toHaveBeenCalledExactlyOnceWith(id)
  expect(inventory).toMatchObject({ sessionId: id, complete: true, issues: [] })
  expect(inventory.sources).toHaveLength(1)
  expect(inventory.sources[0]).toMatchObject({ status: 'local', path: f.file, issue: null })
  expect(inventory.sources[0]?.playbackUrl).toContain('api/session-video?')
  expect(resolve.mock.calls[0]?.[0]).toBe('three-shots.mp4')
  expect(resolve.mock.calls[0]?.[1]?.cwd).toBe(f.root)
  expect(resolve.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal)
  expect(ctx.sessions.get(id)).toBeUndefined()
  expect(readFileSync(f.file)).toEqual(before)
})

it('reports one standard filesystem refusal without analyzing and recovers from the unchanged source', async () => {
  const f = await fixture()
  f.user('@three-shots.mp4')
  const before = readFileSync(f.file), target = await f.ctx.fs.resolve(f.file, { cwd: f.root, signal: f.signal })
  const refusal = new FsError('The recorded video cannot be read', 'FS_PERMISSION_DENIED')
  const stat = vi.spyOn(f.ctx.fs, 'stat').mockRejectedValueOnce(refusal), spawn = vi.spyOn(f.ctx.subprocess, 'spawn')
  const unavailable = await f.ctx.sessionVideo.list(f.session.id, f.signal)
  expect(stat).toHaveBeenCalledOnce()
  expect(stat.mock.calls[0]?.[0].targetKey).toBe(target.targetKey)
  expect(unavailable.sources).toHaveLength(1)
  expect(unavailable.sources[0]).toMatchObject({ status: 'missing', version: null, playbackUrl: null, issue: refusal.message })
  expect(spawn).not.toHaveBeenCalled()
  expect(readFileSync(f.file)).toEqual(before)
  stat.mockRestore()
  const restored = await f.ctx.sessionVideo.list(f.session.id, f.signal)
  expect(restored.sources[0]).toMatchObject({ id: unavailable.sources[0]?.id, status: 'local', path: f.file, issue: null })
  expect(spawn).not.toHaveBeenCalled()
  expect(readFileSync(f.file)).toEqual(before)
})

it('hides non-Error filesystem failures and restores the unchanged recorded source', async () => {
  const f = await fixture()
  f.user('@three-shots.mp4')
  const before = readFileSync(f.file), detail = 'private-provider-metadata-detail'
  const stat = vi.spyOn(f.ctx.fs, 'stat').mockRejectedValueOnce(detail)
  const spawn = vi.spyOn(f.ctx.subprocess, 'spawn')
  const unavailable = await f.ctx.sessionVideo.list(f.session.id, f.signal)
  expect(stat).toHaveBeenCalledOnce()
  expect(unavailable.sources).toMatchObject([{ status: 'missing', version: null, playbackUrl: null,
    issue: 'Recorded video is unreadable' }])
  expect(JSON.stringify(unavailable)).not.toContain(detail)
  expect(spawn).not.toHaveBeenCalled()
  expect(readFileSync(f.file)).toEqual(before)
  stat.mockRestore()
  const restored = await f.ctx.sessionVideo.list(f.session.id, f.signal)
  expect(restored.sources[0]).toMatchObject({ id: unavailable.sources[0]?.id, status: 'local', path: f.file, issue: null })
  expect(spawn).not.toHaveBeenCalled()
  expect(readFileSync(f.file)).toEqual(before)
})

it('hides non-Error executable lookup failures without caching a failed analysis', async () => {
  const f = await fixture()
  f.user('@three-shots.mp4')
  const source = (await f.ctx.sessionVideo.list(f.session.id, f.signal)).sources[0]
  if (!source?.version) throw Error('Expected a versioned recorded video')
  const before = readFileSync(f.file), detail = 'private-provider-executable-detail'
  const resolve = vi.spyOn(f.ctx.subprocess, 'resolveExecutable').mockRejectedValueOnce(detail)
  const spawn = vi.spyOn(f.ctx.subprocess, 'spawn')
  const failed = await f.ctx.sessionVideo.detect(f.session.id, source.id, source.version, f.signal)
  expect(resolve).toHaveBeenCalledOnce()
  expect(failed).toMatchObject({ state: 'failed', shots: [], durationSeconds: null, width: null, height: null,
    issue: 'Video detection failed' })
  expect(JSON.stringify(failed)).not.toContain(detail)
  expect(spawn).not.toHaveBeenCalled()
  expect(readFileSync(f.file)).toEqual(before)
  resolve.mockRestore()
  expect((await f.ctx.sessionVideo.detect(f.session.id, source.id, source.version, f.signal)).state).toBe('ready')
  expect(spawn).toHaveBeenCalledTimes(2)
  expect(readFileSync(f.file)).toEqual(before)
})
