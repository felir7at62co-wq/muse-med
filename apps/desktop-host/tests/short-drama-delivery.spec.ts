/** Formal episode deliveries cannot bypass the current render/draft artifact binding. */
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import AgentRegistry, { AgentModel, modelSelectionProjectionDefinition, type Agent } from '@deepseek-ai/dsh-agent'
import { unsupportedInbox } from '@deepseek-ai/dsh-agent-loop-testkit'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { createScope, type Scope } from '@deepseek-ai/dsh-scope'
import { Session, SessionId, SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import Tools, { defineTool } from '@deepseek-ai/dsh-tools'
import { TOOL_BODY_META_KEY } from '@deepseek-ai/dsh-tools/pipeline'
import { createToolResultMessage, createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import SandboxPolicy from '@deepseek-ai/dsh-sandbox-policy'
import * as Present from '@deepseek-ai/dsh-tool-present'
import * as EditingPolicy from '../src/editing-policy.ts'
import { validateShortDramaDelivery } from '../src/short-drama-delivery.ts'
import { LISTENING_PENDING, verifyEpisodeContentReview, type ContentReviewVerifier } from '@deepseek-ai/dsh-tool-episode-render/delivery'
import { contentListeningQuestion } from '../../../packages/drama/tool-episode-render/src/content-listening.ts'
import { contentReviewFixture } from '../../../packages/drama/tool-episode-render/tests/content-review-fixture.ts'
import { draftFontFixture } from '../../../packages/drama/tool-episode-render/tests/draft-font-fixture.ts'
import { installReviewState, reviewEvidenceJson, saveReview, VideoReviewId, type VideoReview } from '../../../packages/perception/tool-video-inspect/src/review-state.ts'
import { installSourceQaState } from '../../../packages/perception/tool-video-inspect/src/source-qa-state.ts'

const cleanups: Array<() => Promise<unknown>> = []
const signal = new AbortController().signal
const sha = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex')
// Pure file-binding cases substitute the independent observation verifier; Loader cases use the real Host.
const verifiedContent: ContentReviewVerifier = async () => {}
const fileFailure = vi.hoisted(() => ({ path: undefined as string | undefined,
  resolveFailure: undefined as { path: string; reason: unknown } | undefined,
  redirectedRealpath: undefined as { path: string; target: string } | undefined,
  rewriteBeforeRead: undefined as string | undefined, invalidStream: undefined as string | undefined,
  stringStream: undefined as string | undefined, readPaths: [] as string[] }))
vi.mock('node:fs/promises', async () => {
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  return { ...actual, lstat: async (...args: Parameters<typeof actual.lstat>) => {
    if (args[0] === fileFailure.path) throw Object.assign(new Error('permission denied for test input'), { code: 'EACCES' })
    return await actual.lstat(...args)
  }, realpath: async (...args: Parameters<typeof actual.realpath>) => {
    if (fileFailure.resolveFailure?.path === args[0]) throw fileFailure.resolveFailure.reason
    if (fileFailure.redirectedRealpath?.path === args[0]) return fileFailure.redirectedRealpath.target
    return await actual.realpath(...args)
  }, readFile: async (...args: Parameters<typeof actual.readFile>) => {
    if (args[0] === fileFailure.rewriteBeforeRead) {
      fileFailure.rewriteBeforeRead = undefined
      await actual.appendFile(args[0], ' ')
    }
    return await actual.readFile(...args)
  } }
})
vi.mock('node:fs', async () => {
  const actual = await vi.importActual<typeof import('node:fs')>('node:fs')
  const { Readable } = await import('node:stream')
  return { ...actual, createReadStream: (...args: Parameters<typeof actual.createReadStream>) => {
    fileFailure.readPaths.push(String(args[0]))
    if (args[0] === fileFailure.invalidStream) return Readable.from([{ invalidChunk: true }])
    if (args[0] === fileFailure.stringStream) return Readable.from([actual.readFileSync(args[0], 'utf8')])
    return actual.createReadStream(...args)
  } }
})
let serial = 0
afterEach(async () => {
  fileFailure.resolveFailure = undefined
  fileFailure.redirectedRealpath = undefined
  fileFailure.readPaths.length = 0
  vi.unstubAllEnvs()
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

interface FixtureSource {
  delivery_inputs: {
    timeline_sha256: string
    videos: Array<{ shot: number; sha256: string }>
    source_qa_sha256?: string
    subtitle_visual_verification?: {
      report_path: string
      report_sha256: string
      delivery: { width: number; height: number; fps: number }
      visual: Record<string, number | string>
    }
  }
  input_files: Array<{ path: string; sha256: string | null }>
  inputs: string[]
}
interface FixtureLayout {
  delivery_size: { width: number; height: number }
  entries: Array<{ selected_fonts: string[]; fontselect_trace: string[] }>
}
interface FixtureTimeline { delivery: { width: number; height: number; fps: number } }
interface FixtureDraft { timeline_sha256: string; materials: Array<{ path: string; sha256: string }> }
const readFixture = async <T>(path: string): Promise<T> => JSON.parse(await readFile(path, 'utf8')) as T

const baseFont = 'Zhuque Fangsong (technical preview)', alternateFont = 'Noto Sans CJK SC'
const subtitleStyle = (font_family: string) => ({ schema_version: 1, reference_width: 480, reference_height: 854,
  font_size_px: font_family === alternateFont ? 40 : 46, outline_px: 1.25, center_y_ratio: 0.736747073, max_width_ratio: 0.9, font_family })

async function fixture(videoCount = 1, episodeParent = '视频',
  fonts: { project?: string; timeline?: string; render?: string; draft?: string } = {},
  canvas = { width: 480, height: 854, fps: 24 },
  parent = tmpdir(),
) {
  const root = await mkdtemp(join(parent, 'muse-short-drama-delivery-'))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  const project = join(root, 'short-drama'), episode = join(project, episodeParent, '第41集')
  const video = join(episode, '01_可交付视频', '第41集.mp4'), working = join(project, 'exports', '41.mp4')
  const draft = join(episode, '02_剪映草稿', '第41集')
  const timeline = join(project, 'editing', '41-timeline.json'), subtitle = join(project, 'editing', '41.srt')
  const master = join(project, 'audio', '41.wav'), sourceVideo = join(project, 'video', '41', 'shot_001.mp4')
  for (const file of [video, working, join(draft, 'draft_content.json'), timeline, master, sourceVideo]) await mkdir(dirname(file), { recursive: true })
  const json = async (path: string, value: unknown) => { await writeFile(path, JSON.stringify(value)); return sha(await readFile(path)) }
  await json(join(project, 'project_config.json'), { jubian_script_id: 5933,
    ...(fonts.project === undefined ? {} : { project_bible: { delivery: { subtitle_visual: subtitleStyle(fonts.project) } } }) })
  await writeFile(video, 'candidate-video'); await writeFile(working, 'candidate-video')
  const sourceVideos = Array.from({ length: videoCount }, (_, index) => join(project, 'video', '41', `shot_${String(index + 1).padStart(3, '0')}.mp4`))
  await Promise.all(sourceVideos.map((file, index) => writeFile(file, index === 0 ? 'current-source' : `current-source-${index + 1}`)))
  await writeFile(master, 'current-voice')
  await json(timeline, { delivery: { ...canvas,
    ...(fonts.timeline === undefined ? {} : { subtitle_visual: subtitleStyle(fonts.timeline) }) },
  clips: sourceVideos.map((_, index) => ({ shot: index + 1, start_us: index * 2000000 / videoCount,
    duration_us: 2000000 / videoCount })) })
  await writeFile(subtitle, '1\n00:00:00,000 --> 00:00:01,000\n现在回去\n')
  const paths = [timeline, subtitle, master, ...sourceVideos]
  const inputs = await Promise.all(paths.map(async path => ({ path, sha256: sha(await readFile(path)) })))
  const selected = sourceVideos.map((_, index) => ({ shot: index + 1, sha256: inputs[index + 3]!.sha256 }))
  const layout = join(project, 'editing', '41-layout.json'), font = fonts.render ?? baseFont
  const face = font === alternateFont ? 'NotoSansCJKsc-Regular' : 'ZhuqueFangsong-Regular'
  const layoutSha = await json(layout, { schema_version: 1, status: 'measured', requested_font: font, delivery_size: { width: canvas.width, height: canvas.height }, entries: [
    { status: 'measured', fits_available_width: true, selected_fonts: [face],
      fontselect_trace: [`fontselect: (${font}, 400, 0) -> /fonts/${face}, 0, ${face}`] }] })
  const sourceQa = sha('fixture-source-qa-summary')
  const sourcePath = `${working}.source-record.json`
  const renderSha = await json(sourcePath, { version: 1, episode: '41', output: { path: working, sha256: sha('candidate-video'), duration_seconds: 2 },
    delivery_inputs: { timeline_sha256: inputs[0]!.sha256, subtitle_sha256: inputs[1]!.sha256,
      master_audio_sha256: inputs[2]!.sha256, videos: selected, source_qa_sha256: sourceQa,
      subtitle_visual_verification: { version: 1, subtitle_sha256: inputs[1]!.sha256, report_path: layout, report_sha256: layoutSha,
        delivery: canvas, visual: subtitleStyle(font),
        requested_font: font, checks: ['subtitle_display_text', 'subtitle_display_width', 'subtitle_display_font'].map(id => ({ id, ok: true })) } },
    input_files: [...inputs, { path: layout, sha256: layoutSha }], inputs: [...selected.map(row => row.sha256), sourceQa] })
  const native = ['draft_content.json', 'draft_meta_info.json']
  for (const name of native) await json(join(draft, name), { tracks: [], marker: name })
  const draftFont = await draftFontFixture(root, draft, fonts.draft ?? font)
  draftFont.content.materials.texts[0]!.content = JSON.stringify({ ...draftFont.subtitle, text: '现在回去' })
  Object.assign(draftFont.content.tracks[1]!.segments[0]!, { target_timerange: { start: 0, duration: 1_000_000 } })
  await draftFont.saveContent()
  vi.stubEnv('MUSE_FONTS_DIR', draftFont.input.fontsDir)
  const fontSnapshot = join(draft, 'muse-original-draft-content.json')
  await writeFile(fontSnapshot, await readFile(draftFont.contentPath))
  const draftSource = join(draft, 'muse-episode-source.json')
  const mix = join(draft, 'rendered_mix.wav')
  await writeFile(mix, 'rendered-audio')
  const mixFile = { path: mix, sha256: sha(await readFile(mix)) }
  const draftSha = await json(draftSource, { version: 1, episode: '41', audio_mode: 'independent',
    timeline_sha256: inputs[0]!.sha256, subtitle_sha256: inputs[1]!.sha256, master_audio_sha256: inputs[2]!.sha256,
    videos: selected, subtitle_font: draftFont.source.subtitle_font, track_verification: 'independent-v1',
    files: [...await Promise.all(native.map(async path => ({ path, sha256: sha(await readFile(join(draft, path))) }))),
      draftFont.source.files[0]], materials: [...inputs, ...draftFont.source.materials, mixFile],
    rendered_mix: { ...mixFile, source_mp4_sha256: sha('candidate-video'), schema_version: 1,
      pcm_sha256: sha('samples'), sample_count: 96000, duration_us: 2000000, sample_rate: 48000, channels: 2 } })
  const receipt = join(episode, '成片与草稿回执.json')
  const review = await contentReviewFixture({ project, episode: '41', output: working, duration: 2,
    sources: sourceVideos.map((path, index) => ({ shot: index + 1, path, duration: 2 / videoCount })) })
  if (videoCount > 1) {
    const observed = await readFixture<{ frames: Array<{ id: string; decoded_time: number }> }>(
      review.entry.content_review.output.inspection.path)
    observed.frames.push({ id: 'join-before', decoded_time: 0.9 }, { id: 'join-after', decoded_time: 1.1 })
    observed.frames.sort((left: { decoded_time: number }, right: { decoded_time: number }) => left.decoded_time - right.decoded_time)
    review.entry.content_review.output.inspection.sha256 = await json(review.entry.content_review.output.inspection.path, observed)
    for (const check of review.entry.content_review.output.checks) check.frame_ids.push('join-before', 'join-after')
    await json(review.path, review.document)
  }
  const content = await verifyEpisodeContentReview({ project, episode: '41', output: working,
    outputSha256: sha('candidate-video'), duration: 2,
    sources: selected.map(row => ({ ...row, duration: 2 / videoCount })), cuts: videoCount > 1 ? [1] : [], verifier: verifiedContent })
  await json(receipt, { version: 1, status: 'candidate', episode: '41', video, draft, sha256: sha('candidate-video'),
    working_output: working, render_source_sha256: renderSha, draft_source_sha256: draftSha,
    draft_font: { snapshot_path: fontSnapshot, snapshot_sha256: sha(await readFile(fontSnapshot)) },
    content_review: content, wholeEpisodeContentAccepted: false })
  return { root, project, episode, video, working, draft, timeline, subtitle, master, sourceVideo,
    receipt, sourcePath, draftSource, layout, json, review, font: draftFont, fontSnapshot }
}

it('checks editable dialogue against display SRT even with consistent local hashes', async () => {
  const files = await fixture(1, '视频', { project: alternateFont, render: alternateFont }, { width: 1080, height: 1920, fps: 30 })
  const host = await formalHost(files)
  const entry = { episode: 41, video: files.working, draft: join(files.draft, 'draft_content.json') }
  const verify = () => host.ctx.serial('deliverables/verify-human-candidate', entry, files.project, 5933, signal)
  const source = await readFixture<FixtureSource>(files.sourcePath)
  const draft = await readFixture<FixtureDraft & { files: Array<{ path: string; sha256: string }> }>(files.draftSource)
  const original = '1\n00:00:00,010 --> 00:00:01,010\n比例3.5%\n'
  await writeFile(files.subtitle, original)
  const subtitleHash = sha(original)
  source.input_files.find(row => row.path === files.subtitle)!.sha256 = subtitleHash
  draft.materials.find(row => row.path === files.subtitle)!.sha256 = subtitleHash
  const visual = source.delivery_inputs.subtitle_visual_verification
  await files.json(files.sourcePath, { ...source, delivery_inputs: { ...source.delivery_inputs, subtitle_sha256: subtitleHash,
    subtitle_visual_verification: { ...visual, subtitle_sha256: subtitleHash } } })
  const save = async (text: string, start = 0, duration = 1_000_000) => {
    files.font.content.materials.texts[0]!.content = JSON.stringify({ ...files.font.subtitle, text })
    Object.assign(files.font.content.tracks[1]!.segments[0]!, { target_timerange: { start, duration } })
    await files.font.saveContent()
    draft.files.find(file => file.path === 'draft_content.json')!.sha256 = sha(await readFile(entry.draft))
    await files.json(files.draftSource, { ...draft, subtitle_sha256: subtitleHash })
  }
  await save('比例3.5%')
  expect(await verify()).toBe(true)
  await save('比例3 5%')
  await expect.soft(verify()).rejects.toThrow('字幕正文')
  await save('比例3.5%', 500_000)
  await expect.soft(verify()).rejects.toThrow('字幕时间')
  await save('比例3.5%', 0, 400_000)
  await expect.soft(verify()).rejects.toThrow('字幕时间')
  await save('比例3.5%', 0, 0)
  await expect(verify()).rejects.toThrow('字幕时间缺失')
  Object.assign(files.font.content, { fps: 60 })
  await save('比例3.5%', 30_000)
  await expect(verify()).rejects.toThrow('超过一帧')
  await save('比例3.5%', 16_667)
  expect(await verify()).toBe(true)
  expect(host.sent).toEqual([])
})

it('binds the unchanged source, normalized display and draft SRT independently', async () => {
  const files = await fixture(1, '视频', { project: alternateFont, render: alternateFont }, { width: 1080, height: 1920, fps: 30 })
  const host = await formalHost(files)
  const entry = { episode: 41, video: files.working, draft: join(files.draft, 'draft_content.json') }
  const verify = () => host.ctx.serial('deliverables/verify-human-candidate', entry, files.project, 5933, signal)
  const source = await readFixture<FixtureSource>(files.sourcePath)
  const draft = await readFixture<FixtureDraft>(files.draftSource)
  const display = join(files.project, 'exports', '.render_cache', '41', 'subtitle-display-local', '41.srt')
  const retained = join(files.draft, '41.srt')
  const rendered = await readFile(files.subtitle, 'utf8')
  const original = rendered.replace('现在回去', '现在回去！')
  await mkdir(dirname(display), { recursive: true })
  await writeFile(display, rendered)
  await writeFile(retained, rendered)
  await writeFile(files.subtitle, original)
  const raw = { path: files.subtitle, sha256: sha(original) }
  const cached = { path: display, sha256: sha(rendered) }
  const other = source.input_files.filter(file => file.path !== files.subtitle)
  const save = (inputs: FixtureSource['input_files'], mode = 'external') => files.json(files.sourcePath,
    { ...source, input_files: [...other, ...inputs], delivery_inputs: { ...source.delivery_inputs, subtitle_display: mode } })
  const materials = draft.materials.map(file => file.path === files.subtitle ? { ...file, path: retained } : file)
  await files.json(files.draftSource, { ...draft, materials })
  await save([raw, cached])
  expect(await verify()).toBe(true)
  await writeFile(files.subtitle, original.replace('！', '。'))
  await expect(verify()).rejects.toThrow('原字幕或显示字幕已变化')
  const changed = original.replace('回去', '回来')
  await writeFile(files.subtitle, changed)
  await save([{ ...raw, sha256: sha(changed) }, cached])
  await expect(verify()).rejects.toThrow('规范化后与显示 SRT 不符')
  await writeFile(files.subtitle, original)
  await save([cached])
  await expect(verify()).rejects.toThrow('原字幕摘要绑定')
  await save([raw])
  await expect(verify()).rejects.toThrow('实际显示字幕回执')
  await save([raw, { ...cached, path: display.replace('41.srt', '42.srt') }])
  await expect(verify()).rejects.toThrow('实际显示字幕回执')
  await save([raw, cached], 'overlay')
  await expect(verify()).rejects.toThrow('覆盖字幕')
  await save([raw, cached])
  await writeFile(display, changed)
  await expect(verify()).rejects.toThrow('原字幕或显示字幕已变化')
  await writeFile(display, rendered)
  await writeFile(retained, changed)
  await expect(verify()).rejects.toThrow('草稿保留的显示字幕已变化')
  await rename(display, display + '.stale')
  await expect(verify()).rejects.toThrow('字幕文件缺失')
  expect(host.sent).toEqual([])
})

async function expectCandidateIssue(check: Promise<unknown>, message: RegExp) {
  await expect(check).rejects.toMatchObject({ name: 'CandidateEvidenceError' })
  await expect(check).rejects.toThrow(message)
}

it('accepts both spellings of the assigned project while refusing paths outside it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'muse-short-drama-alias-'))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  const directory = join(root, 'physical')
  const alias = join(root, 'declared')
  const linkKind = process.platform === 'win32' ? 'junction' : 'dir'
  await mkdir(directory)
  await symlink(directory, alias, linkKind)
  const files = await fixture(1, '视频', {}, { width: 1080, height: 1920, fps: 30 }, alias)
  const host = await formalHost(files)
  const entry = { episode: 41, video: files.working, draft: join(files.draft, 'draft_content.json') }
  const verify = (candidate = entry) => host.ctx.serial('deliverables/verify-human-candidate', candidate, files.project, 5933, signal)
  expect(await realpath(files.project)).not.toBe(files.project)
  await expect(verify()).resolves.toBe(true)

  const source = await readFixture<FixtureSource>(files.sourcePath)
  const subtitle = source.input_files.find(row => row.path === files.subtitle)!
  subtitle.path = await realpath(subtitle.path)
  source.delivery_inputs.subtitle_visual_verification!.report_path = await realpath(files.layout)
  await files.json(files.sourcePath, source)
  await expect(verify({ ...entry, video: await realpath(entry.video), draft: await realpath(entry.draft) })).resolves.toBe(true)
  await expect(verify({ ...entry, video: files.video })).resolves.toBeUndefined()

  const draft = await readFixture<FixtureDraft & { subtitle_font: { review_path: string } }>(files.draftSource)
  const reviewPath = draft.subtitle_font.review_path
  draft.subtitle_font.review_path = join(files.project, 'other-draft', 'muse-review.json')
  await files.json(files.draftSource, draft)
  await expect(verify()).rejects.toThrow('字体文件、许可证')
  draft.subtitle_font.review_path = reviewPath
  await files.json(files.draftSource, draft)

  fileFailure.redirectedRealpath = { path: entry.video, target: await realpath(files.video) }
  await expect(verify()).rejects.toThrow('候选文件不在当前项目内')
  fileFailure.redirectedRealpath = undefined

  const sibling = files.project + '-outside'
  await mkdir(sibling)
  const foreign = join(sibling, '41.mp4')
  await writeFile(foreign, await readFile(files.working))
  const escape = join(files.project, 'redirected')
  await symlink(sibling, escape, linkKind)
  for (const video of [foreign, join(escape, '41.mp4')]) {
    await expect(verify({ ...entry, video })).rejects.toThrow('候选文件不在当前项目内')
  }
  expect(host.sent).toEqual([])
})

it('matches consumed shots to prepared sources without treating a working pair as formal source QA', async () => {
  const files = await fixture(2, '视频', {}, { width: 1080, height: 1920, fps: 30 })
  const host = await formalHost(files)
  const entry = { episode: 41, video: files.working, draft: join(files.draft, 'draft_content.json') }
  const verify = () => host.ctx.serial('deliverables/verify-human-candidate', entry, files.project, 5933, signal)
  const source = await readFixture<FixtureSource>(files.sourcePath)
  const selected = source.delivery_inputs.videos
  delete source.delivery_inputs.source_qa_sha256
  source.inputs = selected.map(item => item.sha256)
  await files.json(files.sourcePath, source)
  await expectCandidateIssue(verify(), /缺同版选源清单.*完整回执.*项目.*重复 prepare.*无效/u)
  const manifest = join(files.project, 'editing', '41-sources.json')
  const evidence = { shots: selected, master_audio_sha256: sha(await readFile(files.master)),
    timeline_clips: (await readFixture<{ clips: unknown[] }>(files.timeline)).clips }
  const record = { path: manifest, sha256: await files.json(manifest, evidence) }
  source.input_files.push(record)
  await files.json(files.sourcePath, source)
  expect(await verify()).toBe(true)
  record.sha256 = await files.json(manifest, { ...evidence, shots: [...selected].reverse() })
  await files.json(files.sourcePath, source)
  await expect(verify()).rejects.toThrow('选源清单、镜头')
  record.sha256 = await files.json(manifest, evidence)
  source.inputs.pop()
  await files.json(files.sourcePath, source)
  await expect(verify()).rejects.toThrow('实际使用的镜头')
  source.inputs = selected.map(item => item.sha256)
  const original = source.input_files
  source.input_files = original.filter(file => file.path !== files.master)
  await files.json(files.sourcePath, source)
  await expect(verify()).rejects.toThrow('input_files')
  source.input_files = original
  await files.json(files.sourcePath, source)
  const draft = await readFixture<FixtureDraft>(files.draftSource)
  await files.json(files.draftSource, { ...draft, track_verification: undefined })
  await expect(verify()).rejects.toThrow('独立音轨')
  await files.json(files.draftSource, { ...draft, rendered_mix: undefined })
  expect(await verify()).toBe(true)
  const clock = { status: 'verified_cfr', evidence: 'verified_segment_frames_and_output_pts', fps: 30,
    body_end_frame: 60, body_end_us: 2000000, total_frames: 60, clips: [0, 1].map(index => ({
      shot: index + 1, start_frame: index * 30, end_frame: (index + 1) * 30, start_us: index * 1000000, duration_us: 1000000 })) }
  await files.json(files.draftSource, { ...draft, picture_clock: clock })
  await expect(verify()).rejects.toThrow('画面时钟')
  await files.json(files.sourcePath, { ...source, delivery_inputs: { ...source.delivery_inputs, picture_clock: clock } })
  expect(await verify()).toBe(true)
  await files.json(files.draftSource, { ...draft, picture_clock: { ...clock, total_frames: 90 } })
  await expect(verify()).rejects.toThrow('画面时钟')
  await files.json(files.draftSource, { ...draft, rendered_mix: undefined })
  await expect(verify()).rejects.toThrow('画面时钟')
  await files.json(files.sourcePath, source)
  await files.json(files.draftSource, { ...draft, rendered_mix: { source_mp4_sha256: sha('old'), path: files.master,
    sha256: evidence.master_audio_sha256 } })
  await expect(verify()).rejects.toThrow('混音未绑定')
  await files.json(files.draftSource, { ...draft, material_scope: 'episode' })
  expect(await verify()).toBeUndefined()
  await files.json(files.draftSource, draft)
  await files.json(join(files.project, 'project_config.json'), { jubian_script_id: 5933,
    project_bible: { delivery: { require_source_review: true } } })
  await expect(verify()).rejects.toThrow('项目要求选源复核')
  expect(host.sent).toEqual([])
})

it.each([
  { width: 1080, height: 1920, font: undefined },
  { width: 1440, height: 2560, font: undefined },
  { width: 1080, height: 1920, font: alternateFont },
])('checks the actual working pair before freeing a human-review slot at $width with $font and never presents it', async ({ width, height, font }) => {
  const files = await fixture(1, '视频', font ? { project: font, timeline: font, render: font, draft: font } : {}, { width, height, fps: 60 })
  const host = await formalHost(files)
  const entry = { episode: 41, video: files.working, draft: join(files.draft, 'draft_content.json') }
  const verify = (project = 5933) => host.ctx.serial('deliverables/verify-human-candidate', entry, files.project, project, signal)
  expect(await verify(5934)).toBeUndefined()
  expect(await verify()).toBe(true)
  const current = await readFile(files.subtitle)
  await writeFile(files.subtitle, 'revised captions')
  await expect(verify()).rejects.toThrow('原字幕或显示字幕已变化')
  await writeFile(files.subtitle, current)
  const draftBytes = await readFile(entry.draft)
  const edited = draftBytes.toString('utf8').replace('现在回去', '现在回来')
  expect(edited).not.toBe(draftBytes.toString('utf8'))
  await writeFile(entry.draft, edited)
  await expectCandidateIssue(verify(), /草稿.*留档后.*保留.*同版.*不重新生成.*高清/u)
  expect(await readFile(entry.draft, 'utf8')).toBe(edited)
  await writeFile(entry.draft, draftBytes)
  expect(await verify()).toBe(true)
  await rename(files.font.fontPath, files.font.fontPath + '.bak')
  await expectCandidateIssue(verify(), /字体文件缺失/u)
  await rename(files.font.fontPath + '.bak', files.font.fontPath)
  expect(await verify()).toBe(true)
  const source = await readFixture<FixtureSource>(files.sourcePath)
  const skills = join(files.root, 'prior', 'node_modules', '@deepseek-ai', 'dsh-drama-skills', 'skills')
  const endings = ['ending_audio.mp3', 'ending_effect.mp4']
  for (const name of endings) {
    const path = join('tweet-drama-background-render', 'assets', name)
    const bundled = join(dirname(fileURLToPath(import.meta.resolve('@deepseek-ai/dsh-drama-skills/package.json'))), 'skills', path)
    source.input_files.push({ path: join(skills, path), sha256: sha(await readFile(bundled)) })
  }
  await files.json(files.sourcePath, source)
  expect(await verify()).toBe(true)
  const effect = source.input_files.at(-1)!
  const original = { ...effect }
  for (const override of [{ sha256: sha('replacement') }, { path: join(files.root, 'ending_effect.mp4') }]) {
    Object.assign(effect, original, override)
    await files.json(files.sourcePath, source)
    await expect(verify()).rejects.toThrow('当前项目')
  }
  Object.assign(effect, original)
  await files.json(files.sourcePath, source)
  await writeFile(files.master, 'changed-voice')
  expect(await verify()).toBeUndefined()
  await writeFile(files.master, 'current-voice')
  expect(await verify()).toBe(true)
  await writeFile(files.sourceVideo, 'changed-take')
  expect(await verify()).toBeUndefined()
  expect(host.sent).toEqual([])
})

it('keeps a matching same-episode artifact chain at candidate status', async () => {
  const f = await fixture()
  await expect(validateShortDramaDelivery([f.video], signal, undefined, verifiedContent)).resolves.toBeUndefined()
  expect(JSON.parse(await readFile(f.receipt, 'utf8'))).toMatchObject({ status: 'candidate', wholeEpisodeContentAccepted: false })
})

it.each([
  { project: alternateFont, render: alternateFont },
  { project: baseFont, timeline: alternateFont, render: alternateFont },
])('accepts the configured alternate family in the measured render and original draft', async (fonts) => {
  const f = await fixture(1, '视频', fonts)
  await expect(validateShortDramaDelivery([f.video], signal, undefined, verifiedContent)).resolves.toBeUndefined()
})

it('rejects a measured render using a font other than the one in the bound timeline', async () => {
  const f = await fixture(1, '视频', { timeline: alternateFont, render: baseFont })
  await expect(validateShortDramaDelivery([f.video], signal, undefined, verifiedContent)).rejects.toThrow('short_drama_delivery_evidence')
})

it('rejects a draft whose real font differs from the configured and measured render font', async () => {
  const f = await fixture(1, '视频', { timeline: alternateFont, render: alternateFont, draft: baseFont })
  await expect(validateShortDramaDelivery([f.video], signal, undefined, verifiedContent)).rejects.toThrow('与成片一致的本地字体文件')
})

it('rechecks both sources and the internal join in a multi-clip episode', async () => {
  const f = await fixture(2)
  await expect(validateShortDramaDelivery([f.video], signal, undefined, verifiedContent)).resolves.toBeUndefined()
})

it.each(['count', 'order'] as const)('rejects %s disagreement between the selected sources and timeline', async (kind) => {
  const f = await fixture(2), source = await readFixture<FixtureSource>(f.sourcePath)
  if (kind === 'count') source.delivery_inputs.videos.pop()
  else source.delivery_inputs.videos.reverse()
  const receipt = await readFixture<Record<string, unknown>>(f.receipt)
  await f.json(f.receipt, { ...receipt, render_source_sha256: await f.json(f.sourcePath, source) })
  await expect(validateShortDramaDelivery([f.video], signal, undefined, verifiedContent)).rejects.toThrow('镜头数量或顺序')
})

it('requires the original timeline input in addition to its digest', async () => {
  const f = await fixture(), source = await readFixture<FixtureSource>(f.sourcePath)
  source.input_files = source.input_files.filter(file => file.path !== f.timeline)
  const receipt = await readFixture<Record<string, unknown>>(f.receipt)
  await f.json(f.receipt, { ...receipt, render_source_sha256: await f.json(f.sourcePath, source) })
  await expect(validateShortDramaDelivery([f.video], signal, undefined, verifiedContent)).rejects.toThrow('缺少已绑定的实际时间线')
})

it('rejects an unpaired episode and a missing stage receipt', async () => {
  const f = await fixture(), receipt = await readFixture<Record<string, unknown>>(f.receipt)
  await f.json(f.receipt, { ...receipt, episode: '42' })
  await expect(validateShortDramaDelivery([f.video], signal, undefined, verifiedContent)).rejects.toThrow('回执不属于本集')
  await rm(f.receipt)
  await expect(validateShortDramaDelivery([f.video], signal, undefined, verifiedContent)).rejects.toThrow('缺少成片与草稿回执')
})

it.each(['episode', 'output-path', 'output-hash'] as const)(
  'rejects a mismatched render record %s before content review', async (kind) => {
    const f = await fixture(), source = await readFixture<{ episode: string; output: { path: string; sha256: string } }>(f.sourcePath)
    if (kind === 'episode') source.episode = '42'
    else if (kind === 'output-path') source.output.path = join(f.project, 'other.mp4')
    else source.output.sha256 = sha('different-output')
    const receipt = await readFixture<Record<string, unknown>>(f.receipt)
    await f.json(f.receipt, { ...receipt, render_source_sha256: await f.json(f.sourcePath, source) })
    await expect(validateShortDramaDelivery([f.video], signal, undefined, verifiedContent))
      .rejects.toThrow('成片与本集渲染回执不符')
  })

it('rejects a directory substituted for a recorded media file', async () => {
  const f = await fixture()
  await rm(f.video); await mkdir(f.video)
  await expect(validateShortDramaDelivery([f.video], signal, undefined, verifiedContent)).rejects.toThrow('需要本地普通文件')
})

it('honors operation cancellation before reading delivery evidence', async () => {
  const f = await fixture(), cancelled = new AbortController()
  cancelled.abort(new Error('cancelled delivery'))
  await expect(validateShortDramaDelivery([f.video], cancelled.signal, undefined, verifiedContent)).rejects.toThrow('cancelled delivery')
})

it('compares unchanged exact-case paths under either supported path comparison policy', async () => {
  const f = await fixture(), alternate = Object.create(process) as NodeJS.Process
  Object.defineProperty(alternate, 'platform', { value: process.platform === 'win32' ? 'linux' : 'win32' })
  vi.stubGlobal('process', alternate)
  try { await expect(validateShortDramaDelivery([f.video], signal, undefined, verifiedContent)).resolves.toBeUndefined() }
  finally { vi.unstubAllGlobals() }
})

it('hashes string file chunks and rejects non-byte filesystem stream values', async () => {
  const f = await fixture()
  fileFailure.stringStream = f.video
  try { await expect(validateShortDramaDelivery([f.video], signal, undefined, verifiedContent)).resolves.toBeUndefined() }
  finally { fileFailure.stringStream = undefined }
  fileFailure.invalidStream = f.video
  try { await expect(validateShortDramaDelivery([f.video], signal, undefined, verifiedContent)).rejects.toThrow('未知字节类型') }
  finally { fileFailure.invalidStream = undefined }
})

it('rejects a receipt replaced between its digest and JSON read', async () => {
  const f = await fixture()
  fileFailure.rewriteBeforeRead = f.receipt
  try { await expect(validateShortDramaDelivery([f.video], signal, undefined, verifiedContent)).rejects.toThrow('读取期间交付证据已变化') }
  finally { fileFailure.rewriteBeforeRead = undefined }
})

it.each(['receipt', 'optional-input'] as const)('propagates a filesystem error reading the %s instead of treating it as absent', async (kind) => {
  const f = await fixture(), blocked = kind === 'receipt' ? f.receipt : join(f.project, 'unselected-overlay.json')
  if (kind === 'optional-input') {
    const source = await readFixture<FixtureSource>(f.sourcePath)
    source.input_files.push({ path: blocked, sha256: null })
    const receipt = await readFixture<Record<string, unknown>>(f.receipt)
    await f.json(f.receipt, { ...receipt, render_source_sha256: await f.json(f.sourcePath, source) })
  }
  fileFailure.path = blocked
  try {
    await expect(validateShortDramaDelivery([f.video], signal, new Map([[f.video, f.project]]), verifiedContent))
      .rejects.toThrow('permission denied for test input')
  } finally { fileFailure.path = undefined }
})

it('rejects a draft directory that resolves outside the project', async () => {
  const f = await fixture(), outside = join(f.root, 'external-draft')
  await rename(f.draft, outside)
  await symlink(outside, f.draft, process.platform === 'win32' ? 'junction' : 'dir')
  await expect(validateShortDramaDelivery([f.video], signal, undefined, verifiedContent)).rejects.toThrow('交付文件或草稿不在本集项目内')
})

it.each(['receipt', 'sourcePath'] as const)('detects %s changing while content evidence is independently verified', async (field) => {
  const f = await fixture()
  const concurrent: ContentReviewVerifier = async (binding) => {
    if (binding.kind === 'listening') await writeFile(f[field], `${await readFile(f[field], 'utf8')} `)
  }
  await expect(validateShortDramaDelivery([f.video], signal, undefined, concurrent)).rejects.toThrow('核对期间交付回执已变化')
})

it.each(['video', 'working', 'sourceVideo', 'master', 'subtitle'] as const)(
  'rejects %s replaced while waiting for content verification', async (field) => {
    const f = await fixture()
    const concurrent: ContentReviewVerifier = async (binding) => {
      if (binding.kind === 'listening') await writeFile(f[field], `replaced-during-review-${field}`)
    }
    await expect(validateShortDramaDelivery([f.video], signal, undefined, concurrent))
      .rejects.toThrow(/short_drama_delivery_changed|CONTENT_REVIEW_PENDING/u)
  })

it('checks shared render and draft media once, after content verification', async () => {
  const f = await fixture()
  fileFailure.readPaths.length = 0
  const concurrent: ContentReviewVerifier = async (binding) => {
    if (binding.kind === 'listening') {
      expect(fileFailure.readPaths.filter(path => path === f.master)).toHaveLength(0)
      expect(fileFailure.readPaths.filter(path => path === f.video)).toHaveLength(0)
    }
  }
  await expect(validateShortDramaDelivery([f.video], signal, undefined, concurrent)).resolves.toBeUndefined()
  expect(fileFailure.readPaths.filter(path => path === f.master)).toHaveLength(1)
  expect(fileFailure.readPaths.filter(path => path === f.video)).toHaveLength(1)
})

it('rejects conflicting hashes for the same retained input rather than choosing one', async () => {
  const f = await fixture(), source = await readFixture<FixtureSource>(f.sourcePath)
  source.input_files.push({ path: f.master, sha256: sha('conflicting-media') })
  const receipt = await readFixture<Record<string, unknown>>(f.receipt)
  await f.json(f.receipt, { ...receipt, render_source_sha256: await f.json(f.sourcePath, source) })
  await expect(validateShortDramaDelivery([f.video], signal, undefined, verifiedContent))
    .rejects.toThrow('同一文件的交付摘要不一致')
})

it('rejects an optional absent input created during content verification', async () => {
  const f = await fixture(), optional = join(f.project, 'new-overlay.json')
  const source = await readFixture<FixtureSource>(f.sourcePath)
  source.input_files.push({ path: optional, sha256: null })
  const receipt = await readFixture<Record<string, unknown>>(f.receipt)
  await f.json(f.receipt, { ...receipt, render_source_sha256: await f.json(f.sourcePath, source) })
  const concurrent: ContentReviewVerifier = async (binding) => {
    if (binding.kind === 'listening') await writeFile(optional, '{}')
  }
  await expect(validateShortDramaDelivery([f.video], signal, undefined, concurrent))
    .rejects.toThrow('short_drama_delivery_changed')
})

it('requires actual content verification even when the receipt and all review fields claim success', async () => {
  const f = await fixture()
  await expect(validateShortDramaDelivery([f.video], signal)).rejects.toThrow('真实观察和试听')
})

it('rejects stale content evidence and rebound unresolved content', async () => {
  const f = await fixture()
  f.review.entry.content_review.output.checks[0]!.status = 'unverified'
  await f.review.json(f.review.path, f.review.document)
  await expect(validateShortDramaDelivery([f.video], signal, undefined, verifiedContent))
    .rejects.toThrow('交付证据已变化')
  const receipt = await readFixture<{ content_review: { sha256: string } }>(f.receipt)
  receipt.content_review.sha256 = sha(await readFile(f.review.path))
  await f.json(f.receipt, receipt)
  await expect(validateShortDramaDelivery([f.video], signal, undefined, verifiedContent))
    .rejects.toThrow('仍有问题或未核实')
})

it('rejects content evidence outside this project or a changed bound observation list', async () => {
  const f = await fixture()
  const receipt = await readFixture<{ content_review: { path: string; files: unknown[] } }>(f.receipt)
  const original = receipt.content_review.path
  receipt.content_review.path = join(f.root, 'other-project-review.json')
  await f.json(f.receipt, receipt)
  await expect(validateShortDramaDelivery([f.video], signal, undefined, verifiedContent))
    .rejects.toThrow('内容审查越出当前项目')
  receipt.content_review.path = original
  receipt.content_review.files = []
  await f.json(f.receipt, receipt)
  await expect(validateShortDramaDelivery([f.video], signal, undefined, verifiedContent)).rejects.toThrow()
  receipt.content_review.files = [{ path: original, sha256: sha('another review') }]
  await f.json(f.receipt, receipt)
  await expect(validateShortDramaDelivery([f.video], signal, undefined, verifiedContent))
    .rejects.toThrow('与归档时不同')
})

it.each([
  { jubian_script_id: 5933, project_bible: { delivery: { width: 480, height: 854, fps: 24 } } },
  { project_bible: { schema_version: 1 } },
])('requires source evidence for a short-drama project with legacy metadata: %j', async (config) => {
  const f = await fixture()
  await f.json(join(f.project, 'project_config.json'), config)
  const source = await readFixture<FixtureSource>(f.sourcePath)
  delete source.delivery_inputs.source_qa_sha256
  const sourceSha = await f.json(f.sourcePath, source)
  const receipt = await readFixture<Record<string, unknown>>(f.receipt)
  await f.json(f.receipt, { ...receipt, render_source_sha256: sourceSha })
  await expect(validateShortDramaDelivery([f.video], signal, undefined, verifiedContent)).rejects.toThrow('short_drama_delivery_evidence')
})

it.each(['subtitle', 'timeline', 'sourceVideo', 'master', 'video', 'working'] as const)('rejects changed %s after prior staging', async (field) => {
  const f = await fixture()
  await writeFile(f[field], `replaced-${field}`)
  await expect(validateShortDramaDelivery([f.video], signal, undefined, verifiedContent))
    .rejects.toThrow(/short_drama_delivery_changed|CONTENT_REVIEW_PENDING/u)
})

it('allows subsequent editor changes without recertifying the current draft, while rejecting changed pairing evidence', async () => {
  const f = await fixture()
  await writeFile(join(f.draft, 'draft_content.json'), '{"changed":true}')
  await writeFile(join(f.draft, 'draft_meta_info.json'), '{"savedByEditor":true}')
  await expect(validateShortDramaDelivery([f.video], signal, undefined, verifiedContent)).resolves.toEqual([
    { episode: '41', draft: f.draft, status: 'modified_unverified' },
  ])
  await writeFile(f.draftSource, '{"changedPairing":true}')
  await expect(validateShortDramaDelivery([f.video], signal, undefined, verifiedContent)).rejects.toThrow('交付证据已变化')
  await writeFile(f.sourcePath, '{}')
  await expect(validateShortDramaDelivery([f.video], signal, undefined, verifiedContent)).rejects.toThrow('交付证据已变化')
})

it.each(['missing snapshot', 'wrong snapshot path', 'snapshot hash', 'missing font proof', 'missing subtitle input'] as const)(
  'rejects handwritten receipt bypass: %s', async (kind) => {
    const f = await fixture()
    const receipt = await readFixture<Record<string, unknown>>(f.receipt)
    if (kind === 'missing snapshot') delete receipt['draft_font']
    if (kind === 'wrong snapshot path') receipt['draft_font'] = { snapshot_path: f.font.contentPath,
      snapshot_sha256: sha(await readFile(f.fontSnapshot)) }
    if (kind === 'snapshot hash') receipt['draft_font'] = { snapshot_path: f.fontSnapshot, snapshot_sha256: sha('different') }
    if (kind === 'missing font proof') {
      const source = await readFixture<Record<string, unknown>>(f.draftSource)
      delete source['subtitle_font']
      receipt['draft_source_sha256'] = await f.json(f.draftSource, source)
    }
    if (kind === 'missing subtitle input') {
      const source = await readFixture<FixtureSource>(f.sourcePath)
      const row = source.input_files.find(input => input.path === f.subtitle)
      if (row === undefined) throw Error('Fixture subtitle input missing')
      row.path = join(f.project, 'same-subtitle.bin')
      receipt['render_source_sha256'] = await f.json(f.sourcePath, source)
    }
    await f.json(f.receipt, receipt)
    await expect(validateShortDramaDelivery([f.video], signal, undefined, verifiedContent)).rejects.toThrow()
  })

it.each(['font', 'licence', 'manifest', 'snapshot'] as const)('rejects changed initial %s proof despite an unchanged final MP4', async (kind) => {
  const f = await fixture()
  const path = kind === 'font' ? f.font.fontPath : kind === 'licence' ? f.font.font.license_path
    : kind === 'manifest' ? f.font.manifestPath : f.fontSnapshot
  await writeFile(path, '{}')
  await expect(validateShortDramaDelivery([f.video], signal, undefined, verifiedContent)).rejects.toThrow()
})

it('does not accept a rebound initial snapshot containing only the system font', async () => {
  const f = await fixture(), snapshot = await readFixture<typeof f.font.content>(f.fontSnapshot)
  snapshot.materials.texts[0]!.content = JSON.stringify({ styles: [{ font: { id: 'system-font', path: '' } }] })
  const snapshotSha = await f.json(f.fontSnapshot, snapshot)
  const draft = await readFixture<{ files: { path: string; sha256: string }[] }>(f.draftSource)
  draft.files.find(row => row.path === 'draft_content.json')!.sha256 = snapshotSha
  const receipt = await readFixture<Record<string, unknown>>(f.receipt)
  receipt['draft_source_sha256'] = await f.json(f.draftSource, draft)
  receipt['draft_font'] = { snapshot_path: f.fontSnapshot, snapshot_sha256: snapshotSha }
  await f.json(f.receipt, receipt)
  await expect(validateShortDramaDelivery([f.video], signal, undefined, verifiedContent)).rejects.toThrow()
})

it('requires managed font resources for a portrait delivery and reports a missing current draft as unverified', async () => {
  const f = await fixture()
  vi.stubEnv('MUSE_FONTS_DIR', undefined)
  await expect(validateShortDramaDelivery([f.video], signal, undefined, verifiedContent)).rejects.toThrow('随包字体目录')
  vi.stubEnv('MUSE_FONTS_DIR', f.font.input.fontsDir)
  await rm(f.font.contentPath)
  await expect(validateShortDramaDelivery([f.video], signal, undefined, verifiedContent)).resolves.toEqual([
    { episode: '41', draft: f.draft, status: 'modified_unverified' },
  ])
})

it('requires regular bounded font proof files', async () => {
  const f = await fixture()
  await rm(f.font.fontPath)
  await mkdir(f.font.fontPath)
  await expect(validateShortDramaDelivery([f.video], signal, undefined, verifiedContent)).rejects.toThrow('本地普通文件')
})

it.each(['episode', 'native-record', 'material-scope'] as const)('rejects altered draft %s even when its updated digest is supplied', async (kind) => {
  const f = await fixture()
  const draft = await readFixture<{
    episode: string
    files: { path: string; sha256: string }[]
    materials: { path: string; sha256: string }[]
  }>(f.draftSource)
  if (kind === 'episode') draft.episode = '42'
  else if (kind === 'native-record') draft.files[0]!.path = 'other.json'
  else {
    const other = join(f.root, 'outside-material.mp4'); await writeFile(other, 'outside')
    draft.materials.push({ path: other, sha256: sha('outside') })
  }
  const receipt = await readFixture<Record<string, unknown>>(f.receipt)
  await f.json(f.receipt, { ...receipt, draft_source_sha256: await f.json(f.draftSource, draft) })
  await expect(validateShortDramaDelivery([f.video], signal, undefined, verifiedContent))
    .rejects.toThrow(kind === 'episode' ? '草稿与成片未使用同集' : kind === 'native-record' ? '草稿缺少原生文件' : '草稿引用素材')
})

it('rejects handwritten FFmpeg outputs in formal export locations but leaves source media and ordinary file tasks alone', async () => {
  const f = await fixture()
  const manual = join(f.project, 'exports', 'manual.mp4')
  await writeFile(manual, 'agent-ffmpeg-output')
  await expect(validateShortDramaDelivery([manual], signal, undefined, verifiedContent)).rejects.toThrow('short_drama_delivery_unstaged')
  const generic = join(f.root, 'exports', 'ordinary.mp4')
  await mkdir(dirname(generic), { recursive: true }); await writeFile(generic, 'ordinary-video')
  await expect(validateShortDramaDelivery([generic, f.sourceVideo, join(f.project, 'exports', 'notes.txt')], signal, undefined, verifiedContent)).resolves.toBeUndefined()
  await writeFile(join(f.root, 'project_config.json'), 'Unrelated damaged metadata is not a short-drama marker')
  await expect(validateShortDramaDelivery([generic], signal, undefined, verifiedContent)).resolves.toBeUndefined()
})

it('scopes registered native outputs without applying episode rules to arbitrary videos elsewhere', async () => {
  const f = await fixture(), output = join(f.root, 'current-native-output.mp4')
  await writeFile(output, 'native-output')
  await expect(validateShortDramaDelivery([output], signal, undefined, verifiedContent)).resolves.toBeUndefined()
  await expect(validateShortDramaDelivery([output], signal, new Map([[output, f.project]]), verifiedContent)).rejects.toThrow('short_drama_delivery_unstaged')
})

it.each(['source_qa_sha256', 'subtitle_visual_verification'] as const)('rejects a legacy candidate without %s', async (field) => {
  const f = await fixture(), source = await readFixture<FixtureSource>(f.sourcePath)
  if (field === 'source_qa_sha256') delete source.delivery_inputs.source_qa_sha256
  else delete source.delivery_inputs.subtitle_visual_verification
  const receipt = await readFixture<Record<string, unknown>>(f.receipt)
  await f.json(f.receipt, { ...receipt, render_source_sha256: await f.json(f.sourcePath, source) })
  await expect(validateShortDramaDelivery([f.video], signal, undefined, verifiedContent)).rejects.toThrow('short_drama_delivery_evidence')
})

it('rejects claimed passing booleans when the bound libass evidence selected a fallback face', async () => {
  const f = await fixture(), layout = await readFixture<FixtureLayout>(f.layout)
  layout.entries[0]!.selected_fonts = ['NotoSansCJKsc-Regular']
  layout.entries[0]!.fontselect_trace = [
    'fontselect: (Zhuque Fangsong (technical preview), 400, 0) -> /fonts/NotoSans.otf, 0, NotoSansCJKsc-Regular',
  ]
  const layoutSha = await f.json(f.layout, layout), source = await readFixture<FixtureSource>(f.sourcePath)
  source.delivery_inputs.subtitle_visual_verification!.report_sha256 = layoutSha
  source.input_files.find(row => row.path === f.layout)!.sha256 = layoutSha
  const receipt = await readFixture<Record<string, unknown>>(f.receipt)
  await f.json(f.receipt, { ...receipt, render_source_sha256: await f.json(f.sourcePath, source) })
  await expect(validateShortDramaDelivery([f.video], signal, undefined, verifiedContent)).rejects.toThrow('short_drama_delivery_font')
})

async function changeCanvas(f: Awaited<ReturnType<typeof fixture>>, width: number, height: number, retainVisual: boolean) {
  const timeline = await readFixture<FixtureTimeline>(f.timeline)
  timeline.delivery = { ...timeline.delivery, width, height }
  const timelineSha = await f.json(f.timeline, timeline), source = await readFixture<FixtureSource>(f.sourcePath)
  source.delivery_inputs.timeline_sha256 = timelineSha
  source.input_files.find(row => row.path === f.timeline)!.sha256 = timelineSha
  source.inputs.push(timelineSha)
  if (!retainVisual) delete source.delivery_inputs.subtitle_visual_verification
  else source.delivery_inputs.subtitle_visual_verification!.delivery = { width, height, fps: timeline.delivery.fps }
  const draft = await readFixture<FixtureDraft>(f.draftSource)
  draft.timeline_sha256 = timelineSha
  draft.materials.find(row => row.path === f.timeline)!.sha256 = timelineSha
  const receipt = await readFixture<Record<string, unknown>>(f.receipt)
  await f.json(f.receipt, { ...receipt, render_source_sha256: await f.json(f.sourcePath, source),
    draft_source_sha256: await f.json(f.draftSource, draft) })
}

it.each([[1280, 720], [720, 720]])('keeps nonportrait %ix%i candidates outside the portrait font extension', async (width, height) => {
  const f = await fixture()
  await changeCanvas(f, width, height, false)
  await expect(validateShortDramaDelivery([f.video], signal, undefined, verifiedContent)).resolves.toBeUndefined()
})

it('rejects a claimed landscape timeline when its bound actual layout still describes portrait delivery', async () => {
  const f = await fixture()
  await changeCanvas(f, 1280, 720, true)
  await expect(validateShortDramaDelivery([f.video], signal, undefined, verifiedContent)).rejects.toThrow('实测画布')
})

it.each([['font_size_px', 90], ['center_y_ratio', 0.5], ['center_y_ratio', 0.64]] as const)('rejects changed portrait product %s despite passing flags', async (field, value) => {
  const f = await fixture(), source = await readFixture<FixtureSource>(f.sourcePath)
  source.delivery_inputs.subtitle_visual_verification!.visual[field] = value
  const receipt = await readFixture<Record<string, unknown>>(f.receipt)
  await f.json(f.receipt, { ...receipt, render_source_sha256: await f.json(f.sourcePath, source) })
  await expect(validateShortDramaDelivery([f.video], signal, undefined, verifiedContent)).rejects.toThrow('short_drama_delivery_evidence')
})

it('requires missing recorded inputs to remain absent even when replaced by a directory', async () => {
  const f = await fixture(), absentPath = join(f.project, 'unselected-overlay.json')
  const source = await readFixture<FixtureSource>(f.sourcePath)
  source.input_files.push({ path: absentPath, sha256: null })
  const sourceSha = await f.json(f.sourcePath, source)
  const receipt = await readFixture<Record<string, unknown>>(f.receipt)
  await f.json(f.receipt, { ...receipt, render_source_sha256: sourceSha })
  await expect(validateShortDramaDelivery([f.video], signal, undefined, verifiedContent)).resolves.toBeUndefined()
  await mkdir(absentPath)
  await expect(validateShortDramaDelivery([f.video], signal, undefined, verifiedContent)).rejects.toThrow('short_drama_delivery_changed')
})

it('requires every selected input digest to have a retained file record', async () => {
  const f = await fixture(), source = await readFixture<FixtureSource>(f.sourcePath)
  const audioSha = sha(await readFile(f.master))
  source.input_files = source.input_files.filter(value => value.sha256 !== audioSha)
  const receipt = await readFixture<Record<string, unknown>>(f.receipt)
  await f.json(f.receipt, { ...receipt, render_source_sha256: await f.json(f.sourcePath, source) })
  await expect(validateShortDramaDelivery([f.video], signal, undefined, verifiedContent)).rejects.toThrow('未完整绑定本集输入')
})

it('preserves measured landscape typography without enforcing the portrait face', async () => {
  const f = await fixture()
  await changeCanvas(f, 1280, 720, true)
  const layout = await readFixture<FixtureLayout>(f.layout)
  layout.delivery_size = { width: 1280, height: 720 }
  layout.entries[0]!.selected_fonts = ['A landscape font']
  layout.entries[0]!.fontselect_trace = ['fontselect: selected landscape face']
  const source = await readFixture<FixtureSource>(f.sourcePath), layoutSha = await f.json(f.layout, layout)
  source.delivery_inputs.subtitle_visual_verification!.report_sha256 = layoutSha
  source.input_files.find(row => row.path === f.layout)!.sha256 = layoutSha
  const receipt = await readFixture<Record<string, unknown>>(f.receipt)
  await f.json(f.receipt, { ...receipt, render_source_sha256: await f.json(f.sourcePath, source) })
  await expect(validateShortDramaDelivery([f.video], signal, undefined, verifiedContent)).resolves.toBeUndefined()
})

async function formalHost(f: Awaited<ReturnType<typeof fixture>>, evidenceServices = true,
  mode?: { unattended: boolean; unattendedAgent?: boolean }) {
  const ctx = new Context(); cleanups.push(() => ctx.fiber.dispose())
  ctx.baseUrl = pathToFileURL(f.root).href + '/'
  await ctx.plugin(Loader); await ctx.plugin(SystemPrompt); await ctx.plugin(Tools); await ctx.plugin(AgentRegistry)
  await ctx.plugin(NativeToolExecutor)
  ctx.loader.builtins.include = Include
  await ctx.plugin(LocalFileSystem, { cwd: f.root }); await ctx.plugin(SessionProjections)
  await ctx.plugin(WorkingDirectory, { defaultDirectory: f.root })
  if (mode !== undefined) ctx.provide('sessionCoordinator', { mode, isUnattendedProduction: () => mode.unattendedAgent === true } as never)
  if (evidenceServices) await ctx.plugin(SandboxPolicy, { mode: 'danger-full-access', workspaceRoot: f.root })
  const readReviews = evidenceServices ? await installReviewState(ctx) : undefined
  if (evidenceServices) await installSourceQaState(ctx)
  await ctx.plugin(Present, { maxFiles: 2 })
  ctx.loader.builtins['test-editing-policy'] = EditingPolicy
  const config = join(f.root, 'cordis.yml')
  await writeFile(config, '- name: cordis:test-editing-policy\n')
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(config).href } })
  await ctx.loader.await()
  const policy = [...ctx.loader.entries()].find(entry => entry.options.name === 'cordis:test-editing-policy')?.fiber
  if (policy === undefined) throw Error('Loader did not activate the shipped editing policy')
  const id = SessionId(`episode-delivery-${++serial}`)
  const session = Session.create(id, [], { version: SESSION_FORMAT_VERSION, id, createdAt: 0, cwd: f.root, isSeeded: false })
  const models = await ctx.sessionProjections.register(modelSelectionProjectionDefinition)
  let scope: Scope
  const owner: Agent = { id, options: {}, session, inbox: unsupportedInbox(), status: 'idle',
    model: new AgentModel(() => models.stateOf(session), session, {}),
    get ctx() { return scope.ctx }, send() {}, followup() {}, inject() {}, cancel() {}, whenIdle: () => Promise.resolve(),
    steer: () => ({ outcome: Promise.resolve({ status: 'rejected' as const }) }),
    runMaintenance: task => task(signal) }
  await ctx.plugin(Object.assign((inner: Context) => { scope = createScope(inner, owner) }, { inject: ['tools'] }))
  await ctx.agents.register(owner); session.append('turn/start', { turn: 1 })
  const sent: string[] = []
  for (const name of ['send_file', 'dsh_im_return_file']) ctx.tools.register(defineTool({ name, description: name,
    parameters: { path: { type: 'string' } }, output: { schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }] }, execute: async (args) => {
      if (args.path === undefined) return 'no file selected'
      sent.push(args.path); return 'queued'
    } }))
  const execute = (name: string, path: string) => ctx.agents.withInitiator(owner, () => executeModelToolFixture(ctx, {
    name, callId: ToolCallId(`delivery-${++serial}`),
    arguments: name === 'present' ? { files: [{ path }] } : { path }, agent: owner, signal,
  }))
  return { ctx, owner, execute, sent, policy, readReviews }
}

async function recordContentObservations(f: Awaited<ReturnType<typeof fixture>>, h: Awaited<ReturnType<typeof formalHost>>) {
  const { ctx, owner: { session }, readReviews } = h
  if (readReviews === undefined) throw Error('Expected the formal Host observation service')
  const { sources, output } = f.review.entry.content_review
  for (const { source, inspection } of [...sources, output]) {
    const target = await ctx.fs.resolve(source, { cwd: f.root })
    const info = await ctx.fs.stat(target)
    if (info?.type !== 'file') throw Error('Expected current fixture video')
    const { duration, frames } = await readFixture<{ duration: number; frames: { id: string; decoded_time: number }[] }>(inspection.path)
    const review: VideoReview = { id: VideoReviewId(inspection.review_id), episode: '41', path: source,
      source_version: info.version, duration, scanned_until: duration, scan_complete: true,
      frames: frames.map(({ id, decoded_time }) => ({ id, time: decoded_time, decoded_time, reasons: ['fixture'], exposed: true,
        image: { attachmentId: 'fixture-frame', mediaType: 'image/png', bytes: 1, width: 1, height: 1 },
        observation: { visible: '人物在门口放下杯子', change: '人物转身离开', uncertainty: '' } })) }
    saveReview(readReviews, session, review)
    const report = reviewEvidenceJson(review)
    await writeFile(inspection.path, report)
    inspection.session_id = session.id
    inspection.sha256 = sha(report)
    const body = { complete: true, path: source, source_version: info.version, review_id: review.id,
      observation_session_id: session.id, observation_report: inspection.path, observation_report_sha256: inspection.sha256 }
    const callId = ToolCallId(`observation-${++serial}`)
    // Replay successful tool issuance so the Host verifies the current Session and exact report bytes.
    session.append('tool/call', { turn: 1, step: 1, callId, name: 'video_inspect', arguments: '{}' })
    session.append('tool/result', { turn: 1, step: 1, meta: { [TOOL_BODY_META_KEY]: body },
      message: createToolResultMessage({ callId, content: [{ type: 'text', text: JSON.stringify(body) }], isError: false }) },
    { surfaceOp: 'append' })
  }
  await f.json(f.review.path, f.review.document)
}

it('requires matching pending review for unattended presentation and attachments, including a staged upload copy', async () => {
  const f = await fixture(), mode = { unattended: true }, h = await formalHost(f, true, mode)
  f.review.entry.content_review.audio.status = 'unverified'
  await recordContentObservations(f, h)
  const contentReview = await verifyEpisodeContentReview({ project: f.project, episode: '41', output: f.working,
    outputSha256: sha('candidate-video'), duration: 2, sources: [{ shot: 1, sha256: sha('current-source'), duration: 2 }],
    cuts: [], verifier: verifiedContent, unattended: true })
  expect(contentReview.pending).toEqual([LISTENING_PENDING])
  const receipt = await readFixture<Record<string, unknown>>(f.receipt)
  const { path, sha256, files } = contentReview
  const reviewWithoutPending = { path, sha256, files }
  const archive = { project: f.project, draft: f.draft, receipt: f.receipt, sha256: sha('candidate-video') }
  const verifyArchive = () => h.ctx.serial('jubian/verify-serial-video-delivery', {
    session: h.owner.session, projectDir: f.project, scriptId: 5933, episode: 41, file: f.video, signal, archive,
  })
  const upload = join(f.episode, '00-交付上传', '41.mp4')
  await mkdir(dirname(upload), { recursive: true })
  await writeFile(upload, await readFile(f.video))
  const operations = [
    { name: 'present', path: relative(f.root, f.video) },
    { name: 'send_file', path: relative(f.root, f.video) },
    { name: 'send_file', path: relative(f.root, upload) },
  ]
  const presented = () => h.owner.session.snapshotEvents().filter(event => event.type === 'deliverables/presented')

  for (const wrongReview of [reviewWithoutPending, { ...contentReview, pending: ['已完成听校'] }]) {
    await f.json(f.receipt, { ...receipt, content_review: wrongReview })
    await expect(verifyArchive()).resolves.toBeUndefined()
    for (const { name, path } of operations) {
      const result = await h.execute(name, path)
      expect(result.isError).toBe(true)
      expect(JSON.stringify(result)).toContain('short_drama_delivery_content')
    }
  }
  expect(presented()).toHaveLength(0)
  expect(h.sent).toEqual([])

  await f.json(f.receipt, { ...receipt, content_review: contentReview })
  await expect(verifyArchive()).resolves.toBe(true)
  for (const { name, path } of operations) {
    const result = await h.execute(name, path)
    expect(result.isError, JSON.stringify(result.error)).toBe(false)
  }
  expect(presented()).toHaveLength(1)
  expect(h.sent).toEqual([relative(f.root, f.video), relative(f.root, upload)])

  mode.unattended = false
  await expect(verifyArchive()).resolves.toBe(true)
  for (const { name, path } of operations) {
    const result = await h.execute(name, path)
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result)).toContain('CONTENT_REVIEW_PENDING')
  }
  expect(presented()).toHaveLength(1)
  expect(h.sent).toHaveLength(2)
})

it('verifies a formally staged serial delivery only with the matching project, episode and complete review', async () => {
  const f = await fixture(), h = await formalHost(f)
  const session = h.owner.session, callId = ToolCallId(`listening-${++serial}`)
  const question = contentListeningQuestion(f.working, sha('candidate-video'), 2)
  f.review.entry.content_review.audio.session_id = session.id
  f.review.entry.content_review.audio.question_call_id = callId
  session.append('tool/call', { turn: 1, step: 1, callId, name: 'ask_user_question', arguments: JSON.stringify({ questions: [question] }) })
  session.append('tool/result', { turn: 1, step: 1, message: createToolResultMessage({ callId, isError: false,
    content: [{ type: 'text', text: JSON.stringify({ answers: [{ id: question.id, selected: [question.options[0]!.label] }] }) }] }) },
  { surfaceOp: 'append' })
  await recordContentObservations(f, h)
  const contentReview = await verifyEpisodeContentReview({ project: f.project, episode: '41', output: f.working,
    outputSha256: sha('candidate-video'), duration: 2, sources: [{ shot: 1, sha256: sha('current-source'), duration: 2 }],
    cuts: [], verifier: verifiedContent })
  const staged = { ...await readFixture<Record<string, unknown>>(f.receipt), content_review: contentReview }
  await f.json(f.receipt, staged)
  const verify = (changes = {}) => h.ctx.serial('jubian/verify-serial-video-delivery', {
    session: h.owner.session, projectDir: f.project, scriptId: 5933, episode: 41, file: f.video, signal, ...changes,
  })
  const presentation = await h.execute('present', relative(f.root, f.video))
  expect(presentation.isError, JSON.stringify(presentation.error)).toBe(false)
  await expect(verify()).resolves.toBe(true)
  await expect(verify({ scriptId: 5934 })).resolves.toBeUndefined()
  await expect(verify({ episode: 40 })).resolves.toBeUndefined()
  await expect(verify({ projectDir: f.root })).resolves.toBeUndefined()
  await expect(verify({ file: f.working })).resolves.toBeUndefined()
  const archive = { project: f.project, draft: f.draft, receipt: f.receipt, sha256: sha('candidate-video') }
  await expect(verify({ archive })).resolves.toBe(true)
  const projectAlias = join(f.root, 'same-project-alias')
  await symlink(f.project, projectAlias, 'junction')
  await expect(verify({ projectDir: projectAlias, archive })).resolves.toBe(true)
  for (const patch of [{ project: f.root }, { receipt: f.working }, { draft: f.working }, { sha256: sha('other-video') }]) {
    await expect(verify({ archive: { ...archive, ...patch } })).resolves.toBeUndefined()
  }
  await f.json(f.receipt, { ...staged, speech_pending: ['本集尚未核对的对白'] })
  await expect(verify()).resolves.toBeUndefined()
  await expect(verify({ archive })).resolves.toBe(true)
  const draftMetadata = join(f.draft, 'draft_meta_info.json'), originalMetadata = await readFile(draftMetadata)
  await writeFile(draftMetadata, 'corrupted draft')
  await expect(verify({ archive })).resolves.toBeUndefined()
  await writeFile(draftMetadata, originalMetadata)
  await f.json(f.receipt, staged)
  await writeFile(f.subtitle, 'changed subtitle')
  await expect(verify()).resolves.toBeUndefined()
  await expect(verify({ archive })).resolves.toBeUndefined()
})

it('rechecks missing listening and strict speech evidence in every scoped delivery exit', async () => {
  const f = await fixture(), mode = { unattended: false, unattendedAgent: true }, h = await formalHost(f, true, mode)
  f.review.entry.audio = 'unverified'
  Object.assign(f.review.entry.content_review.audio, { status: 'unverified', session_id: undefined, question_call_id: undefined, ranges: [] })
  await recordContentObservations(f, h)
  const contentReview = await verifyEpisodeContentReview({ project: f.project, episode: '41', output: f.working,
    outputSha256: sha('candidate-video'), duration: 2, sources: [{ shot: 1, sha256: sha('current-source'), duration: 2 }],
    cuts: [], verifier: verifiedContent, deferListening: true })
  expect(contentReview.pending).toEqual([LISTENING_PENDING])
  const base = await readFixture<Record<string, unknown>>(f.receipt)
  const staged = { ...base, content_review: contentReview, speech_evidence_sha256: sha('fixture strict speech comparison') }
  await f.json(f.receipt, staged)
  for (const name of ['present', 'send_file', 'dsh_im_return_file']) {
    const result = await h.execute(name, f.video)
    expect(result.isError, JSON.stringify(result.error)).toBe(false)
  }
  for (const receipt of [{ ...staged, speech_evidence_sha256: undefined }, { ...staged, speech_pending: ['已发现音画错位'] }]) {
    await f.json(f.receipt, receipt)
    expect(JSON.stringify(await h.execute('present', f.video))).toContain('顺延试听前须完成当前成片的严格声文检查')
  }
  await f.json(f.receipt, { ...staged, content_review: { ...contentReview, pending: undefined } })
  expect(JSON.stringify(await h.execute('send_file', f.video))).toContain('内容审查或实际观察文件与归档时不同')
  await f.json(f.receipt, staged)
  mode.unattendedAgent = false
  for (const name of ['present', 'send_file', 'dsh_im_return_file']) {
    const result = await h.execute(name, f.video)
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result)).toContain('CONTENT_REVIEW_PENDING')
  }
})

it('uses the real Loader policy to reject unobserved content before presentation and both attachment executors', async () => {
  const f = await fixture(), h = await formalHost(f)
  for (const name of ['present', 'send_file', 'dsh_im_return_file']) {
    const unobserved = await h.execute(name, relative(f.root, f.video))
    expect(unobserved.isError).toBe(true)
    expect(JSON.stringify(unobserved)).toContain('SOURCE_QA_SESSION')
  }
  expect(h.owner.session.snapshotEvents().filter(event => event.type === 'deliverables/presented')).toHaveLength(0)
  await writeFile(f.subtitle, 'changed text after stage')
  for (const name of ['present', 'send_file', 'dsh_im_return_file']) {
    const result = await h.execute(name, relative(f.root, f.video))
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result)).toContain('SOURCE_QA_SESSION')
  }
  expect(h.sent).toEqual([])
  expect(h.owner.session.snapshotEvents().filter(event => event.type === 'deliverables/presented')).toHaveLength(0)
})

it('refuses formal presentation when the Host lacks the observation verification service', async () => {
  const f = await fixture(), h = await formalHost(f, false)
  const result = await h.execute('present', relative(f.root, f.video))
  expect(result.isError).toBe(true)
  expect(JSON.stringify(result)).toContain('short_drama_delivery_content')
  expect(h.owner.session.snapshotEvents().filter(event => event.type === 'deliverables/presented')).toHaveLength(0)
})

it('preserves an attachment provider no-op with no selected file', async () => {
  const f = await fixture(), h = await formalHost(f)
  const result = await executeModelToolFixture(h.ctx, { name: 'send_file', callId: ToolCallId(`no-file-${++serial}`),
    arguments: {}, agent: h.owner, signal })
  expect(result.isError).toBe(false)
  expect(h.sent).toEqual([])
})

it('does not lend a user Session review to an agentless attachment operation', async () => {
  const f = await fixture(), h = await formalHost(f)
  const result = await executeModelToolFixture(h.ctx, { name: 'send_file', callId: ToolCallId(`agentless-send-${++serial}`),
    arguments: { path: f.video }, signal })
  expect(result.isError).toBe(true)
  expect(JSON.stringify(result)).toContain('SOURCE_QA_SESSION')
  expect(h.sent).toEqual([])
})

it('requires staging for episode upload folders alongside a bound production root without blocking previews', async () => {
  const f = await fixture(), h = await formalHost(f)
  const upload = join(f.root, '视频', '第46集', '00-交付上传', '46.mp4')
  const nestedUpload = join(f.project, '视频', '第46集', '00-交付上传', '46.mp4')
  const preview = join(f.root, '视频', '第46集', '01-修复候选', '46.mp4')
  const source = join(f.project, 'video', '46', 'shot_001.mp4')
  for (const path of [upload, nestedUpload, preview, source]) {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, 'manual video')
  }
  for (const name of ['present', 'send_file', 'dsh_im_return_file']) {
    const result = await h.execute(name, relative(f.root, upload))
    expect(result.isError).toBe(true)
    expect(result.error?.info).toMatchObject({ name: 'ShortDramaUploadError', code: 'SHORT_DRAMA_UPLOAD_UNSTAGED' })
  }
  expect((await h.execute('present', relative(f.root, nestedUpload))).isError).toBe(true)
  expect((await h.execute('present', relative(f.root, preview))).isError).toBe(false)
  expect((await h.execute('present', relative(f.root, source))).isError).toBe(false)
  expect(h.sent).toEqual([])
})

it('does not treat an unrelated upload folder as a bound short-drama delivery', async () => {
  const f = await fixture(), h = await formalHost(f)
  const unrelated = join(f.root, 'other', '视频', '第46集', '00-交付上传', '46.mp4')
  await mkdir(dirname(unrelated), { recursive: true })
  await writeFile(unrelated, 'unrelated video')
  expect((await h.execute('present', relative(f.root, unrelated))).isError).toBe(false)
})

it('accepts only a byte-identical upload copy of the same currently staged episode', async () => {
  const f = await fixture(), h = await formalHost(f)
  const sibling = join(f.root, '视频', '第41集', '00-交付上传', '41.mp4')
  const local = join(f.episode, '00-交付上传', '41.mp4')
  for (const path of [sibling, local]) {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, await readFile(f.video))
    await expect(validateShortDramaDelivery([path], signal, undefined, verifiedContent)).resolves.toBeUndefined()
  }
  for (const name of ['send_file', 'dsh_im_return_file']) {
    expect(JSON.stringify(await h.execute(name, relative(f.root, sibling)))).toContain('SOURCE_QA_SESSION')
  }
  await writeFile(sibling, 'altered upload copy')
  await expect(validateShortDramaDelivery([sibling], signal, undefined, verifiedContent)).rejects.toThrow('short_drama_delivery_changed')
  await writeFile(sibling, await readFile(f.video))
  await writeFile(f.subtitle, 'modified after stage')
  await expect(validateShortDramaDelivery([sibling], signal, undefined, verifiedContent)).rejects.toThrow('short_drama_delivery_changed')
})

it('accepts a copy next to its own nonstandard staged episode but does not guess a sibling upload location', async () => {
  const f = await fixture(1, '其他位置'), h = await formalHost(f)
  const local = join(f.episode, '00-交付上传', '41.mp4')
  const sibling = join(f.root, '视频', '第41集', '00-交付上传', '41.mp4')
  for (const path of [local, sibling]) {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, await readFile(f.video))
  }
  await expect(validateShortDramaDelivery([f.video], signal, undefined, verifiedContent)).resolves.toBeUndefined()
  await expect(validateShortDramaDelivery([local], signal, undefined, verifiedContent)).resolves.toBeUndefined()
  expect(JSON.stringify(await h.execute('present', relative(f.root, sibling)))).toContain('short_drama_delivery_unstaged')
})

it.each(['invalid-episode', 'different-parent', 'different-project'] as const)(
  'does not invent a staged path for a registered %s upload', async (kind) => {
    const f = await fixture()
    const folder = kind === 'invalid-episode' ? join(f.project, 'draft', '00-交付上传')
      : join(f.root, 'elsewhere', '第41集', '00-交付上传')
    const path = join(folder, '41.mp4')
    await mkdir(folder, { recursive: true })
    await writeFile(path, await readFile(f.video))
    const project = kind === 'different-project' ? join(f.root, 'another-project') : f.project
    await expect(validateShortDramaDelivery([path], signal, new Map([[path, project]]), verifiedContent))
      .rejects.toThrow('short_drama_delivery_unstaged')
  },
)

it('preserves modified draft status and the caller verifier for a staged upload copy', async () => {
  const f = await fixture(), path = join(f.episode, '00-交付上传', '41.mp4')
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, await readFile(f.video))
  await writeFile(join(f.draft, 'draft_content.json'), '{"edited":true}')
  const verifier = vi.fn(verifiedContent)
  await expect(validateShortDramaDelivery([path], signal, undefined, verifier)).resolves.toEqual([
    { episode: '41', draft: f.draft, status: 'modified_unverified' },
  ])
  expect(verifier).toHaveBeenCalled()
})

it('rejects an upload directory redirected outside the project', async () => {
  const f = await fixture(), outside = join(f.root, 'outside-upload'), upload = join(f.episode, '00-交付上传')
  await mkdir(outside)
  await writeFile(join(outside, '41.mp4'), await readFile(f.video))
  await symlink(outside, upload, process.platform === 'win32' ? 'junction' : 'dir')
  await expect(validateShortDramaDelivery([join(upload, '41.mp4')], signal, undefined, verifiedContent))
    .rejects.toMatchObject({ name: 'ShortDramaUploadError', code: 'SHORT_DRAMA_UPLOAD_SCOPE' })
})

it('registers relative native output paths from the actual episode report and Session cwd', async () => {
  const f = await fixture(), h = await formalHost(f), output = join(f.root, 'manual-native.mp4')
  await writeFile(output, 'current-native-output')
  h.ctx.tools.register(defineTool({ name: 'drama_render', description: 'offline native report fixture',
    parameters: { project: { type: 'string', required: true }, method: { type: 'string', required: true } },
    output: { schema: { type: 'object', additionalProperties: true }, render: () => [{ type: 'text', text: 'native result' }] },
    execute: async () => ({ ok: true, project: relative(f.root, f.project), output: relative(f.project, output) }) }))
  const rendered = await executeModelToolFixture(h.ctx, { name: 'drama_render', callId: ToolCallId(`register-${++serial}`),
    arguments: { method: 'render', project: relative(f.root, f.project) }, agent: h.owner, signal })
  expect(rendered.isError).toBe(false)
  const delivery = await h.execute('present', relative(f.root, output))
  expect(delivery.isError).toBe(true)
  expect(JSON.stringify(delivery)).toContain('short_drama_delivery_unstaged')
})

it('registers an agentless native output using its explicit project when the report omits the project', async () => {
  const f = await fixture(), h = await formalHost(f), output = join(f.root, 'agentless-native.mp4')
  await writeFile(output, 'current-native-output')
  h.ctx.tools.register(defineTool({ name: 'drama_render', description: 'agentless native report fixture',
    parameters: { project: { type: 'string', required: true }, method: { type: 'string', required: true } },
    output: { schema: { type: 'object', additionalProperties: true }, render: () => [{ type: 'text', text: 'native result' }] },
    execute: async () => ({ ok: true, output }) }))
  const result = await executeModelToolFixture(h.ctx, { name: 'drama_render', callId: ToolCallId(`agentless-${++serial}`),
    arguments: { method: 'render', project: f.project }, signal })
  expect(result.isError).toBe(false)
  const delivery = await h.execute('present', output)
  expect(delivery.isError).toBe(true)
  expect(JSON.stringify(delivery)).toContain('short_drama_delivery_unstaged')
})

it.each(['prepare', 'incomplete-report', 'failed-render'] as const)('does not register %s as a completed native render', async (kind) => {
  const f = await fixture(), h = await formalHost(f), output = join(f.root, 'unregistered-work.mp4')
  await writeFile(output, 'work file')
  h.ctx.tools.register(defineTool({ name: 'drama_render', description: 'work report fixture',
    parameters: { project: { type: 'string', required: true }, method: { type: 'string', required: true } },
    output: { schema: { type: 'object', additionalProperties: true }, render: () => [{ type: 'text', text: 'work result' }] },
    execute: async () => {
      if (kind === 'failed-render') throw Error('render did not complete')
      return { ok: kind !== 'incomplete-report', output }
    } }))
  const result = await executeModelToolFixture(h.ctx, { name: 'drama_render', callId: ToolCallId(`work-${++serial}`),
    arguments: { method: kind === 'prepare' ? 'prepare' : 'render', project: f.project }, agent: h.owner, signal })
  expect(result.isError).toBe(kind === 'failed-render')
  expect((await h.execute('present', output)).isError).toBe(false)
})

it.skipIf(process.platform !== 'win32')('accepts Windows path case variations of the same staged candidate', async () => {
  const f = await fixture()
  await expect(validateShortDramaDelivery([f.video.toUpperCase()], signal, undefined, verifiedContent)).resolves.toBeUndefined()
})

it('reproduces direct export bypass without the policy and removes its listeners on dispose', async () => {
  const f = await fixture(), h = await formalHost(f)
  await h.policy.dispose()
  expect((await h.execute('present', f.working)).isError).toBe(false)
  expect((await h.execute('dsh_im_return_file', f.working)).isError).toBe(false)
  expect(h.sent).toEqual([f.working])
})

it('keeps a production assignment open after a rejected video even if its report was presented', async () => {
  const f = await fixture(), h = await formalHost(f, true, { unattended: true })
  const session = h.owner.session
  const brief = session.append('user/message', createUserMessage({ source: { kind: 'user' },
    content: [{ type: 'text', text: 'Deliver episode 41' }] }), { surfaceOp: 'append' })
  const report = (since: number = brief.seq) => h.ctx.serial('deliverables/validate-completion', session.snapshotEvents(), since, f.root)
  await expect(report()).resolves.toBeUndefined()
  const callId = ToolCallId('real-video-attempt')
  // Raw tool arguments may use a different spelling of the project than the native presentation.
  const projectAlias = join(f.root, 'project-alias')
  await symlink(f.project, projectAlias, process.platform === 'win32' ? 'junction' : 'dir')
  const attempted = join(projectAlias, 'exports', '41.mp4')
  session.append('tool/call', { turn: 1, step: 1, name: 'present', callId, arguments: JSON.stringify({ files: [{ path: attempted }] }) })
  const rejection = await h.execute('present', attempted)
  expect(JSON.stringify(rejection.content)).toContain('short_drama_delivery_unstaged')
  session.append('tool/result', { turn: 1, step: 1, message: createToolResultMessage({
    callId, content: rejection.content, isError: true,
  }) }, { surfaceOp: 'append' })
  const note = join(f.root, 'report.md')
  await writeFile(note, 'Processing report')
  expect((await h.execute('present', note)).isError).toBe(false)
  await expect(report()).rejects.toThrow('41.mp4')
  const otherProject = await fixture()
  for (const unrelated of [f.video.replace('第41集.mp4', '第42集.mp4'), join(f.root, 'other', '01_可交付视频', '第41集.mp4'),
    join(f.root, '41.mp4'), otherProject.video]) {
    session.append('deliverables/presented', { turn: 1, callId: ToolCallId('other-' + String(++serial)), files: [{ path: unrelated }] })
  }
  await expect(report()).rejects.toThrow('41.mp4')
  await expect(report(session.seq)).resolves.toBeUndefined()
  f.review.entry.content_review.audio.status = 'unverified'
  await recordContentObservations(f, h)
  const contentReview = await verifyEpisodeContentReview({ project: f.project, episode: '41', output: f.working,
    outputSha256: sha('candidate-video'), duration: 2, sources: [{ shot: 1, sha256: sha('current-source'), duration: 2 }],
    cuts: [], verifier: verifiedContent, unattended: true })
  await f.json(f.receipt, { ...await readFixture<Record<string, unknown>>(f.receipt), content_review: contentReview })
  const presented = await h.execute('present', f.video)
  expect(presented.isError, JSON.stringify(presented.error)).toBe(false)
  await expect(report()).resolves.toBeUndefined()
})

it('validates the batch mandate only for final handover, not a coordinator-assigned subtitles step', async () => {
  const files = await fixture(), host = await formalHost(files, true, { unattended: true })
  const session = host.owner.session
  const original = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text',
    text: '无人值守制作第71至129集，保存每集成片和同版可编辑剪映草稿。' }] })
  const start = session.append('user/message', original, { surfaceOp: 'append' }).seq
  const assigned = { originalMessages: async () => [original], session, signal }
  const check = (intermediate = false) => host.ctx.serial('deliverables/validate-completion', session.snapshotEvents(),
    start, files.project, { ...assigned, ...intermediate ? { intermediateStage: true as const } : {} })
  await expect(check()).rejects.toThrow(/第 71 集.*第 129 集/u)
  await expect(check(true)).resolves.toBeUndefined()
  const callId = ToolCallId('invalid-handover')
  session.append('tool/call', { turn: 1, step: 1, callId, name: 'present',
    arguments: JSON.stringify({ files: [{ path: files.working }] }) })
  const rejection = await host.execute('present', files.working)
  expect(JSON.stringify(rejection.content)).toContain('short_drama_delivery_unstaged')
  session.append('tool/result', { turn: 1, step: 1, message: createToolResultMessage({
    callId, content: rejection.content, isError: true,
  }) }, { surfaceOp: 'append' })
  await expect(check(true)).rejects.toThrow('41.mp4')
})

it('retains a candidate-only repair of episodes 5–7 and reports each missing draft pair', async () => {
  const f = await fixture(), h = await formalHost(f)
  const session = h.owner.session, briefSeq = session.seq
  const original = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text:
    '请在当前短剧工作区做第 5～7 集成片返工实测（零新增付费，不开始第 10 集）。随后只修这三集的上述确认问题，'
    + '在 _probe/repair-138-episodes-05-07 下保存每集候选 MP4、对应可编辑剪映草稿和简要验收回执。'
    + '保留原交付视频、已有候选、来源回执和原剪映草稿，暂时不要替换、删、覆盖或整理交付目录。' }] })
  const candidate = join(f.project, '_probe', '5-repair.mp4'), note = join(f.project, 'report.md')
  await mkdir(dirname(candidate), { recursive: true })
  await writeFile(candidate, 'existing repair output')
  await writeFile(note, 'The candidate and original draft have different versions.')
  expect((await h.execute('present', candidate)).isError).toBe(false)
  expect((await h.execute('present', note)).isError).toBe(false)
  const check = () => h.ctx.serial('deliverables/validate-completion', session.snapshotEvents(), briefSeq, f.root, {
    originalMessages: async () => [original], session, signal,
  })
  await expect(check()).rejects.toThrow(/第 5 集.*第 6 集.*第 7 集/u)
  await expect(check()).rejects.not.toThrow(/第 10 集/u)
  expect(await readFile(candidate, 'utf8')).toBe('existing repair output')
})

it('reports a missing project binding only for scoped short-drama delivery', async () => {
  const f = await fixture(), h = await formalHost(f)
  const session = h.owner.session, cwd = join(f.root, 'unlinked')
  await mkdir(cwd)
  const check = (text: string) => h.ctx.serial('deliverables/validate-completion', session.snapshotEvents(), session.seq, cwd, {
    originalMessages: async () => [createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })], session, signal,
  })
  await expect(check('保存第 41 集 MP4 和剪映草稿')).rejects.toThrow('没找到当前短剧项目的有效绑定')
  await expect(check('保存每集成片和剪映草稿')).rejects.toThrow('没找到当前短剧项目的有效绑定')
  await expect(check('给我导出成片和剪映草稿')).resolves.toBeUndefined()
})

it('requires the actual Pei EP10 assignment to stage only episode 10 and its paired draft', async () => {
  const f = await fixture(), h = await formalHost(f)
  const session = h.owner.session, briefSeq = session.seq
  const text = '请从主会话派发一个无人值守制作任务，把《裴总，你女儿长了乌鸦嘴》第10集从定稿做到可交付。'
    + String.raw`工作区是 D:\Muse\剧变\裴总，你女儿长了乌鸦嘴，剧变项目7241。`
    + '只做第10集；按这次授权登记本集制作范围，先查原订单，别重做前9集或提前开始第11集。'
    + '按本项目预算和交付要求自行分镜、核对素材和每位说话人的声线、生成并逐镜转高清、自检和局部返工。'
    + '最终成片严格超过60秒，按真实剧情安排时长，竖屏1440×2560、60帧、视频码率至少4.6 Mbps，单行朱雀仿宋、音画对齐、统一片尾。'
    + '交付验过的 MP4 和同版可编辑剪映草稿，把实际路径、问题与复验、用时和费用报回主会话。'
    + '执行时无人催跑、无人帮找问题；能自己处理就完成，确需人工或授权不清就如实报告具体卡点。'
  const original = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })
  await expect(h.ctx.serial('deliverables/validate-completion', session.snapshotEvents(), briefSeq, f.root, {
    originalMessages: async () => [original], session, signal,
  })).rejects.toThrow(/本轮同版草稿交付待修：第 10 集缺少已归档成片、同版草稿及回执。保留候选/u)
})

it('checks the real staged draft at completion, leaves other episodes alone, and accepts the restored pair', async () => {
  const f = await fixture(1, '_probe/repair-staging'), h = await formalHost(f, true, { unattended: true })
  const session = h.owner.session, briefSeq = session.seq
  f.review.entry.content_review.audio.status = 'unverified'
  await recordContentObservations(f, h)
  const contentReview = await verifyEpisodeContentReview({ project: f.project, episode: '41', output: f.working,
    outputSha256: sha('candidate-video'), duration: 2, sources: [{ shot: 1, sha256: sha('current-source'), duration: 2 }],
    cuts: [], verifier: verifiedContent, unattended: true })
  const sourceFolder = join(f.draft, 'materials'), copy = join(sourceFolder, 'native-draft-only-source.mp4')
  const copyBytes = 'editable draft retains these bytes'
  await mkdir(sourceFolder)
  await writeFile(copy, copyBytes)
  const draftRecord = await readFixture<FixtureDraft>(f.draftSource)
  draftRecord.materials.push({ path: copy, sha256: sha(copyBytes) })
  const draftSha = await f.json(f.draftSource, draftRecord)
  await f.json(f.receipt, { ...await readFixture<Record<string, unknown>>(f.receipt),
    draft_source_sha256: draftSha, content_review: contentReview })
  const presented = await h.execute('present', f.video)
  expect(presented.isError, JSON.stringify(presented.content)).toBe(false)
  const other = await fixture()
  session.append('deliverables/presented', { turn: 1, callId: ToolCallId('auxiliary-export'),
    files: [{ path: join(dirname(f.video), 'comparison.mp4') }, { path: other.video }] })
  const check = (request: string, revised?: string) => h.ctx.serial('deliverables/validate-completion', session.snapshotEvents(), briefSeq, f.root, {
    originalMessages: async () => [request, ...(revised === undefined ? [] : [revised])]
      .map(text => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })), session, signal,
  })
  const request = '第 1–9 集已交付，不用重做。请做第 41 集。保存成片和可编辑剪映草稿。'
  await expect(check(request)).resolves.toBeUndefined()
  await expect(check('保存本集成片和对应可编辑剪映草稿。')).resolves.toBeUndefined()
  await expect(check('先输出第 41 集 MP4 和草稿，参考第 3 集。')).resolves.toBeUndefined()
  await expect(check('保存第 41～42 集成片与同版剪映草稿。')).rejects.toThrow(/第 42 集缺少/u)
  await expect(check('把整部剧做完。保存成片和对应可编辑剪映草稿。')).rejects.toThrow('没有可核对的交付集号')
  await rm(copy)
  await expect(check(request)).rejects.toThrow(/第 41 集.*草稿引用素材缺失.*native-draft-only-source\.mp4/u)
  await writeFile(copy, copyBytes)
  fileFailure.resolveFailure = { path: copy, reason: Object.assign(new Error('共享素材访问被拒绝'), { code: 'EACCES' }) }
  await expect(check(request)).rejects.toThrow(/第 41 集.*共享素材访问被拒绝/u)
  fileFailure.resolveFailure = { path: copy, reason: '素材提供方返回未分类错误' }
  await expect(check(request)).rejects.toThrow(/第 41 集.*素材提供方返回未分类错误/u)
  fileFailure.resolveFailure = undefined
  const displaced = join(f.root, 'outside-draft-materials')
  await rename(sourceFolder, displaced)
  await symlink(displaced, sourceFolder, process.platform === 'win32' ? 'junction' : 'dir')
  await expect(check(request)).rejects.toThrow(/第 41 集.*草稿引用素材已变化或越出项目/u)
  await rm(sourceFolder)
  await rename(displaced, sourceFolder)
  const native = join(f.draft, 'draft_meta_info.json'), bytes = await readFile(native)
  await rm(native)
  await expect(check(request)).rejects.toThrow(/第 41 集.*草稿缺失/u)
  await expect(check(request, '这轮只审片，草稿不用交付。')).resolves.toBeUndefined()
  await expect(check('这轮只预览第 41 集，写一个报告看看成片和剪映草稿差异。')).resolves.toBeUndefined()
  await writeFile(native, 'stale metadata')
  await expect(check(request)).rejects.toThrow(/第 41 集.*偏离/u)
  await writeFile(native, bytes)
  await expect(check(request, '继续。')).resolves.toBeUndefined()
})

it('recovers the relative path at call time and ignores unrelated or malformed failed presentations', async () => {
  const f = await fixture(), h = await formalHost(f)
  const session = h.owner.session, since = session.seq - 1
  session.append('working-directory/change', { cwd: f.project })
  const recordError = (name: string, args: string) => {
    const callId = ToolCallId('negative-' + String(++serial))
    session.append('tool/call', { turn: 1, step: 1, name, callId, arguments: args })
    session.append('tool/result', { turn: 1, step: 1, message: createToolResultMessage({
      callId, content: [{ type: 'text', text: 'Error: short_drama_delivery_unstaged: episode not staged' }], isError: true,
    }) }, { surfaceOp: 'append' })
  }
  recordError('read', '{}')
  recordError('present', '{not valid json')
  recordError('present', JSON.stringify({ files: [{ path: 'report.md' }, { path: join(f.root, 'unrelated.mp4') }] }))
  const verify = () => h.ctx.serial('deliverables/validate-completion', session.snapshotEvents(), since, f.root)
  await expect(verify()).resolves.toBeUndefined()
  recordError('present', JSON.stringify({ files: [{ path: 'exports/41.mp4' }] }))
  session.append('working-directory/change', { cwd: f.root })
  await expect(verify()).rejects.toThrow('41.mp4')
  const exportsAlias = join(f.root, 'export-alias')
  await symlink(dirname(f.working), exportsAlias, process.platform === 'win32' ? 'junction' : 'dir')
  session.append('deliverables/presented', { turn: 1, callId: ToolCallId('same-file'),
    files: [{ path: join(exportsAlias, '41.mp4') }] })
  await expect(verify()).resolves.toBeUndefined()
})
