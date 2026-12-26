/** Native Office dispatch, Session ownership and file authorization for production_check. */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFile, link, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import { FsError } from '@deepseek-ai/dsh-fs'
import { LocalFileSystem } from '@deepseek-ai/dsh-fs-local'
import { HarnessError, ToolCallId } from '@deepseek-ai/dsh-llm'
import SandboxPolicy from '@deepseek-ai/dsh-sandbox-policy'
import { Session, SessionId, SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as Native from '@deepseek-ai/dsh-tool-executor-native'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import Tools from '@deepseek-ai/dsh-tools'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import * as office from '../src/office.ts'
import * as media from '../src/production-media.ts'
import { checkShortDramaSources } from '../src/short-drama-delivery.ts'

const ffmpeg = process.env.DSH_FFMPEG_PATH ?? 'ffmpeg'
const ffprobe = process.env.DSH_FFPROBE_PATH ?? 'ffprobe'
const installed = [ffmpeg, ffprobe].every((program) => {
  try {
    execFileSync(program, ['-version'], { timeout: 5_000, stdio: 'ignore', env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot } })
    return true
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false
    throw error
  }
})

const file = '交付.mp4'
const hash = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex')
const references = [
  ['subtitles', '字幕.srt'], ['effect', '结尾.mov'], ['sound', '音效.wav'], ['music-1', '配乐.mp3'], ['music-2', '配乐二.m4a'],
] as const
const full = {
  file, subtitles: '字幕.srt', ending_effect: '结尾.mov', ending_audio: '音效.wav',
  music: ['配乐.mp3', '配乐二.m4a'], expected_music_count: 2, ending_seconds: 3,
}

function report(status: media.ProductionMediaReport['status']): media.ProductionMediaReport {
  return {
    status, sha256: hash(file), references: references.map(([role, name]) => ({ role, sha256: hash(name) })),
    durationMs: 21_000, width: 1080, height: 1920,
    checks: [{ id: 'ending-audio', status, evidence: '音频采样', advice: '核对音效' }],
    manualReview: ['复看字幕'],
  }
}

afterEach(() => { vi.restoreAllMocks() })

async function fixture(real = false) {
  const scratch = await mkdtemp(join(await realpath(tmpdir()), 'production-check-'))
  const workspace = join(scratch, '会话')
  const ctx = new Context()
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  })
  await mkdir(workspace)
  await writeFile(join(workspace, file), file)
  for (const [, name] of references) await writeFile(join(workspace, name), name)
  await ctx.plugin(SessionProjections)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(Tools)
  await ctx.plugin(Native)
  await ctx.plugin(LocalFileSystem, { cwd: scratch })
  await ctx.plugin(WorkingDirectory, { defaultDirectory: scratch })
  await ctx.plugin(LocalSubprocessRuntime)
  await ctx.plugin(SandboxPolicy, { mode: real ? 'read-only' : 'danger-full-access', workspaceRoot: scratch })
  const ffmpegPath = real ? ffmpeg : 'host-ffmpeg'
  const ffprobePath = real ? ffprobe : 'host-ffprobe'
  const plugin = ctx.plugin(office, { source: scratch, sourceRecovery: false, jianyingDraft: { ffmpegPath, ffprobePath } })
  await plugin
  const id = SessionId('production-check')
  const session = Session.create(id, undefined, { version: SESSION_FORMAT_VERSION, id, createdAt: 0, isSeeded: false, cwd: workspace })
  const agent = { id, session, ctx: ctx.plugin(() => {}).ctx } as Agent
  await ctx.agents.register(agent)
  session.append('turn/start', { turn: 4 })
  const decode = vi.spyOn(media, 'verifyProductionMedia')
  if (!real) {
    vi.spyOn(ctx.subprocess, 'resolveExecutable').mockImplementation(async name => name)
    decode.mockResolvedValue(report('pass'))
  }
  let sequence = 0
  const call = (args: object = { file }, withAgent = true, signal = new AbortController().signal) =>
    executeModelToolFixture(ctx, {
      name: 'production_check', arguments: args, signal, callId: ToolCallId('check-' + String(++sequence)),
      ...(withAgent ? { agent } : {}),
    })
  return { ctx, plugin, scratch, workspace, session, call, decode }
}

it('registers once with Office and binds the episode and every reference to the active turn and Host decoders', async () => {
  const f = await fixture()
  expect(f.ctx.tools.schemas().filter(item => item.name === 'production_check')).toHaveLength(1)
  const result = await f.call({ ...full, file: join(f.workspace, file) })
  expect(result.isError).toBe(false)
  expect(result.value).toMatchObject({
    status: 'review', file, callId: 'check-1', turn: 4, sha256: hash(file), endingSeconds: 3,
    references: references.map(([role, name]) => ({ role, file: name, sha256: hash(name) })),
    manualReview: ['复看字幕'],
  })
  expect(result.value).toHaveProperty('checks', expect.arrayContaining([expect.objectContaining({ id: 'sources', status: 'review' })]))
  expect(result.content).toEqual([{ type: 'text', text: JSON.stringify(result.value) }])
  expect(f.decode).toHaveBeenCalledWith(expect.objectContaining({
    root: f.workspace, file: join(f.workspace, file), subtitles: join(f.workspace, full.subtitles),
    endingEffect: join(f.workspace, full.ending_effect), endingAudio: join(f.workspace, full.ending_audio),
    expectedMusicCount: 2,
    music: full.music.map(name => join(f.workspace, name)), endingSeconds: 3, ffmpeg: 'host-ffmpeg', ffprobe: 'host-ffprobe',
  }))
  await f.plugin.dispose()
  expect(f.ctx.tools.schemas().some(item => item.name === 'production_check')).toBe(false)
})

it('preserves measured failure and requests missing references without silently reading defaults', async () => {
  const f = await fixture()
  f.decode.mockResolvedValueOnce(report('fail')).mockResolvedValueOnce({ ...report('review'), references: [] })
  const failure = await f.call(full)
  expect(failure).toMatchObject({ isError: false, value: { status: 'fail', checks: [
    { status: 'fail', evidence: '音频采样' }, { id: 'sources', status: 'review' },
  ] } })
  expect(failure.value).toHaveProperty('next', expect.stringContaining('修正'))
  const review = await f.call()
  expect(review).toMatchObject({ isError: false, value: { status: 'review', callId: 'check-2', references: [] } })
  expect(review.value).not.toHaveProperty('endingSeconds')
  expect(review.value).toHaveProperty('next', expect.stringContaining('补齐'))
  expect(f.decode.mock.calls[1]?.[0]).not.toHaveProperty('endingEffect')
  expect(f.decode.mock.calls[1]?.[0]).not.toHaveProperty('music')
})

it('rejects model-supplied programs, roots, verdicts and invalid limits before opening files', async () => {
  const f = await fixture()
  const read = vi.spyOn(f.ctx.fs, 'readByteRange')
  for (const invalid of [{ ffmpeg: 'fake' }, { ffprobe: 'fake' }, { root: f.scratch }, { status: 'pass' },
    { expected_music_count: 0 }, { expected_music_count: 9 }, { expected_music_count: 1.5 },
    { sources: [{ shot: -1, file }] }, { sources: [{ shot: 1, file }, { shot: 1, file }] },
    { music: [] }, { music: Array(9).fill('x.mp3') }, { ending_seconds: 0, ending_audio: 'a.wav' },
    { ending_seconds: 0.1 }, { ending_seconds: 16 }, { file: 'list.m3u8' }]) {
    expect(await f.call({ file, ...invalid })).toMatchObject({ isError: true, error: { info: { name: 'ToolArgsError', code: 'INVALID_ARGS' } } })
  }
  expect(read).not.toHaveBeenCalled()
  expect(f.decode).not.toHaveBeenCalled()
})

it('requires a registered Agent and an open turn, and rejects a receipt that crossed into a new turn', async () => {
  const f = await fixture()
  const closed = { isError: true, error: { info: { name: 'ToolContextUnavailableError', code: 'TOOL_CONTEXT_UNAVAILABLE' } } }
  expect(await f.call(full, false)).toMatchObject(closed)
  f.session.append('turn/end', { turn: 4, reason: { kind: 'completed' } })
  expect(await f.call(full)).toMatchObject(closed)
  expect(f.decode).not.toHaveBeenCalled()
  f.session.append('turn/start', { turn: 5 })
  f.decode.mockImplementationOnce(async () => {
    f.session.append('turn/end', { turn: 5, reason: { kind: 'completed' } })
    f.session.append('turn/start', { turn: 6 })
    return report('pass')
  })
  expect(await f.call(full)).toMatchObject(closed)
})

it('resolves relative arguments under the live directory and refuses a directory change during reading', async () => {
  const f = await fixture()
  const cwd = join(f.workspace, '导出')
  await mkdir(cwd)
  await copyFile(join(f.workspace, file), join(cwd, file))
  f.session.append('working-directory/change', { cwd })
  f.decode.mockResolvedValueOnce({ ...report('review'), references: [] })
  expect(await f.call()).toMatchObject({ isError: false, value: { file: join('导出', file) } })
  const original = f.ctx.fs.readByteRange.bind(f.ctx.fs)
  vi.spyOn(f.ctx.fs, 'readByteRange').mockImplementationOnce(async (...input) => {
    const bytes = await original(...input)
    f.session.append('working-directory/change', { cwd: f.workspace })
    return bytes
  })
  expect(await f.call()).toMatchObject({ isError: true, error: { info: { code: 'TOOL_CONTEXT_UNAVAILABLE' } } })
  expect(f.decode).toHaveBeenCalledOnce()
})

it('rejects outside paths, URIs, hard links and hostless mappings even when sandbox access is unrestricted', async () => {
  const f = await fixture()
  const outside = join(f.scratch, 'outside.mp4')
  await writeFile(outside, 'outside')
  await link(outside, join(f.workspace, 'inside.mp4'))
  const read = vi.spyOn(f.ctx.fs, 'readByteRange')
  const denied = { isError: true, error: { info: { name: 'FsError', code: 'FS_SANDBOX_DENIED' } } }
  for (const path of [outside, '../outside.mp4', 'inside.mp4', 'file:///outside.mp4', 'https://localhost/film.mp4',
    '\\\\share\\film.mp4', 'x.mp4:stream.mp4', 'a\0.mp4']) {
    expect(await f.call({ file: path })).toMatchObject(denied)
  }
  expect(read).not.toHaveBeenCalled()
  for (const override of [{ subtitles: '../outside.srt' }, { ending_effect: outside }, { ending_audio: 'file:///x.wav' }, { music: [outside] },
    { sources: [{ shot: 1, file: outside }] }, { source_record: '../outside.source-record.json' }]) {
    expect(await f.call({ file, ...override })).toMatchObject(denied)
  }
  vi.spyOn(f.ctx.fs, 'processPathFromHostPath').mockReturnValue(undefined)
  expect(await f.call()).toMatchObject(denied)
  expect(f.decode).not.toHaveBeenCalled()
})

it.skipIf(process.platform === 'win32')('rejects links in a file and in a parent directory before content access', async () => {
  const f = await fixture()
  await symlink(join(f.workspace, file), join(f.workspace, 'alias.mp4'))
  await symlink(f.scratch, join(f.workspace, 'alias'))
  const read = vi.spyOn(f.ctx.fs, 'readByteRange')
  for (const path of ['alias.mp4', join('alias', '会话', file)]) {
    expect(await f.call({ file: path })).toMatchObject({ isError: true, error: { info: { code: 'FS_SANDBOX_DENIED' } } })
  }
  expect(read).not.toHaveBeenCalled()
  expect(f.decode).not.toHaveBeenCalled()
})

it('does not decode when filesystem read permission is denied halfway into a reference', async () => {
  const f = await fixture()
  await writeFile(join(f.workspace, full.ending_audio), Buffer.alloc(1024 ** 2 + 1))
  const original = f.ctx.fs.readByteRange.bind(f.ctx.fs)
  vi.spyOn(f.ctx.fs, 'readByteRange').mockImplementation(async (target, range, signal) => {
    if (range.offset > 0) throw new FsError('Read refused', 'FS_PERMISSION_DENIED')
    return await original(target, range, signal)
  })
  expect(await f.call(full)).toMatchObject({ isError: true, error: { info: { name: 'FsError', code: 'FS_PERMISSION_DENIED' } } })
  expect(f.decode).not.toHaveBeenCalled()
})

it('rejects self-comparison, reported bytes that differ from permitted bytes and a replaced file at the same path', async () => {
  const f = await fixture()
  expect(await f.call({ file, ending_effect: file })).toMatchObject({ isError: true, error: { info: { code: 'INVALID_ARGS' } } })
  const stale = { isError: true, error: { info: { name: 'FsError', code: 'FS_STALE_VERSION' } } }
  f.decode.mockResolvedValueOnce({ ...report('pass'), sha256: hash('other') })
    .mockResolvedValueOnce({ ...report('pass'), references: [] })
    .mockImplementationOnce(async () => {
      await writeFile(join(f.workspace, file), 'new export')
      return report('pass')
    })
  for (let i = 0; i < 3; i++) expect(await f.call(full)).toMatchObject(stale)
})

it('preserves typed decoding errors and stops checking after caller cancellation', async () => {
  const f = await fixture()
  f.decode.mockRejectedValueOnce(new HarnessError('无法解码', 'MEDIA_REVIEW_VIDEO'))
  const failed = await f.call(full)
  expect(failed).toMatchObject({ isError: true, error: { info: { code: 'MEDIA_REVIEW_VIDEO' } } })
  expect(failed.content.at(-1)).toHaveProperty('text', expect.stringContaining('review'))
  const control = new AbortController()
  f.decode.mockImplementationOnce(async () => {
    control.abort()
    return report('pass')
  })
  expect(await f.call(full, true, control.signal)).toMatchObject({ isError: true, error: { info: { name: 'AbortError' } } })
})

it('waits for decoder teardown when the Office scope unloads', async () => {
  const f = await fixture()
  const started = Promise.withResolvers<boolean>()
  const stopped = Promise.withResolvers<boolean>()
  const release = Promise.withResolvers<boolean>()
  f.decode.mockImplementationOnce(async ({ signal }) => {
    if (!signal) throw new Error('Missing cancellation signal')
    signal.addEventListener('abort', () => { stopped.resolve(true) }, { once: true })
    started.resolve(true)
    await release.promise
    signal.throwIfAborted()
    return report('pass')
  })
  const pending = f.call(full)
  await started.promise
  let disposed = false
  const disposing = f.plugin.dispose().then(() => { disposed = true })
  await stopped.promise
  expect(disposed).toBe(false)
  release.resolve(true)
  await disposing
  expect(await pending).toMatchObject({ isError: true, error: { info: { code: 'TOOL_CONTEXT_UNAVAILABLE' } } })
})

it('requires the current movie and the complete ordered selection before accepting a source match', () => {
  const selected = [7, 11].map(shot => ({ shot, sha256: hash(String(shot)) }))
  const receipt = {
    version: 1, episode: '01', output: { path: join(tmpdir(), file), sha256: hash(file), duration_seconds: 3 },
    delivery_inputs: { timeline_sha256: hash('timeline'), subtitle_sha256: hash('captions'), master_audio_sha256: hash('master'),
      videos: selected },
    inputs: selected.map(item => item.sha256), input_files: selected.map(item => ({ path: join(tmpdir(), `${item.shot}.mp4`), sha256: item.sha256 })),
  }
  const record = JSON.stringify(receipt)
  const compare = (input: string, list = selected) => checkShortDramaSources(input, hash(file), list).status
  expect(compare(record)).toBe('pass')
  expect(compare(record, selected.slice(1))).toBe('review')
  expect(compare(record, selected.toReversed())).toBe('fail')
  const reversed = JSON.stringify({ ...receipt, inputs: receipt.inputs.toReversed() })
  expect(compare(reversed)).toBe('fail')
  expect(compare(reversed, selected.toReversed())).toBe('pass')
  expect(compare('{')).toBe('review')
  expect(compare('{}')).toBe('review')
  expect(compare(JSON.stringify({ ...receipt, inputs: [hash('different')] }))).toBe('review')
  expect(checkShortDramaSources(record, hash('replacement'), selected).status).toBe('fail')
})

it('reads native consumption order independently of shot sorting, ending assets, encoded segments and QA references', () => {
  const first = hash('first'), second = hash('second'), output = hash(file)
  const videos = [{ shot: 1, sha256: first }, { shot: 2, sha256: second }]
  const compare = (inputs: string[], selected = videos) => checkShortDramaSources(JSON.stringify({
    version: 1, episode: '01', output: { path: join(tmpdir(), file), sha256: output, duration_seconds: 3 },
    delivery_inputs: { timeline_sha256: hash('timeline'), subtitle_sha256: hash('captions'), master_audio_sha256: hash('master'), videos },
    inputs, input_files: videos.map(item => ({ path: join(tmpdir(), `${item.shot}.mp4`), sha256: item.sha256 })),
  }), output, selected).status
  const pairs = [second, hash('segment B'), first, hash('segment A')]
  const tail = [hash('subtitled'), output, hash('plan'), hash('text'), hash('resolved'), hash('qa'), first, second]
  for (const inputs of [[...pairs, ...tail], [hash('effect'), ...pairs, hash('ending'), ...tail]]) {
    expect(compare(inputs)).toBe('fail')
    expect(compare(inputs, videos.toReversed())).toBe('pass')
  }
  expect(compare([...pairs, hash('no output anchor')])).toBe('review')
  expect(compare([first, second, hash('unknown'), first, ...tail])).toBe('review')
  expect(compare([...pairs, hash('subtitled'), output, hash('unrecognized'), output])).toBe('review')
})

it('uses a verified picture clock to distinguish shots sharing an original and leaves ambiguous cuts open', () => {
  const original = hash('shared'), output = hash(file)
  const videos = [1, 2].map(shot => ({ shot, sha256: original }))
  const clock = {
    status: 'verified_cfr', evidence: 'verified_segment_frames_and_output_pts', fps: 24,
    body_end_frame: 48, body_end_us: 2000000, total_frames: 48,
    clips: videos.map(({ shot }, i) => ({
      shot, start_frame: 24 * i, end_frame: 24 * (i + 1), start_us: i * 1000000, duration_us: 1000000,
    })),
  }
  const compare = (picture_clock?: typeof clock, selected = videos) => checkShortDramaSources(JSON.stringify({
    version: 1, episode: '01', output: { path: join(tmpdir(), file), sha256: output, duration_seconds: 2 },
    delivery_inputs: { timeline_sha256: hash('timeline'), subtitle_sha256: hash('captions'), master_audio_sha256: hash('master'),
      videos, picture_clock },
    inputs: [original, hash('segment A'), original, hash('segment B'), hash('subtitled'), output],
    input_files: [{ path: join(tmpdir(), 'shared.mp4'), sha256: original }],
  }), output, selected).status
  expect(compare()).toBe('review')
  expect(compare(clock)).toBe('pass')
  expect(compare(clock, videos.toReversed())).toBe('fail')
  expect(compare({ ...clock, total_frames: 72 })).toBe('review')
  expect(compare({ ...clock, clips: clock.clips.toReversed() })).toBe('review')
})

it.runIf(installed)('checks script and recorded exports through Office without inferring a source or following receipt paths', async () => {
  const f = await fixture(true)
  const generate = (...args: string[]) => execFileSync(ffmpeg, ['-nostdin', '-v', 'error', '-n', ...args],
    { cwd: f.workspace, timeout: 8000, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot } })
  const source = 'shot.mp4', movie = 'copy.mov', receipt = movie + '.source-record.json'
  generate('-f', 'lavfi', '-i', 'color=c=blue:s=160x96:r=24:d=3', '-c:v', 'mpeg4', source)
  generate('-i', source, '-f', 'lavfi', '-i', 'anoisesrc=d=3:a=0.3:r=16000:seed=1', '-c:v', 'copy', '-c:a', 'aac', movie)
  await copyFile(join(f.workspace, movie), join(f.workspace, file))
  const actual = await readFile(join(f.workspace, movie))
  const result = await f.call()
  expect(result.isError).toBe(false)
  expect(result.value).toMatchObject({ status: 'review', file, sha256: hash(actual), turn: 4, references: [] })
  expect(result.value).toHaveProperty('checks', expect.arrayContaining([
    expect.objectContaining({ id: 'media', status: 'pass' }), expect.objectContaining({ id: 'music', status: 'review' }),
    expect.objectContaining({ id: 'sources', status: 'review' }), expect.objectContaining({ id: 'ending', status: 'review' }),
  ]))
  const sha256 = hash(await readFile(join(f.workspace, source)))
  const outside = join(f.scratch, 'not-a-readable-path.mp4')
  const record = JSON.stringify({
    version: 1, episode: '01', output: { path: join(f.workspace, movie), sha256: hash(actual), duration_seconds: 3 },
    delivery_inputs: { timeline_sha256: hash('timeline'), subtitle_sha256: hash('captions'), master_audio_sha256: hash('master'),
      videos: [{ shot: 7, sha256 }] },
    inputs: [sha256], input_files: [{ path: outside, sha256 }],
  })
  await writeFile(join(f.workspace, receipt), record)
  const options = { file: movie, source_record: receipt, sources: [{ shot: 7, file: source }], ending_seconds: 0 }
  const checked = await f.call(options)
  expect(checked.value).toMatchObject({ references: [{ role: 'source-record', sha256: hash(record) }, { role: 'shot-7', sha256 }] })
  expect(checked.value).toHaveProperty('checks', expect.arrayContaining([expect.objectContaining({ id: 'sources', status: 'pass' })]))
  expect(JSON.stringify(checked.content)).not.toContain(outside)
  await writeFile(join(f.workspace, source), 'changed bytes at the same path')
  const changed = await f.call(options)
  expect(changed.value).toHaveProperty('status', 'fail')
  expect(changed.value).toHaveProperty('checks', expect.arrayContaining([expect.objectContaining({ id: 'sources', status: 'fail' })]))
  expect(JSON.stringify(changed.content)).toContain('镜头 7')
  expect(await readFile(join(f.workspace, file))).toEqual(actual)
  expect(await readFile(join(f.workspace, movie))).toEqual(actual)
}, 15_000)
