/** The plugin entry: its registration, its argument resolution, and one call per method. */

import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createToolResultMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import SandboxPolicy from '@deepseek-ai/dsh-sandbox-policy'
import { SessionId } from '@deepseek-ai/dsh-session'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { defineTool, validateJsonSchemaValue } from '@deepseek-ai/dsh-tools'
import { TOOL_BODY_META_KEY } from '@deepseek-ai/dsh-tools/pipeline'
import { apply, Config, inject, name, resolveCall, resolveSettings, runDramaRender } from '../src/index.ts'
import * as Audio from '../src/audio.ts'
import * as LocalClipEvidence from '../src/local-clip-evidence.ts'
import * as LocalPatchOrigin from '../src/local-dialogue-patch-origin.ts'
import { offlineWordReceipt, type OfflineWordReceiptVerifier } from '../src/offline-word-evidence.ts'
import type { LocalDialoguePatchSourceBinding } from '../src/source-qa.ts'
import * as Speech from '../src/speech-coverage.ts'
import * as Staging from '../src/stage-delivery.ts'
import * as VideoInspection from '@deepseek-ai/dsh-tool-video-inspect/source-qa'
import { episodePaths } from '../src/paths.ts'
import { verifyPreparedSubtitleClock } from '../src/prepare.ts'
import { writeSubtitleClock } from '../src/subtitle-clock.ts'
import { readTimeline } from '../src/timeline.ts'
import * as RenderMedia from '../src/ffmpeg.ts'
import type { DramaRenderReport, ProcessChannel, RenderSettings } from '../src/types.ts'
import {
  cleanup,
  decodeHandler,
  framemd5Line,
  probeHandler,
  renderedPictureProbe,
  runContext,
  shippedEndingAsset,
  srtDocument,
  stubChannel,
  tempProject,
  timelineJson,
  writePlaceholder,
  type StubHandler,
} from './harness.ts'

const temporary: string[] = []

afterEach(async () => {
  await Promise.all(temporary.splice(0).map(async (dir) => { await cleanup(dir) }))
})

/** Mount the plugin against a stub tool registry and return what it registered. */
function mount(config: Config = {}): ToolDefinition[] {
  const registered: ToolDefinition[] = []
  const ctx = Object.assign(new Context(), {
    tools: {
      register: (definition: ToolDefinition) => {
        registered.push(definition)
        return () => {}
      },
    },
  })
  apply(ctx, config)
  return registered
}

/** The one `drama_render` definition this package registers. */
function dramaRender(): ToolDefinition {
  const tool = mount().find(candidate => candidate.name === 'drama_render')
  if (tool === undefined) throw new Error('drama_render was not registered')
  return tool
}

/** Run one call with injected settings and validate it against the tool's own output schema. */
async function run(
  args: Parameters<typeof runDramaRender>[0],
  settings: RenderSettings,
): Promise<DramaRenderReport> {
  const tool = dramaRender()
  const value = await runDramaRender(args, settings)
  expect(validateJsonSchemaValue(tool.output.schema, value, '')).toEqual([])
  return value
}

/** The settings a test run resolves, with an injected channel. */
function settingsWith(channel: ProcessChannel): RenderSettings {
  return { ...resolveSettings({ ffmpegPath: 'ffmpeg', ffprobePath: 'ffprobe' }), channel }
}

it('checks an unattended render against timed source OCR without enabling OCR for a neighboring manual session', async () => {
  const ctx = new Context(), project = await tempProject()
  temporary.push(project)
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
  await ctx.plugin(SandboxPolicy, { mode: 'workspace-write', workspaceRoot: project })
  await ctx.plugin(Storage)
  await ctx.plugin(StorageJson, { root: join(project, 'host') })
  await ctx.plugin(StorageDomain, { backend: 'json', routes: {} })
  const driver = await mountAgentLoopTestHarness(ctx)
  const owner = await driver.create(SessionId('ep10-source-qa-owner'), {}, { cwd: project })
  const manual = await driver.create(SessionId('ep10-source-qa-manual'), {}, { cwd: project })
  ctx.provide('sessionCoordinator', { mode: { unattended: false }, isUnattendedProduction: (agent: typeof owner) => agent === owner } as never)
  await ctx.plugin({ name: 'source-qa-render', inject, apply })
  const paths = episodePaths(project, '10')
  const source = join(project, 'P4.mp4'), prepared = join(paths.videoDir, 'shot_001.mp4')
  const delivery = { visual_medium: 'animation_3d', width: 320, height: 180, fps: 25 }
  await mkdir(paths.videoDir, { recursive: true })
  await mkdir(join(project, 'editing'), { recursive: true })
  await mkdir(join(project, 'exports'), { recursive: true })
  await writeFile(paths.output, 'previous candidate')
  await writeFile(join(project, 'project_config.json'), JSON.stringify({ jubian_script_id: 1, project_bible: { delivery } }))
  await writeFile(paths.timeline, JSON.stringify({ clips: [{ shot: 1, start_us: 0, duration_us: 20_000_000 }], body_end: 20, delivery }))
  await writeFile(paths.subtitle, '1\n00:00:08,200 --> 00:00:09,450\n给我女儿买几件衣服\n\n2\n00:00:18,100 --> 00:00:19,350\n剩下的全部包起来\n')
  await writeFile(paths.sources, JSON.stringify({ shots: [{ shot: 1, video: source, package: 4 }] }))
  await writeFile(source, 'selected source version')
  await copyFile(source, prepared)
  const rawPath = join(project, 'local-ocr.json')
  const frames = Array.from({ length: 40 }, (_, index) => ({ timestamp_seconds: index / 2, image_height: 180,
    lines: index === 17 ? [{ text: '给我女儿买几件衣服', bounding_box: { y: 124, height: 10 } }]
      : index === 38 ? [{ text: '生下的全部包起来', bounding_box: { y: 124, height: 10 } }] : [] }))
  const scan = { path: source, source_version: 'first', duration_seconds: 20, interval: { start_seconds: 0, end_seconds: 20 },
    scan_status: 'complete', coverage: { failed_frame_count: 0, planned_frame_count: 40,
      processed_frame_count: 40, frame_interval_seconds: 0.5 } }
  const bytes = JSON.stringify({ schema_version: 1, evidence_algorithm: 'decoded-pts-spatial-v2', ...scan, frames })
  const ocr = vi.fn(async () => {
    await writeFile(rawPath, bytes)
    return { ...scan, raw_json_path: rawPath, raw_json_sha256: createHash('sha256').update(bytes).digest('hex') }
  })
  ctx.tools.register(defineTool({ name: 'video_ocr', description: 'Local OCR fixture',
    parameters: { file_path: { type: 'string', required: true }, start_seconds: { type: 'number' }, frame_interval_seconds: { type: 'number' } },
    output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    execute: ocr }))
  const channel = stubChannel([])
  const toolkit = vi.spyOn(RenderMedia, 'createMediaToolkit').mockReturnValue({ ffmpeg: 'ffmpeg', ffprobe: 'ffprobe',
    channel: channel.channel })
  onTestFinished(() => { toolkit.mockRestore() })
  const tool = ctx.tools.get('drama_render')
  if (tool === undefined) throw new Error('Missing renderer')
  const args = { method: 'render', project, episode: 10, last_shot: 1, timeline: paths.timeline, subtitle_srt: paths.subtitle,
    bgm: 'bed.wav' }
  await expect(tool.execute(args, { ...runContext(), agent: manual })).rejects.toThrow('整集原声 master')
  expect(ocr).not.toHaveBeenCalled()
  const result = executeToolFixture(ctx, { ...runContext(), agent: owner, name: 'drama_render', arguments: args })
  await expect(result).resolves.toMatchObject({ isError: true, error: { info: { code: 'SOURCE_SUBTITLE_REPAIR_REQUIRED' } } })
  const report = JSON.stringify((await result).content)
  expect(report).toContain('P4')
  expect(report).toContain('8.500 秒')
  expect(report).toContain('19.000 秒')
  await expect(executeToolFixture(ctx, { ...runContext(), agent: owner, name: 'drama_render', arguments: args }))
    .resolves.toMatchObject({ isError: true, error: { info: { code: 'SOURCE_SUBTITLE_REPAIR_REQUIRED' } } })
  const draft = join(project, '02_剪映草稿', 'EP10')
  await mkdir(draft, { recursive: true })
  const stage = { method: 'stage_delivery', project, episode: 10, timeline: paths.timeline, subtitle_srt: paths.subtitle,
    output: paths.output, draft }
  await expect(tool.execute(stage, { ...runContext(), agent: manual })).rejects.toThrow('缺少完整的单集续跑来源回执')
  const oldCandidate = await executeToolFixture(ctx, { ...runContext(), agent: owner, name: 'drama_render', arguments: stage })
  expect(oldCandidate).toMatchObject({ isError: true, error: { info: { code: 'SOURCE_SUBTITLE_REPAIR_REQUIRED' } } })
  expect(JSON.stringify(oldCandidate.content)).toContain('缺少完整的单集续跑来源回执')
  const reviews = join(project, 'reviews'), packages = join(project, 'episode_packages', '10')
  await mkdir(reviews)
  await mkdir(packages, { recursive: true })
  await writeFile(join(reviews, 'ep10-p01.json'), JSON.stringify({ status: 'pending' }))
  await writeFile(join(packages, 'package.json'), JSON.stringify({ episode: '10', video_tasks: [{ shots: [1] }] }))
  await writeFile(paths.sources, JSON.stringify({ shots: [{ shot: 1, video: source, package: 1 }] }))
  await writeFile(paths.subtitle, '1\n00:00:08,200 --> 00:00:09,450\n换一行对白\n')
  const render = (agent: typeof owner, arguments_: Record<string, unknown>) =>
    executeToolFixture(ctx, { ...runContext(), agent, name: 'drama_render', arguments: arguments_ })
  const resume = { ...args, resume: true }
  for (const pending of [await render(owner, resume), await render(manual, { ...resume, formal_delivery: true })]) {
    expect(pending.isError).toBe(true)
    expect(JSON.stringify(pending.content)).toContain('EP10 镜头 1 P1 缺少本集选源审核')
  }
  for (const preview of [await render(owner, { ...resume, candidate_only: true }), await render(manual, resume)]) {
    expect(preview.isError).toBe(true)
    expect(JSON.stringify(preview.content)).toContain('整集原声 master')
  }
  expect(ocr).toHaveBeenCalledOnce()
  expect(await readFile(paths.output, 'utf8')).toBe('previous candidate')

  const strictDelivery = { ...delivery, audio: { require_music_decision: true } }
  await writeFile(join(project, 'project_config.json'), JSON.stringify({
    jubian_script_id: 1, project_bible: { delivery: strictDelivery },
  }))
  await expect(tool.execute(args, { ...runContext(), agent: manual })).rejects.toThrow('整集原声 master')
  await expect(executeToolFixture(ctx, { ...runContext(), agent: owner, name: 'drama_render', arguments: args }))
    .resolves.toMatchObject({ isError: true, error: { info: { code: 'RENDER_BGM_EVIDENCE_REQUIRED' } } })
  await expect(render(manual, { ...resume, formal_delivery: true }))
    .resolves.toMatchObject({ isError: true, error: { info: { code: 'RENDER_BGM_EVIDENCE_REQUIRED' } } })
  expect(channel.calls).toEqual([])
  expect(ocr).toHaveBeenCalledOnce()
}, 30_000)

/** A project prepared far enough for `render` and `verify` to run. */
async function preparedProject(): Promise<{
  project: string
  timeline: string
  subtitle: string
  bgm: string
  endingAudio: string
  endingEffect: string
  output: string
  shots: string
}> {
  const project = await tempProject()
  temporary.push(project)
  const shots = join(project, 'ep02-shots.json')
  await writePlaceholder(shots, JSON.stringify({ shots: [{ shot: 1, video: 'media/p1-clean.mp4' }] }))
  await writePlaceholder(join(project, 'media', 'p1-clean.mp4'), 'provider video')
  await writePlaceholder(join(project, 'origin', 'ep02.srt'),
    srtDocument([{ start: '00:00:01,680', end: '00:00:03,580', text: '台词' }]))
  await writePlaceholder(join(project, 'video', '02', 'shot_001.mp4'), 'shot one')
  await writePlaceholder(join(project, 'audio', '02.wav'), 'master')
  const timeline = join(project, 'editing', '02-timeline.json')
  await writePlaceholder(timeline, timelineJson([{ shot: 1, startUs: 0, durationUs: 114_733_332 }], 114.733332))
  const bgm = join(project, 'audio', 'bgm.mp3')
  await writePlaceholder(bgm, 'bgm')
  // `render` accepts the ending sound and effect only as the shipped bytes: the
  // fixture copies those bytes in, so no stub can write over the repository's own
  // assets while the checks still read what actually ships.
  const endingAudio = join(project, 'audio', 'ending_audio.mp3')
  const endingEffect = join(project, 'assets', 'ending_effect.mp4')
  await mkdir(join(project, 'assets'), { recursive: true })
  await copyFile(shippedEndingAsset('ending_audio.mp3'), endingAudio)
  await copyFile(shippedEndingAsset('ending_effect.mp4'), endingEffect)
  return {
    project,
    timeline,
    subtitle: join(project, 'origin', 'ep02.srt'),
    bgm,
    endingAudio,
    endingEffect,
    output: join(project, 'export', 'ep02.mp4'),
    shots,
  }
}

/**
 * Build the channel one whole call talks to.
 * @param project - The project root.
 * @returns The stub channel.
 */
function callChannel(project: string): ReturnType<typeof stubChannel> {
  const handlers: StubHandler[] = [
    renderedPictureProbe(),
    probeHandler({
      [join(project, 'media', 'p1-clean.mp4')]: { durationSeconds: 114.733332, video: {}, audio: {} },
      [join(project, 'video', '02', 'shot_001.mp4')]: { durationSeconds: 114.733332, video: {}, audio: {} },
      [join(project, 'export', 'ep02.mp4')]: {
        durationSeconds: 116.733332, sizeBytes: 400_000_000, bitRateBps: 27_000_000, video: {}, audio: {},
      },
      [join(project, 'assets', 'ending_effect.mp4')]: { durationSeconds: 1.02 },
    }),
    call => (call.args.includes('lavfi') ? {} : undefined),
    call => (call.args.includes('-sseof') ? { after: async () => { await writePlaceholder(call.args.at(-1) ?? '', 'png') } } : undefined),
    call => (call.args.includes('framemd5') ? { stdout: `${framemd5Line(0, 'tail')}\n` } : undefined),
    decodeHandler(2),
    call => (call.command === 'ffmpeg'
      ? { after: async () => { await writePlaceholder(call.args.at(-1) ?? '', 'media') } }
      : undefined),
  ]
  return stubChannel(handlers)
}

it.each(['review-pending', 'missing-shot', 'changes-while-capturing-resume', 'changes-before-encoding'] as const)(
  'keeps late source validation consistent on the renderer %s path', async (mode) => {
    const files = await preparedProject(), paths = episodePaths(files.project, '02')
    const source = join(files.project, 'media', 'p1-clean.mp4'), prepared = join(paths.videoDir, 'shot_001.mp4')
    await copyFile(source, prepared)
    await writeFile(join(files.project, 'project_config.json'), '{"jubian_script_id":1}')
    await writeFile(paths.sources, JSON.stringify({ shots: [{ shot: 1, video: source }] }))
    if (mode === 'missing-shot') {
      await writeFile(files.timeline, timelineJson([{ shot: 1, startUs: 0, durationUs: 114_733_332 },
        { shot: 2, startUs: 114_733_332, durationUs: 1_000_000 }], 115.733332))
    }
    const baseChannel = callChannel(files.project).channel
    const lateChange = (command: string, args: readonly string[]) => (mode === 'changes-before-encoding'
      && command === 'ffmpeg' && args.includes('lavfi'))
      || (mode === 'changes-while-capturing-resume' && command === 'ffprobe' && args.at(-1) === prepared)
    const channel: ProcessChannel = { run: async (command, args) => {
      if (lateChange(command, args)) await writeFile(prepared, 'late replacement')
      return baseChannel.run(command, args)
    } }
    const scan = Object.assign(async () => ({ complete: false, ranges: [] }), { signal: new AbortController().signal })
    const call = runDramaRender({ ...files, method: 'render', episode: 2, lastShot: mode === 'missing-shot' ? 2 : 1,
      resume: mode === 'changes-while-capturing-resume', subtitleSrt: files.subtitle }, settingsWith(channel),
    undefined, undefined, undefined, undefined, undefined, undefined, scan)
    if (mode === 'review-pending') {
      const report = await call
      expect(report.ok).toBe(true)
      expect(report.warnings.some(warning => warning.includes('源片对白字待核'))).toBe(true)
    } else {
      const expected = mode === 'missing-shot' ? '缺少已准备的选源'
        : mode === 'changes-while-capturing-resume' ? '源片 OCR 完成后选源发生变化' : '源片 OCR 完成后镜头已变化'
      await expect(call).rejects.toThrow(expected)
    }
  }, 30_000)

it('rejects listening decisions without their transcript mapping and draft arguments on non-staging calls', () => {
  expect(() => resolveCall({ method: 'stage_delivery', project: '.', episode: 2, speechDecisions: 'decisions.json' }))
    .toThrow(/speech_decisions 需要同时提供 speech_transcripts/u)
  expect(() => resolveCall({ method: 'verify', project: '.', episode: 2, draft: 'draft' }))
    .toThrow(/draft 仅用于 stage_delivery/u)
})

it.each([false, true])('carries optional listening artifacts into the real staging entry without accepting an invalid draft: %s', async (speech) => {
  const files = await preparedProject()
  const arguments_ = { method: 'stage_delivery' as const, project: files.project, episode: 2,
    timeline: files.timeline, subtitleSrt: files.subtitle, output: files.output, draft: 'wrong-draft',
    ...(speech ? { speechTranscripts: 'receipts.json', speechDecisions: 'decisions.json' } : {}) }
  const call = resolveCall(arguments_)
  expect(call).toMatchObject({ method: 'stage_delivery', draft: join(files.project, 'wrong-draft') })
  if (speech) expect(call).toMatchObject({ transcriptsPath: join(files.project, 'receipts.json'), decisionsPath: join(files.project, 'decisions.json') })
  else expect(call).not.toHaveProperty('decisionsPath')
  await expect(runDramaRender(arguments_, settingsWith(callChannel(files.project).channel),
    speech ? async () => {} : undefined)).rejects.toThrow(/02_剪映草稿/u)
})

it('uses the available Host proof scope and refuses to reuse it after its providers are disposed', async () => {
  const ctx = new Context(), registered: ToolDefinition[] = []
  // These services activate the registration scope; the independently tested verifier owns their methods.
  ctx.provide('tools', { register: (definition: ToolDefinition) => { registered.push(definition); return () => {} } } as never)
  const binding = { mediaPath: 'source', mediaSha256: 'a'.repeat(64), ocrPath: 'ocr', ocrSha256: 'b'.repeat(64),
    inspectionPath: 'inspection', inspectionSha256: 'c'.repeat(64), sessionId: 'source-session', reviewId: 'review' }
  const verify = vi.fn<VideoInspection.VideoSourceQaVerifier>().mockResolvedValue(undefined)
  const create = vi.spyOn(VideoInspection, 'createVideoSourceQaVerifier').mockResolvedValue(verify)
  let proofProject: string | undefined
  const stage = vi.spyOn(Staging, 'stageEpisodeDelivery').mockImplementation(async (input) => {
    if (input.sourceQaVerifier === undefined) throw Error('Missing render proof consumer')
    await input.sourceQaVerifier(binding, proofProject)
    throw Error('Host proof delegation completed')
  })
  try {
    apply(ctx)
    const tool = registered.find(item => item.name === 'drama_render')
    if (tool === undefined) throw Error('Renderer registration missing')
    const args = { method: 'stage_delivery', project: '.', episode: 2, timeline: 'timeline.json',
      subtitle_srt: 'final.srt', output: 'candidate.mp4', draft: '02_剪映草稿/draft' }
    await expect(tool.execute(args, runContext())).rejects.toThrow('SOURCE_QA_HOST_UNAVAILABLE')
    const providers = await ctx.plugin({ name: 'source-qa-proof-providers', apply(scope: Context) {
      scope.provide('fs', {} as never)
      scope.provide('sandboxPolicy', {} as never)
      scope.provide('sessionProjections', { register: () => () => {} } as never)
    } })
    await vi.waitFor(() => { expect(create).toHaveBeenCalledTimes(1) })
    await vi.waitFor(async () => {
      await expect(tool.execute(args, runContext())).rejects.toThrow('Host proof delegation completed')
    })
    expect(verify).toHaveBeenCalledExactlyOnceWith(undefined, binding, expect.any(AbortSignal))
    proofProject = resolve('source-qa-project')
    const entered = Promise.withResolvers<undefined>()
    verify.mockImplementationOnce(async (_session, _binding, signal) => {
      entered.resolve(undefined)
      await new Promise<void>((_resolve, reject) => {
        const aborted = () => {
          const reason: unknown = signal.reason
          reject(reason instanceof Error ? reason : Error('Unexpected proof cancellation', { cause: reason }))
        }
        if (signal.aborted) aborted()
        else signal.addEventListener('abort', aborted, { once: true })
      })
    })
    const pending = tool.execute(args, runContext())
    const rejected = expect(pending).rejects.toThrow('SOURCE_QA_HOST_UNAVAILABLE')
    await entered.promise
    await providers.dispose()
    await rejected
    expect(verify).toHaveBeenLastCalledWith(undefined, { ...binding, project: proofProject }, expect.any(AbortSignal))
    await expect(tool.execute(args, runContext())).rejects.toThrow('SOURCE_QA_HOST_UNAVAILABLE')
    expect(verify).toHaveBeenCalledTimes(2)
    const replacement = await ctx.plugin({ name: 'replacement-proof-providers', apply(scope: Context) {
      scope.provide('fs', {} as never)
      scope.provide('sandboxPolicy', {} as never)
      scope.provide('sessionProjections', { register: () => () => {} } as never)
    } })
    await vi.waitFor(() => { expect(create).toHaveBeenCalledTimes(2) })
    await vi.waitFor(async () => {
      await expect(tool.execute(args, runContext())).rejects.toThrow('Host proof delegation completed')
    })
    expect(verify).toHaveBeenCalledTimes(3)
    await replacement.dispose()
    await expect(tool.execute(args, runContext())).rejects.toThrow('SOURCE_QA_HOST_UNAVAILABLE')
  } finally {
    stage.mockRestore(); create.mockRestore()
    await ctx.fiber.dispose()
  }
})

it('does not publish a source verifier after its provider is removed during registration', async () => {
  const ctx = new Context(), registered: ToolDefinition[] = []
  ctx.provide('tools', { register: (definition: ToolDefinition) => { registered.push(definition); return () => {} } } as never)
  const started = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<VideoInspection.VideoSourceQaVerifier>()
  const verify = vi.fn<VideoInspection.VideoSourceQaVerifier>().mockResolvedValue(undefined)
  const create = vi.spyOn(VideoInspection, 'createVideoSourceQaVerifier').mockImplementation(async () => {
    started.resolve(undefined)
    return release.promise
  })
  const stage = vi.spyOn(Staging, 'stageEpisodeDelivery').mockImplementation(async (input) => {
    if (input.sourceQaVerifier === undefined) throw Error('Missing render proof consumer')
    await input.sourceQaVerifier({ mediaPath: 'source', mediaSha256: 'a'.repeat(64), ocrPath: 'ocr',
      ocrSha256: 'b'.repeat(64), inspectionPath: 'inspection', inspectionSha256: 'c'.repeat(64),
      sessionId: 'source-session', reviewId: 'review' })
    throw Error('Inactive source verifier was used')
  })
  try {
    apply(ctx)
    const tool = registered.find(item => item.name === 'drama_render')
    if (tool === undefined) throw Error('Renderer registration missing')
    const providers = ctx.plugin({ name: 'delayed-proof-providers', apply(scope: Context) {
      scope.provide('fs', {} as never)
      scope.provide('sandboxPolicy', {} as never)
      scope.provide('sessionProjections', {} as never)
    } })
    await started.promise
    const disposal = providers.dispose()
    release.resolve(verify)
    await disposal
    await expect(tool.execute({ method: 'stage_delivery', project: '.', episode: 2, timeline: 'timeline.json',
      subtitle_srt: 'final.srt', output: 'candidate.mp4', draft: '02_剪映草稿/draft' }, runContext()))
      .rejects.toThrow('SOURCE_QA_HOST_UNAVAILABLE')
    expect(verify).not.toHaveBeenCalled()
  } finally {
    release.resolve(verify)
    stage.mockRestore(); create.mockRestore()
    await ctx.fiber.dispose()
  }
})

it('resumes the original registered unattended call after a late mount and a second in-flight verifier replacement', async () => {
  const files = await preparedProject(), ctx = new Context()
  const signal = new AbortController().signal, entering = Promise.withResolvers<undefined>()
  const candidate = await readFile(files.output).catch(() => Buffer.from('episode candidate'))
  await writePlaceholder(files.output, candidate.toString())
  const sha = createHash('sha256').update(candidate).digest('hex')
  const binding = { mediaPath: files.output, mediaSha256: sha, ocrPath: 'ocr', ocrSha256: 'b'.repeat(64),
    inspectionPath: 'inspection', inspectionSha256: 'c'.repeat(64), sessionId: 'renderer-28', reviewId: 'source-review' }
  const check = vi.fn<VideoInspection.VideoSourceQaVerifier>().mockImplementation(async (_session, source) => {
    const actual = createHash('sha256').update(await readFile(source.mediaPath)).digest('hex')
    if (actual !== source.mediaSha256) throw Error('Replacement bytes require re-review')
  })
  check.mockImplementationOnce(async (_session, _source, active) => {
    entering.resolve(undefined)
    await new Promise<void>((_resolve, reject) => {
      active.addEventListener('abort', () => { reject(Error('Verifier unloaded')) }, { once: true })
    })
  })
  const create = vi.spyOn(VideoInspection, 'createVideoSourceQaVerifier').mockResolvedValue(check)
  const stage = vi.spyOn(Staging, 'stageEpisodeDelivery').mockImplementation(async (input) => {
    if (input.episode === '03') throw Error('EP03 reached its independent draft check')
    if (!input.sourceQaVerifier) throw Error('Missing verifier')
    await input.sourceQaVerifier(binding)
    throw Error('Reached the downstream draft check')
  })
  try {
    await mountAgentLoopTestDependencies(ctx)
    ctx.provide('fs', {} as never)
    ctx.provide('sessionCoordinator', { mode: { unattended: true } } as never)
    const renderer = ctx.plugin({ name: 'unattended-render-tool', inject: ['tools'], apply(scope: Context) { apply(scope) } })
    await renderer.await()
    const harness = await mountAgentLoopTestHarness(ctx)
    const agent = await harness.create(SessionId('renderer-28'), {}, { cwd: files.project })
    const invoke = (episode: number, callId: string, cancellation = signal) => executeToolFixture(ctx, {
      name: 'drama_render', agent, callId: ToolCallId(callId), signal: cancellation,
      arguments: { method: 'stage_delivery', project: files.project, episode, timeline: files.timeline,
        subtitle_srt: files.subtitle, output: files.output, draft: '02_剪映草稿/draft' },
    })
    const statuses = (id: string) => agent.session.snapshotEvents().flatMap(event =>
      event.type === 'drama-render/verification-state' && event.data.callId === id ? [event.data.status] : [])
    const pending = invoke(2, 'one-call')
    await vi.waitFor(() => { expect(statuses('one-call')).toEqual(['waiting']) })
    await new Promise(resolve => setTimeout(resolve, 1650))
    expect(JSON.stringify((await invoke(3, 'other-episode')).content)).toContain('independent draft check')
    expect(check).not.toHaveBeenCalled()
    const controller = new AbortController(), cancelled = invoke(4, 'cancelled-episode', controller.signal)
    await vi.waitFor(() => { expect(statuses('cancelled-episode')).toEqual(['waiting']) })
    controller.abort(Error('Episode cancelled'))
    await cancelled
    expect(statuses('cancelled-episode')).toEqual(['waiting', 'cancelled'])
    const options = { mode: 'workspace-write' as const, workspaceRoot: files.project }
    const first = await ctx.plugin(SandboxPolicy, options)
    await entering.promise
    await first.dispose()
    await vi.waitFor(() => { expect(statuses('one-call')).toEqual(['waiting', 'resumed', 'waiting']) })
    const replacement = ctx.plugin(SandboxPolicy, options)
    await replacement.await()
    expect(JSON.stringify((await pending).content)).toContain('Reached the downstream draft check')
    expect(statuses('one-call')).toEqual(['waiting', 'resumed', 'waiting', 'resumed'])
    expect(stage.mock.calls.filter(([input]) => input.episode === '02')).toHaveLength(1)
    await writeFile(files.output, 'new export')
    expect(JSON.stringify((await invoke(2, 'replacement')).content)).toContain('Replacement bytes require re-review')
    expect(check).toHaveBeenCalledTimes(3)
    await replacement.dispose()
    const waitingAtShutdown = invoke(5, 'host-shutdown')
    await vi.waitFor(() => { expect(statuses('host-shutdown')).toEqual(['waiting']) })
    await renderer.dispose()
    expect(JSON.stringify((await waitingAtShutdown).content)).toContain('渲染宿主已卸载')
    expect(statuses('host-shutdown')).toEqual(['waiting', 'cancelled'])
  } finally {
    stage.mockRestore(); create.mockRestore()
    await ctx.fiber.dispose()
  }
}, 25_000)

it('forwards staged local word timing to the current Session projection and rejects it without Host authority', async () => {
  const files = await preparedProject(), ctx = new Context()
  const receiptBody = {
    kind: 'muse_offline_word_timing', version: 1, project: files.project, listening_verified: false,
    source: { path: join(files.project, 'media', 'p1-clean.mp4'), sha256: 'a'.repeat(64) },
    pcm: { sha256: 'b'.repeat(64), sampleRate: 16000, samples: 16000 },
    receipt: join(files.project, 'transcript', 'offline', 'receipt.json'),
    transcript: { path: join(files.project, 'transcript', 'offline', 'words.json'), sha256: 'c'.repeat(64) },
    model: { name: 'Systran/faster-whisper-small', revision: '536b0662742c02347bc0e980a01041f333bce120',
      sha256: '3e305921506d8872816023e4c273e75d2419fb89b24da97b4fe7bce14170d671' },
  } satisfies Parameters<OfflineWordReceiptVerifier>[0]
  const receipt = offlineWordReceipt.parse(receiptBody)
  const stage = vi.spyOn(Staging, 'stageEpisodeDelivery').mockImplementation(async (input) => {
    if (input.verifyOfflineWords === undefined) throw Error('Missing staged local word verifier')
    await input.verifyOfflineWords(receipt)
    throw Error('Staged local word proof accepted')
  })
  try {
    await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
    await ctx.plugin({ name: 'offline-word-render', inject, apply })
    const tool = ctx.tools.get('drama_render')
    if (tool === undefined) throw Error('Renderer registration missing')
    const args = { method: 'stage_delivery', project: files.project, episode: 2, timeline: files.timeline,
      subtitle_srt: files.subtitle, output: files.output, draft: '02_剪映草稿/draft' }
    await expect(tool.execute(args, runContext())).rejects.toThrow('当前会话无法复验本地转写记录')
    const policy = await ctx.plugin(SandboxPolicy, { mode: 'workspace-write', workspaceRoot: files.project })
    const harness = await mountAgentLoopTestHarness(ctx)
    const agent = await harness.create(SessionId('render-word-owner'), {}, { cwd: files.project })
    const other = await harness.create(SessionId('render-word-neighbor'), {}, { cwd: files.project })
    const execution = { ...runContext(), agent }
    await vi.waitFor(async () => {
      await expect(tool.execute(args, execution)).rejects.toThrow('当前会话缺少此声音')
    })
    const callId = ToolCallId('render-offline-words'), turn = 1, step = 1
    agent.session.append('tool/call', { turn, step, callId, name: 'audio_transcribe', arguments: '{"method":"offline"}' })
    agent.session.append('tool/result', { turn, step, message: createToolResultMessage({ callId, isError: false, content: [] }),
      meta: { [TOOL_BODY_META_KEY]: { offline_transcript: receiptBody } } }, { surfaceOp: 'append' })
    await expect(tool.execute(args, execution)).rejects.toThrow('Staged local word proof accepted')
    await expect(tool.execute(args, { ...runContext(), agent: other })).rejects.toThrow('当前会话缺少此声音')
    await policy.dispose()
    await expect(tool.execute(args, execution)).rejects.toThrow('当前会话无法复验本地转写记录')
  } finally {
    stage.mockRestore()
    await ctx.fiber.dispose()
  }
})

it.each([false, true])('gates patched render sources on current Session verification when repair is enabled=%s', async (enabled) => {
  const files = await preparedProject(), ctx = new Context()
  const original = (id: number, path: string) => ({
    task_id: id, subtask_id: id + 10, first_result_id: id + 20, path: join(files.project, path),
    sha256: 'a'.repeat(64), receiptPath: join(files.project, 'receipts', `download-${String(id)}.json`),
    urlSha256: 'b'.repeat(64),
  })
  const patch: LocalDialoguePatchSourceBinding = {
    project: files.project, episode: '02', scriptId: 101, episodeId: 102, storyboardId: 103,
    output: join(files.project, 'editing', 'dialogue-patch-02-a1b2c3', 'clip.mov'),
    sha256: 'c'.repeat(64), recheckEvidenceId: '00000000-0000-4000-8000-000000000001',
    originals: { target: original(1, 'target.mp4'), donor: original(2, 'donor.mp4') },
  }
  const binding = { mediaPath: patch.output, mediaSha256: patch.sha256, ocrPath: 'ocr', ocrSha256: 'd'.repeat(64),
    inspectionPath: 'inspection', inspectionSha256: 'e'.repeat(64), sessionId: 'repair-owner', reviewId: 'review',
    localDialoguePatch: patch }
  const verifySource = vi.fn<VideoInspection.VideoSourceQaVerifier>().mockResolvedValue(undefined)
  const verifyPatch = vi.fn<LocalPatchOrigin.LocalDialogueSourceVerifier>().mockResolvedValue(undefined)
  const createSource = vi.spyOn(VideoInspection, 'createVideoSourceQaVerifier').mockResolvedValue(verifySource)
  const createPatch = vi.spyOn(LocalPatchOrigin, 'createLocalDialogueSourceVerifier').mockResolvedValue(verifyPatch)
  const stage = vi.spyOn(Staging, 'stageEpisodeDelivery').mockImplementation(async (input) => {
    if (input.sourceQaVerifier === undefined) throw Error('Missing render proof consumer')
    await input.sourceQaVerifier(binding)
    throw Error('Patched render source proof accepted')
  })
  try {
    await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
    await ctx.plugin(SandboxPolicy, { mode: 'workspace-write', workspaceRoot: files.project })
    const harness = await mountAgentLoopTestHarness(ctx)
    await ctx.plugin({ name: 'patched-source-render', inject, apply(scope: Context) { apply(scope, { enableLocalDialoguePatch: enabled }) } })
    const tool = ctx.tools.get('drama_render')
    if (tool === undefined) throw Error('Renderer registration missing')
    const agent = await harness.create(SessionId('repair-owner'), {}, { cwd: files.project })
    const args = { method: 'stage_delivery', project: files.project, episode: 2, timeline: files.timeline,
      subtitle_srt: files.subtitle, output: files.output, draft: '02_剪映草稿/draft' }
    const execution = { ...runContext(), agent }
    if (!enabled) {
      await vi.waitFor(async () => {
        await expect(tool.execute(args, execution)).rejects.toThrow('未启用同一会话的修音源片复验')
      })
      expect(createPatch).not.toHaveBeenCalled()
      expect(verifySource).not.toHaveBeenCalled()
      await expect(ctx.episodeLocalSourceVerification(agent.session, binding, execution.signal)).rejects.toThrow('局部修音核验服务未启用')
      return
    }
    verifyPatch.mockRejectedValueOnce(Error('Local repair missing from this Session'))
    await vi.waitFor(async () => {
      await expect(tool.execute(args, execution)).rejects.toThrow('Local repair missing from this Session')
    })
    expect(verifyPatch).toHaveBeenCalledExactlyOnceWith(agent.session, patch, expect.any(AbortSignal))
    expect(verifySource).not.toHaveBeenCalled()
    await expect(tool.execute(args, execution)).rejects.toThrow('Patched render source proof accepted')
    expect(verifySource).toHaveBeenCalledExactlyOnceWith(agent.session, binding, verifyPatch.mock.lastCall?.[2])
    expect(verifyPatch).toHaveBeenCalledBefore(verifySource)
    await ctx.episodeLocalSourceVerification(agent.session, binding, execution.signal)
    expect(verifyPatch).toHaveBeenLastCalledWith(agent.session, patch, execution.signal)
  } finally {
    stage.mockRestore(); createSource.mockRestore(); createPatch.mockRestore()
    await ctx.fiber.dispose()
  }
})

it.each([false, true])('checks local clip proof before render source QA when enabled=%s', async (enabled) => {
  const files = await preparedProject(), ctx = new Context()
  const clip: LocalClipEvidence.LocalClipRepairBinding = {
    project: files.project, episode: '02',
    original: { path: join(files.project, 'media', 'original.mp4'), sha256: 'a'.repeat(64) },
    output: { path: join(files.project, 'editing', 'clip.mp4'), sha256: 'b'.repeat(64) },
    startMs: 1000, endMs: 4000, durationSeconds: 3,
  }
  const binding = { mediaPath: clip.output.path, mediaSha256: clip.output.sha256,
    ocrPath: 'ocr', ocrSha256: 'c'.repeat(64), inspectionPath: 'inspection', inspectionSha256: 'd'.repeat(64),
    sessionId: 'clip-owner', reviewId: 'review', localRepair: clip }
  const verifySource = vi.fn<VideoInspection.VideoSourceQaVerifier>().mockResolvedValue(undefined)
  const verifyClip = vi.fn<Awaited<ReturnType<typeof LocalClipEvidence.createLocalClipRepairVerifier>>>()
  const createSource = vi.spyOn(VideoInspection, 'createVideoSourceQaVerifier').mockResolvedValue(verifySource)
  const createClip = vi.spyOn(LocalClipEvidence, 'createLocalClipRepairVerifier').mockResolvedValue(verifyClip)
  const stage = vi.spyOn(Staging, 'stageEpisodeDelivery').mockImplementation(async (input) => {
    if (input.sourceQaVerifier === undefined) throw Error('Missing render proof consumer')
    await input.sourceQaVerifier(binding)
    throw Error('Local clip proof accepted')
  })
  try {
    await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
    await ctx.plugin(SandboxPolicy, { mode: 'workspace-write', workspaceRoot: files.project })
    const harness = await mountAgentLoopTestHarness(ctx)
    await ctx.plugin({ name: 'local-clip-render', inject, apply(scope: Context) { apply(scope, { enableLocalClipRepair: enabled }) } })
    const tool = ctx.tools.get('drama_render')
    if (tool === undefined) throw Error('Renderer registration missing')
    const agent = await harness.create(SessionId('clip-owner'), {}, { cwd: files.project })
    const args = { method: 'stage_delivery', project: files.project, episode: 2, timeline: files.timeline,
      subtitle_srt: files.subtitle, output: files.output, draft: '02_剪映草稿/draft' }
    await vi.waitFor(async () => {
      await expect(tool.execute(args, { ...runContext(), agent })).rejects.toThrow(
        enabled ? 'Local clip proof accepted' : '当前 Muse 未启用局部裁切的源片复验')
    })
    if (enabled) {
      expect(verifyClip).toHaveBeenCalledExactlyOnceWith(agent.session, clip, expect.any(AbortSignal))
      expect(verifySource).toHaveBeenCalledExactlyOnceWith(agent.session, binding, verifyClip.mock.lastCall?.[2])
      expect(verifyClip).toHaveBeenCalledBefore(verifySource)
      const signal = new AbortController().signal
      await ctx.episodeLocalSourceVerification(agent.session, binding, signal)
      expect(verifyClip).toHaveBeenLastCalledWith(agent.session, clip, signal)
    } else {
      expect(createClip).not.toHaveBeenCalled()
      expect(verifySource).not.toHaveBeenCalled()
      await expect(ctx.episodeLocalSourceVerification(agent.session, binding, new AbortController().signal))
        .rejects.toThrow('局部裁切核验服务未启用')
    }
  } finally {
    stage.mockRestore(); createSource.mockRestore(); createClip.mockRestore()
    await ctx.fiber.dispose()
  }
})

it.each([
  { mode: 'no coordinator', unattended: undefined },
  { mode: 'unattended coordinator', unattended: true },
])('delegates content review with $mode only while its Host proof providers are active', async ({ unattended }) => {
  const ctx = new Context(), registered: ToolDefinition[] = []
  ctx.provide('tools', { register: (definition: ToolDefinition) => { registered.push(definition); return () => {} } } as never)
  if (unattended) ctx.provide('sessionCoordinator', { mode: { unattended } } as never)
  const binding = { kind: 'video' as const, mediaPath: 'source', mediaSha256: 'a'.repeat(64),
    inspectionPath: 'inspection', inspectionSha256: 'b'.repeat(64), sessionId: 'source-session', reviewId: 'review' }
  const verify = vi.fn<VideoInspection.VideoObservationVerifier>().mockResolvedValue(undefined)
  const create = vi.spyOn(VideoInspection, 'createVideoObservationVerifier').mockResolvedValue(verify)
  const source = vi.spyOn(VideoInspection, 'createVideoSourceQaVerifier').mockResolvedValue(async () => {})
  const stage = vi.spyOn(Staging, 'stageEpisodeDelivery').mockImplementation(async (input) => {
    if (input.contentReviewVerifier === undefined) throw Error('Missing content review consumer')
    await input.contentReviewVerifier(binding)
    throw Error('Content review delegation completed')
  })
  try {
    apply(ctx)
    const tool = registered.find(item => item.name === 'drama_render')
    if (tool === undefined) throw Error('Renderer registration missing')
    const args = { method: 'stage_delivery', project: '.', episode: 2, timeline: 'timeline.json',
      subtitle_srt: 'final.srt', output: 'candidate.mp4', draft: '02_剪映草稿/draft' }
    const execution = runContext()
    const waiting = expect(tool.execute(args, execution)).rejects.toThrow('Content review delegation completed')
    expect(verify).not.toHaveBeenCalled()
    const register = vi.fn(async () => ({ stateOf: () => ({}) }))
    const providers = await ctx.plugin({ name: 'content-review-proof-providers', apply(scope: Context) {
      scope.provide('fs', {} as never)
      scope.provide('sandboxPolicy', {} as never)
      scope.provide('sessionProjections', { register } as never)
    } })
    await waiting
    await vi.waitFor(() => { expect(register).toHaveBeenCalledWith(expect.objectContaining({ key: 'contentListening', stateVersion: 2 })) })
    await vi.waitFor(async () => {
      await expect(tool.execute(args, execution)).rejects.toThrow('Content review delegation completed')
    })
    expect(stage.mock.lastCall?.[0].settings.unattendedReview).toBe(unattended)
    expect(verify).toHaveBeenCalledWith(undefined, binding, expect.any(AbortSignal))
    await providers.dispose()
    if (unattended) {
      const controller = new AbortController()
      const pending = tool.execute(args, { ...execution, signal: controller.signal })
      const rejected = expect(pending).rejects.toThrow('Episode cancelled')
      controller.abort(Error('Episode cancelled'))
      await rejected
    } else await expect(tool.execute(args, execution)).rejects.toThrow('CONTENT_REVIEW_HOST')
    expect(verify).toHaveBeenCalledTimes(2)
  } finally {
    stage.mockRestore(); create.mockRestore(); source.mockRestore()
    await ctx.fiber.dispose()
  }
})

it('keeps strict source policies and the generated subtitle clock when product typography normalizes display text', async () => {
  const prepared = await preparedProject(), channel = callChannel(prepared.project)
  const source = join(prepared.project, 'media/p1-clean.mp4')
  const original = srtDocument([{ start: '00:00:01,680', end: '00:00:03,580', text: '你好，世界！' }])
  await writeFile(prepared.subtitle, original, 'utf8')
  await writeFile(join(prepared.project, 'project_config.json'), JSON.stringify({ project_bible: { delivery: {
    width: 480, height: 854, fps: 24, require_source_review: true,
    subtitle: { font_family: 'obsolete', font_size_px: -1, require_speech_coverage: true, require_no_punctuation: true },
    audio: { require_music_decision: true },
  } } }), 'utf8')
  await writeSubtitleClock(prepared.subtitle, original, '02', [{ source: { shot: 1, video: source, audio: source },
    video: source, audio: source, durationUs: 114_733_332 }])
  const result = await runDramaRender({ method: 'prepare', project: prepared.project, episode: 2,
    shots: prepared.shots, subtitleSrt: prepared.subtitle }, { ...settingsWith(channel.channel), normalizeSubtitleText: true,
    enforceSubtitleVisual: true, defaultSubtitleVisual: { schema_version: 1, reference_width: 480, reference_height: 854,
      font_size_px: 46, outline_px: 1.25, center_y_ratio: 0.736747073, max_width_ratio: 0.9 } })
  const display = result.render_preview?.subtitle.path ?? ''
  expect(await readFile(display, 'utf8')).toContain('你好 世界')
  expect(await readFile(prepared.subtitle, 'utf8')).toBe(original)
  const savedTimeline = await readTimeline(prepared.timeline)
  expect(savedTimeline.delivery?.subtitle_visual).toMatchObject({ font_size_px: 46 })
  const timeline = await readTimeline(prepared.timeline, true)
  expect(timeline.delivery).toMatchObject({ require_source_review: true,
    subtitle: { require_speech_coverage: true, require_no_punctuation: true },
    audio: { require_music_decision: true } })
  expect(timeline.delivery?.subtitle).not.toHaveProperty('font_size_px')
  await expect(verifyPreparedSubtitleClock(display, episodePaths(prepared.project, '02'), timeline)).resolves.toBeUndefined()
  await writeFile(join(prepared.project, 'audio/02.wav'), 'wrong', 'utf8')
  await expect(verifyPreparedSubtitleClock(display, episodePaths(prepared.project, '02'), timeline)).rejects.toThrow('整集原声')
})

describe('registration', () => {
  it('declares its identity and the registry it needs', () => {
    expect(name).toBe('tool-episode-render')
    expect(inject).toEqual(['tools'])
  })

  it('states operation choices, evidence limits and nonblocking findings', () => {
    const tool = dramaRender()
    expect(tool.name).toBe('drama_render')
    for (const phrase of ['1440x2560@60', '24M', '30M', '48M', '4.6 Mbps',
      '单行、无标点、每条不超过 14 个有效字', '长句要逐条取得同源字词时间',
      '内容由AI生成', 'drawtext', 'framemd5', 'h264_nvenc', 'libx264', 'alimiter=0.95', '定格真实尾帧 2 秒',
      '不均分句时长', '不做识别、测能量或估算时间', '无可用条目只写检查说明', '不覆盖原字幕',
    ]) {
      expect(tool.description).toContain(phrase)
    }
    expect(tool.description).toContain('不能只看元数据')
    expect(tool.description).toContain('不要求审批')
    expect(tool.description).toContain('成片质量问题保留文件与实测参数')
  })

  it('states the shipped ending bytes in the ending parameter descriptions', () => {
    const properties = (dramaRender().parameters as { properties: Record<string, { description?: string }> }).properties
    const effect = properties.ending_effect?.description ?? ''
    const audio = properties.ending_audio?.description ?? ''
    expect(effect).toContain('tweet-drama-background-render/assets/ending_effect.mp4')
    expect(effect).toContain('49308bce84b964c5ec6768655e84920731dcaabe14509a0d84b4c92aea590010')
    expect(effect).toContain('原速')
    expect(audio).toContain('tweet-drama-background-render/assets/ending_audio.mp3')
    expect(audio).toContain('d1649e9c9231283a93ee3d28816c741ac3d389528654fca5ac69d75139943c0f')
    expect(audio).toContain('前 2 秒')
  })

  it('exposes the method enum and every path argument', () => {
    const parameters = dramaRender().parameters as {
      properties: Record<string, { enum?: string[]; description?: string }>
      required: string[]
    }
    expect(Object.keys(parameters.properties).sort()).toEqual([
      'alignment', 'audio', 'bgm', 'bgm_generation', 'bgm_plan', 'candidate_only', 'draft', 'duration_seconds', 'ending_audio', 'ending_effect', 'episode', 'force', 'formal_delivery',
      'intended_use', 'last_shot', 'lines', 'method', 'mix_profile', 'output', 'project', 'resume', 'shots',
      'speech_decisions', 'speech_transcripts', 'start_seconds', 'subtitle_plan', 'subtitle_srt', 'timeline',
    ])
    expect(parameters.properties.method?.enum).toEqual(['prepare', 'render', 'verify', 'subtitles', 'audio_preview', 'subtitle_overlay',
      'speech_coverage', 'subtitle_layout', 'stage_delivery'])
    expect(parameters.properties.project?.description).toContain('其余相对路径以 project 为基准')
    expect(parameters.properties.project?.description).toContain('绝对路径保持不变')
    expect(parameters.properties.bgm?.description).toContain('drama_bgm 返回的绝对 output')
    expect(parameters.properties.bgm_plan?.description).toContain('drama_bgm 返回的绝对 plan')
    expect(parameters.required.sort()).toEqual(['episode', 'method', 'project'])
  })

  it('maps a BGM plan through call resolution and returns only declared report fields', async () => {
    const prepared = await preparedProject()
    const plan = join(prepared.project, 'bgm-plan.json')
    await writePlaceholder(plan, JSON.stringify({ episodes: [{ episode: '02', intended_use: 'commercial', body_duration_seconds: 114.733332,
      segments: [{ index: 1, track: 'song', source: prepared.bgm, start_seconds: 0, end_seconds: 114.733332, reason: 'scene',
        track_id: 'catalog-song', license_info: { license: 'Non-commercial grant', commercial_use: false,
          source: 'https://music.example/license', attribution: 'Music provider', scope: 'Non-commercial distribution' } }],
    }] }))
    const report = await run({ method: 'render', ...prepared, episode: 2, subtitleSrt: prepared.subtitle,
      lastShot: 1, bgmPlan: plan }, settingsWith(callChannel(prepared.project).channel))
    expect(report.bgm_plan.path).toBe(plan)
    expect(report.bgm_plan.segments[0]).not.toHaveProperty('index')
    expect(report.bgm_plan).toMatchObject({ intended_use: 'commercial',
      license_records: [{ track_id: 'catalog-song', license_info: { status: 'declared', commercial_use: false },
        warnings: ['曲目声明不允许商业使用，与本次商业用途不匹配。'] }] })
    expect(report.warnings).toContain('BGM song：曲目声明不允许商业使用，与本次商业用途不匹配。')
    expect(report.ok).toBe(true)
  })

  it('forwards public audition options to the registered renderer without changing project-relative paths', async () => {
    const project = resolve('audio-option-fixture')
    let captured: unknown
    const preview = vi.spyOn(Audio, 'previewAudio').mockImplementation(async (input) => {
      captured = input
      throw new Error('captured audition options')
    })
    try {
      await expect(dramaRender().execute({ method: 'audio_preview', project, episode: 1,
        timeline: 'timeline.json', mix_profile: 'mix.json', bgm: 'music.wav',
        bgm_plan: 'plan.json', bgm_generation: 'generation.json', intended_use: 'commercial',
        start_seconds: 2, duration_seconds: 3 }, runContext())).rejects.toThrow('captured audition options')
      expect(captured).toMatchObject({ project, timelinePath: join(project, 'timeline.json'),
        profilePath: join(project, 'mix.json'), bgm: join(project, 'music.wav'),
        bgmPlan: join(project, 'plan.json'), bgmGeneration: join(project, 'generation.json'),
        intendedUse: 'commercial', startSeconds: 2, durationSeconds: 3 })
    } finally {
      preview.mockRestore()
    }
  })

  it('renders the canonical value as pretty JSON', () => {
    const blocks = dramaRender().output.render({}, { ok: true }) as { type: string; text: string }[]
    expect(blocks).toHaveLength(1)
    expect(blocks[0]?.type).toBe('text')
    expect(blocks[0]?.text).toContain('"ok": true')
  })

  it.each(['prepare', 'render', 'verify', 'subtitles'] as const)(
    'accepts public snake_case arguments for %s before reading inputs', async (method) => {
      const project = await tempProject()
      temporary.push(project)
      const missing = join(project, 'missing.json')
      const args = {
        method, project, episode: 1, shots: missing, timeline: missing, lines: missing, alignment: missing,
        bgm_plan: join(project, 'plan.json'),
        subtitle_srt: join(project, 'subtitles.srt'), last_shot: 1,
        bgm: join(project, 'bgm.wav'), ending_audio: join(project, 'ending.wav'),
        ending_effect: join(project, 'effect.mp4'), output: join(project, 'output.mp4'),
      }
      const tool = dramaRender()
      expect(validateJsonSchemaValue(tool.parameters, args, '')).toEqual([])
      await expect(tool.execute(args, runContext())).rejects.toMatchObject({ code: 'ENOENT', path: missing })
    },
  )

  it('fails a call through the registered executor when an argument is missing', async () => {
    await expect(dramaRender().execute({ method: 'verify', project: 'C:/proj', episode: 1 }, runContext()))
      .rejects.toThrow('drama_render verify 需要 timeline')
  })
})

describe('subtitle overlay application', () => {
  async function plan(project: string, source: string): Promise<string> {
    const target = join(project, 'subtitle-plan.json')
    await writePlaceholder(target, JSON.stringify({ schema_version: 1, decisions: [{ shot: 1,
      source_sha256: createHash('sha256').update(await readFile(source)).digest('hex'),
      start_seconds: 1.68, end_seconds: 3.58, text: '台词', action: 'retain_embedded',
      reason: '源片预览已见同句', evidence_paths: ['qa/frame.png'] }] }))
    return target
  }

  it('exports a schema-valid resolved overlay through the actual registered executor without a media command', async () => {
    const prepared = await preparedProject(), tool = dramaRender()
    const subtitlePlan = await plan(prepared.project, join(prepared.project, 'video/02/shot_001.mp4'))
    const result = await tool.execute({ method: 'subtitle_overlay', project: prepared.project, episode: 2,
      timeline: prepared.timeline, subtitle_srt: prepared.subtitle, subtitle_plan: subtitlePlan,
      output: 'editing/export-overlay.srt' }, runContext()) as DramaRenderReport
    expect(validateJsonSchemaValue(tool.output.schema, result, '')).toEqual([])
    expect(result.subtitle_overlay).toMatchObject({ retained_cue_indexes: [1], overlay_cue_count: 0,
      resolved_srt: join(prepared.project, 'editing/export-overlay.srt') })
    expect(result.not_checked).toContain('embedded_subtitles')
    expect(result.subtitle_overlay?.retained_text_editable).toBe(false)
    expect(result.subtitle_overlay?.original_cue_count).toBe(1)
    expect(await readFile(prepared.subtitle, 'utf8')).toContain('台词')
    expect(await readFile(result.subtitle_overlay?.resolved_srt ?? '', 'utf8')).not.toContain('台词')
    expect(result.ok).toBe(true)
  })

  it('allocates an independent subtitle candidate when no output path is supplied', async () => {
    const prepared = await preparedProject(), channel = callChannel(prepared.project)
    const subtitlePlan = await plan(prepared.project, join(prepared.project, 'video/02/shot_001.mp4'))
    await writeFile(prepared.subtitle, srtDocument([
      { start: '00:00:01,680', end: '00:00:03,580', text: '台词' },
      { start: '00:00:04,000', end: '00:00:05,000', text: '补充台词！' },
    ]))
    const report = await run({ method: 'subtitle_overlay', project: prepared.project, episode: 2,
      timeline: prepared.timeline, subtitleSrt: prepared.subtitle, subtitlePlan },
    { ...settingsWith(channel.channel), normalizeSubtitleText: true })
    expect(report.subtitle_overlay?.resolved_srt).toContain(join(prepared.project, 'editing/subtitle-overlays/ep02-'))
    expect(report.subtitle_overlay?.retained_cue_indexes).toEqual([1])
    expect(report.written).toHaveLength(2)
    expect(channel.calls).toEqual([])
    expect(await readFile(prepared.subtitle, 'utf8')).toContain('补充台词！')
    expect(await readFile(report.subtitle_overlay?.resolved_srt ?? '', 'utf8')).not.toContain('！')
  })

  it('normalizes only the remaining display cues in an overlay export', async () => {
    const prepared = await preparedProject(), channel = callChannel(prepared.project)
    const original = srtDocument([
      { start: '00:00:01,680', end: '00:00:03,580', text: '台词' },
      { start: '00:00:04,000', end: '00:00:05,000', text: '你好，世界！' },
    ])
    await writeFile(prepared.subtitle, original, 'utf8')
    const subtitlePlan = await plan(prepared.project, join(prepared.project, 'video/02/shot_001.mp4'))
    const result = await run({ method: 'subtitle_overlay', project: prepared.project, episode: 2,
      timeline: prepared.timeline, subtitleSrt: prepared.subtitle, subtitlePlan },
    { ...settingsWith(channel.channel), normalizeSubtitleText: true })
    const resolved = await readFile(result.subtitle_overlay?.resolved_srt ?? '', 'utf8')
    expect(resolved).not.toContain('台词')
    expect(resolved).toContain('你好 世界')
    expect(await readFile(prepared.subtitle, 'utf8')).toBe(original)
  })

  it('refuses to create an overlay report from a generated SRT with a stale clock', async () => {
    const prepared = await preparedProject(), channel = callChannel(prepared.project)
    const subtitlePlan = await plan(prepared.project, join(prepared.project, 'video/02/shot_001.mp4'))
    await copyFile(prepared.shots, join(prepared.project, 'editing/02-sources.json'))
    await writePlaceholder(prepared.subtitle + '.clock.json', JSON.stringify({
      version: 1, srt_sha256: createHash('sha256').update(await readFile(prepared.subtitle)).digest('hex'),
      source_clock_sha256: '0'.repeat(64),
    }))
    const output = join(prepared.project, 'editing/export-overlay.srt')
    await expect(run({ method: 'subtitle_overlay', project: prepared.project, episode: 2,
      timeline: prepared.timeline, subtitleSrt: prepared.subtitle, subtitlePlan, output },
    settingsWith(channel.channel))).rejects.toThrow('生成字幕与当前集、分包素材或切点不一致')
    await expect(readFile(output)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(channel.calls).toEqual([])
  })

  it.each([false, true])('keeps the authored SRT when preparing an overlay with normalizeSubtitleText=%s', async (normalizeSubtitleText) => {
    const prepared = await preparedProject(), channel = callChannel(prepared.project)
    const subtitlePlan = await plan(prepared.project, join(prepared.project, 'media/p1-clean.mp4'))
    const speechTranscripts = join(prepared.project, 'receipts.json')
    await writeFile(speechTranscripts, '{"shots":[]}')
    const visual = { schema_version: 1 as const, reference_width: 480, reference_height: 854,
      font_size_px: 48, outline_px: 2, center_y_ratio: 0.74, max_width_ratio: 0.9 }
    await writeFile(join(prepared.project, 'project_config.json'), JSON.stringify({ project_bible: { delivery: {
      width: 480, height: 854, subtitle: { font_size_px: 20 },
    } } }))
    const result = await run({ method: 'prepare', project: prepared.project, episode: 2, shots: prepared.shots,
      subtitleSrt: prepared.subtitle, subtitlePlan, speechTranscripts },
    { ...settingsWith(channel.channel), normalizeSubtitleText, defaultSubtitleVisual: visual, enforceSubtitleVisual: true })
    expect(result.subtitle_overlay?.retained_cue_indexes).toEqual([1])
    expect(result.render_preview?.subtitle.path).toBe(result.subtitle_overlay?.resolved_srt)
    expect(result.warnings.join('\n')).toContain('已有烧录字幕的覆盖计划未自动重新切分')
    const timeline: unknown = JSON.parse(await readFile(prepared.timeline, 'utf8'))
    expect(timeline).toMatchObject({ delivery: { subtitle_visual: visual } })
    expect(timeline).not.toHaveProperty('delivery.subtitle.font_size_px')
    expect(await readFile(join(prepared.project, 'editing/02.srt'), 'utf8')).toContain('台词')
    expect(await readFile(result.subtitle_overlay?.resolved_srt ?? '', 'utf8')).not.toContain('台词')
  })

  it('does not resplit an overlay candidate even when recognition receipts and display normalization are supplied', async () => {
    const prepared = await preparedProject(), channel = callChannel(prepared.project)
    const subtitlePlan = await plan(prepared.project, join(prepared.project, 'media/p1-clean.mp4'))
    const receipts = join(prepared.project, 'receipts.json')
    await writeFile(receipts, JSON.stringify({ shots: [] }), 'utf8')
    const result = await run({ method: 'prepare', project: prepared.project, episode: 2, shots: prepared.shots,
      subtitleSrt: prepared.subtitle, subtitlePlan, speechTranscripts: receipts },
    { ...settingsWith(channel.channel), normalizeSubtitleText: true })
    expect(result.subtitle_overlay?.retained_cue_indexes).toEqual([1])
    expect(result.warnings.join(' ')).toContain('已有烧录字幕的覆盖计划未自动重新切分')
    expect(result.render_preview?.subtitle.path).toBe(result.subtitle_overlay?.resolved_srt)
    expect(await readFile(prepared.subtitle, 'utf8')).toContain('台词')
  })

  it('burns only resolved cues and returns their bound report during final render', async () => {
    const prepared = await preparedProject(), channel = callChannel(prepared.project)
    const subtitlePlan = await plan(prepared.project, join(prepared.project, 'video/02/shot_001.mp4'))
    await writeFile(prepared.subtitle, srtDocument([
      { start: '00:00:01,680', end: '00:00:03,580', text: '台词' },
      { start: '00:00:04,000', end: '00:00:05,000', text: '另一句！' },
    ]))
    const result = await run({ method: 'render', ...prepared, episode: 2, subtitleSrt: prepared.subtitle,
      lastShot: 1, subtitlePlan }, { ...settingsWith(channel.channel), normalizeSubtitleText: true })
    expect(result.subtitle_overlay?.retained_cue_indexes).toEqual([1])
    expect(result.render_preview?.subtitle.path).toBe(result.subtitle_overlay?.resolved_srt)
    const ass = await readFile(join(prepared.project, 'exports/.render_cache/02/display.ass'), 'utf8')
    expect(ass).not.toContain('台词')
    expect(ass).toContain('另一句')
    expect(ass).not.toContain('！')
    expect(await readFile(prepared.subtitle, 'utf8')).toContain('另一句！')
    expect(result.written).toContain(result.subtitle_overlay?.decision_report)
  })

  it('passes display normalization into the overlay used by final render', async () => {
    const prepared = await preparedProject(), channel = callChannel(prepared.project)
    const subtitlePlan = await plan(prepared.project, join(prepared.project, 'video/02/shot_001.mp4'))
    const result = await run({ method: 'render', ...prepared, episode: 2, subtitleSrt: prepared.subtitle,
      lastShot: 1, subtitlePlan }, { ...settingsWith(channel.channel), normalizeSubtitleText: true })
    expect(result.subtitle_overlay?.retained_cue_indexes).toEqual([1])
    expect(await readFile(prepared.subtitle, 'utf8')).toContain('台词')
  })

  it('does not silently accept the plan on an unsupported operation', () => {
    expect(() => resolveCall({ method: 'verify', project: 'project', episode: 2, subtitlePlan: 'plan.json' })).toThrow('仅用于')
  })
  it('passes explicit timeline effect timing into encoding and a schema-valid measured report', async () => {
    const prepared = await preparedProject(), channel = callChannel(prepared.project)
    await writePlaceholder(prepared.timeline, JSON.stringify({ ...JSON.parse(await readFile(prepared.timeline, 'utf8')),
      ending_effect_fit: 'stretch_to_window' }))
    const result = await run({ method: 'render', ...prepared, episode: 2, subtitleSrt: prepared.subtitle,
      lastShot: 1 }, settingsWith(channel.channel))
    expect(result.ending_effect).toEqual({ fit: 'stretch_to_window', source_duration_seconds: 1.02,
      target_duration_seconds: 2, speed: 0.51 })
    expect(channel.calls.some(call => call.args.some(arg => arg.includes('setpts=(PTS-STARTPTS)/0.51')))).toBe(true)
  })

  it.each([
    [undefined, 'stretch_to_window', 0.51],
    ['source_once', 'source_once', 1],
  ] as const)('uses configured ending fit only when the timeline omits it: %s', async (explicit, expected, speed) => {
    const prepared = await preparedProject(), channel = callChannel(prepared.project)
    if (explicit !== undefined) {
      await writePlaceholder(prepared.timeline, JSON.stringify({ ...JSON.parse(await readFile(prepared.timeline, 'utf8')),
        ending_effect_fit: explicit }))
    }
    const result = await run({ method: 'render', ...prepared, episode: 2, subtitleSrt: prepared.subtitle, lastShot: 1 },
      { ...settingsWith(channel.channel), defaultEndingEffectFit: 'stretch_to_window' })
    expect(result.ending_effect?.fit).toBe(expected)
    expect(result.ending_effect?.speed).toBe(speed)
  })
})

describe('Config', () => {
  it('defaults every deployment-varying choice to the approved delivery', () => {
    const resolved = Config({}) as Required<Config>
    expect(resolved.ffmpegPath).toBe('ffmpeg')
    expect(resolved.ffprobePath).toBe('ffprobe')
    expect(resolved.masterVolume).toBe(1.45)
    expect(resolved.bgmVolume).toBe(0.24)
    expect(resolved.preferNvenc).toBe(true)
    expect(resolved.fontsDir).toBe('C:/Windows/Fonts')
    expect(resolved.subtitleFontFamily).toBe('SimHei')
    expect(resolved.watermarkFontFamily).toBe('Microsoft YaHei')
  })

  it.each(['subtitleFontFamily', 'watermarkFontFamily'])('rejects invalid ASS font names in %s', (field) => {
    for (const value of ['', '   ', 'Noto,Injected', 'Noto\nStyle: Injected', 'Noto\rStyle: Injected', 'Noto\n', 'Noto\r\n']) {
      expect(() => Config({ [field]: value })).toThrow()
    }
  })

  it('accepts deployment font families without changing the font directory', () => {
    expect(resolveSettings(Config({ subtitleFontFamily: 'Noto Sans CJK SC', watermarkFontFamily: '思源黑体' })))
      .toMatchObject({ subtitleFontFamily: 'Noto Sans CJK SC', watermarkFontFamily: '思源黑体', fontsDir: 'C:/Windows/Fonts' })
  })

  it('validates and carries the deployment subtitle target without changing non-product defaults', () => {
    const visual = { schema_version: 1 as const, reference_width: 480, reference_height: 854,
      font_size_px: 48, outline_px: 2, center_y_ratio: 0.736747073, max_width_ratio: 0.9 }
    expect(resolveSettings(Config({ defaultSubtitleVisual: visual, normalizeSubtitleText: true, enforceSubtitleVisual: true })))
      .toMatchObject({ defaultSubtitleVisual: visual, normalizeSubtitleText: true, enforceSubtitleVisual: true })
    expect(resolveSettings(Config({})).defaultSubtitleVisual).toBeUndefined()
    expect(resolveSettings(Config({})).enforceSubtitleVisual).toBeUndefined()
    expect(() => resolveSettings(Config({ enforceSubtitleVisual: true }))).toThrow('产品字幕视觉配置缺失')
    expect(() => Config({ defaultSubtitleVisual: { ...visual, font_size_px: -1 } })).toThrow()
    expect(() => Config({ defaultSubtitleVisual: { ...visual, center_y_ratio: 2 } })).toThrow()
  })

  it('carries an explicit ending fit into runtime settings', () => {
    expect(resolveSettings({ defaultEndingEffectFit: 'stretch_to_window' }).defaultEndingEffectFit).toBe('stretch_to_window')
  })

  it('rejects a gain outside the audible range', () => {
    expect(() => Config({ masterVolume: 12 })).toThrow()
  })
})

describe('resolveSettings', () => {
  it('uses the config values it was given', () => {
    expect(resolveSettings({
      ffmpegPath: 'D:/ffmpeg/bin/ffmpeg.exe',
      ffprobePath: 'D:/ffmpeg/bin/ffprobe.exe',
      masterVolume: 1.2,
      bgmVolume: 0.3,
      maxBgmVolume: 1,
      defaultEndingEffectFit: 'source_once',
      preferNvenc: false,
      fontsDir: 'D:/Fonts',
      subtitleFontFamily: 'Noto Sans CJK SC',
      watermarkFontFamily: '思源黑体',
    })).toEqual({
      ffmpeg: 'D:/ffmpeg/bin/ffmpeg.exe',
      ffprobe: 'D:/ffmpeg/bin/ffprobe.exe',
      masterVolume: 1.2,
      bgmVolume: 0.3,
      maxBgmVolume: 1,
      defaultEndingEffectFit: 'source_once',
      preferNvenc: false,
      fontsDir: 'D:/Fonts',
      subtitleFontFamily: 'Noto Sans CJK SC',
      watermarkFontFamily: '思源黑体',
    })
  })

  it('falls back to the approved defaults for every omitted field', () => {
    expect(resolveSettings()).toEqual({
      ffmpeg: 'ffmpeg',
      ffprobe: 'ffprobe',
      masterVolume: 1.45,
      bgmVolume: 0.24,
      maxBgmVolume: 8,
      preferNvenc: true,
      fontsDir: 'C:/Windows/Fonts',
      subtitleFontFamily: 'SimHei',
      watermarkFontFamily: 'Microsoft YaHei',
    })
  })
})

describe('resolveCall', () => {
  it.each([
    { method: 'verify' as const, resume: true },
    { method: 'render' as const },
    { method: 'render' as const, resume: true, candidateOnly: true },
  ])('rejects incompatible explicit formal render options (%j)', (options) => {
    expect(() => resolveCall({ project: '.', episode: 10, ...options, formalDelivery: true }))
      .toThrow(expect.objectContaining({ name: 'ToolArgsError', code: 'INVALID_ARGS' }))
  })

  it('resolves optional audition inputs and defaults only its original audio', () => {
    const project = resolve('audio-project')
    const input = { method: 'audio_preview' as const, project, episode: 1,
      timeline: 'timeline.json', mixProfile: 'mix.json', startSeconds: 0, durationSeconds: 1 }
    expect(resolveCall(input)).toMatchObject({ method: 'audio_preview', audio: join(project, 'audio/01.wav') })
    expect(resolveCall({ ...input, audio: 'original.wav', bgm: 'music.wav', bgmPlan: 'plan.json',
      bgmGeneration: 'receipt.json', intendedUse: 'commercial' })).toMatchObject({
      audio: join(project, 'original.wav'), bgm: join(project, 'music.wav'),
      bgmPlan: join(project, 'plan.json'), bgmGeneration: join(project, 'receipt.json'), intendedUse: 'commercial',
    })
    expect(resolveCall({ method: 'render', project, episode: 1, timeline: 'timeline.json', subtitleSrt: 'a.srt',
      lastShot: 1, mixProfile: 'mix.json' })).not.toHaveProperty('bgm')
    expect(resolveCall({ method: 'subtitle_overlay', project, episode: 1, timeline: 'timeline.json',
      subtitleSrt: 'a.srt', subtitlePlan: 'plan.json' })).not.toHaveProperty('outputSrt')
  })
  it('uses the installed episode subtitle path when an aligned cue build omits an output', () => {
    const project = resolve('project')
    expect(resolveCall({ method: 'subtitles', project, episode: 2, shots: 'shots.json',
      lines: 'lines.json', alignment: 'alignment.json' }))
      .toMatchObject({ method: 'subtitles', subtitleSrt: join(project, 'editing', '02.srt') })
  })
  it('resolves a prepare call and pads the episode number', () => {
    expect(resolveCall({
      method: 'prepare', project: 'C:/proj', episode: 2, shots: 'shots.json', subtitleSrt: 'ep02.srt',
    })).toEqual({
      method: 'prepare',
      project: resolve('C:/proj'),
      episode: '02',
      shotsPath: join(resolve('C:/proj'), 'shots.json'),
      subtitleSrt: join(resolve('C:/proj'), 'ep02.srt'),
    })
  })

  it('defaults a render call\u2019s output to the project\u2019s export path', () => {
    const project = resolve('C:/proj')
    const call = resolveCall({
      method: 'render', project: 'C:/proj', episode: 2, timeline: 't.json', subtitleSrt: 's.srt',
      lastShot: 9, bgm: 'b.mp3', bgmPlan: 'editing/bgm-plan.json', endingAudio: 'e.mp3', endingEffect: 'fx.mp4',
    })
    expect(call).toEqual({
      method: 'render',
      project,
      episode: '02',
      timelinePath: join(project, 't.json'),
      subtitleSrt: join(project, 's.srt'),
      lastShot: 9,
      bgm: join(project, 'b.mp3'),
      bgmPlan: join(project, 'editing', 'bgm-plan.json'),
      endingAudio: join(project, 'e.mp3'),
      endingEffect: join(project, 'fx.mp4'),
      output: join(project, 'exports', '02.mp4'),
      force: false,
    })
  })

  it('preserves absolute BGM handoff paths while the process cwd differs from the project', () => {
    const project = resolve('剧变项目')
    const timeline = join(project, 'editing', '02-timeline.json')
    const bgm = join(project, 'audio', 'bgm', '02.wav')
    const bgmPlan = join(project, 'editing', 'bgm-plan.json')
    const call = resolveCall({
      method: 'render', project, episode: 2, timeline, subtitleSrt: 's.srt', lastShot: 9,
      bgm, bgmPlan, endingAudio: 'e.mp3', endingEffect: 'fx.mp4',
    })
    expect(call).toMatchObject({ timelinePath: timeline, bgm, bgmPlan })
  })

  it('keeps an explicit render output and force flag', () => {
    const output = resolve('out', 'final.mp4')
    const call = resolveCall({
      method: 'render', project: 'C:/proj', episode: 2, timeline: 't.json', subtitleSrt: 's.srt',
      lastShot: 9, bgm: 'b.mp3', endingAudio: 'e.mp3', endingEffect: 'fx.mp4',
      output, force: true,
    })
    expect(call.method === 'render' ? call.output : '').toBe(output)
    expect(call.method === 'render' ? call.force : false).toBe(true)
  })

  it('resolves a verify call from the delivered file and its two inputs', () => {
    const project = resolve('C:/proj')
    const output = resolve('out', 'final.mp4')
    const call = resolveCall({
      method: 'verify', project: 'C:/proj', episode: 12, output,
      timeline: 't.json', subtitleSrt: 's.srt',
    })
    expect(call.method).toBe('verify')
    expect(call.episode).toBe('12')
    expect(call.method === 'verify' ? call.timelinePath : '').toBe(join(project, 't.json'))
    expect(call.method === 'verify' ? call.subtitleSrt : '').toBe(join(project, 's.srt'))
    expect(call.method === 'verify' ? call.output : '').toBe(output)
  })

  it.each(['prepare', 'subtitles', 'render', 'verify'] as const)(
    'resolves every %s path against a Chinese project outside the process cwd', (method) => {
      const project = resolve('中文 项目')
      expect(project).not.toBe(process.cwd())
      const call = resolveCall({
        method, project, episode: 2, shots: '输入 文件/镜头.json', lines: '输入 文件/台词.json',
        alignment: '输入 文件/对齐.json', timeline: 'editing/时间线.json', subtitleSrt: 'editing/字幕.srt',
        lastShot: 1, bgm: 'audio/配乐.wav', bgmPlan: 'editing/配乐计划.json',
        endingAudio: '片尾 素材/音效.mp3', endingEffect: '片尾 素材/特效.mp4', output: 'exports/成片.mp4',
      })
      const expected = {
        prepare: { shotsPath: join(project, '输入 文件', '镜头.json'), subtitleSrt: join(project, 'editing', '字幕.srt') },
        subtitles: { shotsPath: join(project, '输入 文件', '镜头.json'), linesPath: join(project, '输入 文件', '台词.json'),
          alignmentPath: join(project, '输入 文件', '对齐.json'), subtitleSrt: join(project, 'editing', '字幕.srt') },
        render: { timelinePath: join(project, 'editing', '时间线.json'), subtitleSrt: join(project, 'editing', '字幕.srt'),
          bgm: join(project, 'audio', '配乐.wav'), bgmPlan: join(project, 'editing', '配乐计划.json'),
          endingAudio: join(project, '片尾 素材', '音效.mp3'), endingEffect: join(project, '片尾 素材', '特效.mp4'),
          output: join(project, 'exports', '成片.mp4') },
        verify: { timelinePath: join(project, 'editing', '时间线.json'), subtitleSrt: join(project, 'editing', '字幕.srt'),
          output: join(project, 'exports', '成片.mp4') },
      }
      expect(call).toMatchObject({ method, project, episode: '02', ...expected[method] })
    },
  )

  it.each(['prepare', 'subtitles', 'render', 'verify'] as const)(
    'preserves absolute %s handoff paths outside the project', (method) => {
      const project = resolve('中文 项目')
      const absolute = resolve('共享 素材', '已确认 文件')
      const call = resolveCall({
        method, project, episode: 2, shots: absolute, lines: absolute, alignment: absolute,
        timeline: absolute, subtitleSrt: absolute, lastShot: 1, bgm: absolute, bgmPlan: absolute,
        endingAudio: absolute, endingEffect: absolute, output: absolute,
      })
      const expected = {
        prepare: { shotsPath: absolute, subtitleSrt: absolute },
        subtitles: { shotsPath: absolute, linesPath: absolute, alignmentPath: absolute, subtitleSrt: absolute },
        render: { timelinePath: absolute, subtitleSrt: absolute, bgm: absolute, bgmPlan: absolute,
          endingAudio: absolute, endingEffect: absolute, output: absolute },
        verify: { timelinePath: absolute, subtitleSrt: absolute, output: absolute },
      }
      expect(call).toMatchObject({ method, project, ...expected[method] })
    },
  )

  it('rejects a non-positive episode number before opening any file', () => {
    expect(() => resolveCall({ method: 'prepare', project: 'C:/proj', episode: 0, shots: 'a', subtitleSrt: 'b' }))
      .toThrow('episode 必须是正整数集号')
    expect(() => resolveCall({ method: 'prepare', project: 'C:/proj', episode: 1.5, shots: 'a', subtitleSrt: 'b' }))
      .toThrow('episode 必须是正整数集号')
  })

  it('rejects every argument a method cannot run without', () => {
    expect(() => resolveCall({ method: 'prepare', project: 'C:/proj', episode: 1 }))
      .toThrow('drama_render prepare 需要 shots')
    expect(() => resolveCall({ method: 'prepare', project: 'C:/proj', episode: 1, shots: 'a' }))
      .toThrow('drama_render prepare 需要 subtitleSrt')
    expect(() => resolveCall({ method: 'render', project: 'C:/proj', episode: 1 }))
      .toThrow('drama_render render 需要 lastShot')
    expect(() => resolveCall({ method: 'render', project: 'C:/proj', episode: 1, lastShot: 0 }))
      .toThrow('lastShot 必须是正整数镜头号')
    expect(() => resolveCall({ method: 'render', project: 'C:/proj', episode: 1, lastShot: 2 }))
      .toThrow('drama_render render 需要 timeline')
    expect(() => resolveCall({ method: 'render', project: 'C:/proj', episode: 1, lastShot: 2, timeline: 't' }))
      .toThrow('drama_render render 需要 subtitleSrt')
    expect(() => resolveCall({
      method: 'render', project: 'C:/proj', episode: 1, lastShot: 2, timeline: 't', subtitleSrt: 's',
    })).toThrow('drama_render render 需要 bgm')
    expect(resolveCall({
      method: 'render', project: 'C:/proj', episode: 1, lastShot: 2, timeline: 't', subtitleSrt: 's', bgm: 'b',
    })).toMatchObject({ method: 'render' })
    expect(resolveCall({
      method: 'render', project: 'C:/proj', episode: 1, lastShot: 2, timeline: 't', subtitleSrt: 's',
      bgm: 'b', endingAudio: 'e',
    })).toMatchObject({ method: 'render' })
    expect(() => resolveCall({ method: 'verify', project: 'C:/proj', episode: 1 }))
      .toThrow('drama_render verify 需要 timeline')
    expect(() => resolveCall({ method: 'verify', project: 'C:/proj', episode: 1, timeline: 't' }))
      .toThrow('drama_render verify 需要 subtitleSrt')
    expect(() => resolveCall({
      method: 'verify', project: 'C:/proj', episode: 1, timeline: 't', subtitleSrt: 's',
    })).toThrow('drama_render verify 需要 output')
  })
})

describe('runDramaRender', () => {
  it('reports missing speech evidence when run directly without a Host verifier', async () => {
    const files = await preparedProject(), speechTranscripts = join(files.project, 'receipts.json')
    await writeFile(speechTranscripts, '{"shots":[]}')
    const report = await run({ method: 'speech_coverage', project: files.project, episode: 2,
      shots: files.shots, timeline: files.timeline, subtitleSrt: files.subtitle, speechTranscripts },
    settingsWith(callChannel(files.project).channel))
    expect(report.speech_coverage).toMatchObject({ evidence_complete: false, sources: [], words: [] })
    expect(report.checks).toContainEqual(expect.objectContaining({ id: 'subtitle_speech_candidates', ok: false }))
  })

  it('resolves animation policy before requiring ending arguments through the tool entry', async () => {
    const files = await preparedProject()
    await writePlaceholder(join(files.project, 'project_config.json'), JSON.stringify({ project_bible: { visual_medium: 'animation_3d' } }))
    const report = await run({ method: 'render', project: files.project, episode: 2,
      timeline: files.timeline, subtitleSrt: files.subtitle, lastShot: 1, bgm: files.bgm, output: files.output },
    settingsWith(callChannel(files.project).channel))
    expect(report.expected_duration_seconds).toBe(114.733332)
    expect(report.tail_frame.path).toBe('')
  })

  it.each(['endingAudio', 'endingEffect'] as const)('requires %s only after resolving photorealistic policy', async (missing) => {
    const files = await preparedProject()
    await writePlaceholder(join(files.project, 'project_config.json'), JSON.stringify({ project_bible: { visual_medium: 'photorealistic' } }))
    const endings = missing === 'endingAudio' ? {} : { endingAudio: files.endingAudio }
    await expect(run({ method: 'render', project: files.project, episode: 2,
      timeline: files.timeline, subtitleSrt: files.subtitle, lastShot: 1, bgm: files.bgm, ...endings },
    settingsWith(callChannel(files.project).channel))).rejects.toThrow(`需要 ${missing}`)
  })

  it.each([
    [{}, 'SimHei', 'Microsoft YaHei'],
    [{ subtitleFontFamily: 'Noto Sans CJK SC' }, 'Noto Sans CJK SC', 'Microsoft YaHei'],
    [{ watermarkFontFamily: '思源黑体' }, 'SimHei', '思源黑体'],
    [{ subtitleFontFamily: 'Noto Sans CJK SC', watermarkFontFamily: 'Noto Sans CJK SC' }, 'Noto Sans CJK SC', 'Noto Sans CJK SC'],
  ] as const)('burns configured fonts over the concatenated body and ending: %j', async (config, subtitle, watermark) => {
    const files = await preparedProject()
    const channel = callChannel(files.project)
    await run({ method: 'render', ...files, episode: 2, subtitleSrt: files.subtitle, lastShot: 1 },
      { ...resolveSettings(Config(config)), channel: channel.channel })
    const cache = join(files.project, 'exports', '.render_cache', '02')
    const ass = await readFile(join(cache, 'display.ass'), 'utf8')
    expect(ass).toContain(`Style: Default,${subtitle},40,`)
    expect(ass).toContain(`Style: Watermark,${watermark},44,`)
    expect(ass).toContain('Dialogue: 1,0:00:00.00,9:59:59.00,Watermark')
    const concat = channel.calls.find(call => call.args.includes('concat'))
    expect(await readFile(join(cache, 'concat.txt'), 'utf8')).toContain('/ending.mp4')
    const burn = channel.calls.find(call => call.args.at(-1) === join(cache, 'subtitled.mp4'))
    expect(burn?.args).toContain(concat?.args.at(-1))
    expect(burn?.args.join(' ')).toContain("fontsdir='C\\:/Windows/Fonts'")
  })

  it('prepares the episode layout and returns the timeline it laid out', async () => {
    const files = await preparedProject()
    const report = await run({
      method: 'prepare',
      project: files.project,
      episode: 2,
      shots: files.shots,
      subtitleSrt: files.subtitle,
    }, settingsWith(callChannel(files.project).channel))
    expect(report.method).toBe('prepare')
    expect(report.ok).toBe(true)
    expect(report.episode).toBe('02')
    expect(report.clips).toHaveLength(1)
    expect(report.clips[0]?.duration_us).toBe(114_733_332)
    expect(report.clips[0]?.source).toBe(join(files.project, 'media', 'p1-clean.mp4'))
    expect(report.body_end_seconds).toBe(114.733332)
    expect(report.expected_duration_seconds).toBe(116.733332)
    expect(report.encoder).toBe('')
    expect(report.gpu_requested).toBe(false)
    expect(report.media.duration_seconds).toBe(0)
    expect(report.tail_frame.matches_sequential_tail).toBe(false)
    expect(report.log_path).toBe('')
    expect(report.written).toContain(join(files.project, 'audio', '02.wav'))
  })

  it('returns a separate normalized subtitle candidate for both delivery consumers without changing the source', async () => {
    const files = await preparedProject()
    const source = '1\n00:00:01,000 --> 00:00:02,000\n你好，\n世界！\n'
    await writeFile(files.subtitle, source, 'utf8')
    const report = await run({ method: 'prepare', project: files.project, episode: 2,
      shots: files.shots, subtitleSrt: files.subtitle },
    { ...settingsWith(callChannel(files.project).channel), normalizeSubtitleText: true })
    const candidate = report.render_preview?.subtitle.path
    expect(candidate).toBeTruthy()
    expect(candidate).not.toBe(files.subtitle)
    expect(report.written).toContain(candidate)
    expect(await readFile(candidate as string, 'utf8')).toContain('你好 世界')
    expect(await readFile(files.subtitle, 'utf8')).toBe(source)
  })

  it('records omitted punctuation-only cue intervals beside the shared candidate without rewriting the source', async () => {
    const files = await preparedProject()
    const source = '1\n00:00:01,000 --> 00:00:02,000\n！\n\n2\n00:00:02,000 --> 00:00:03,000\n你好。\n'
    await writeFile(files.subtitle, source, 'utf8')
    const report = await run({ method: 'prepare', project: files.project, episode: 2,
      shots: files.shots, subtitleSrt: files.subtitle },
    { ...settingsWith(callChannel(files.project).channel), normalizeSubtitleText: true })
    const candidate = report.render_preview?.subtitle.path as string
    expect(await readFile(candidate, 'utf8')).not.toContain('！')
    expect(await readFile(candidate, 'utf8')).toContain('你好')
    expect(await readFile(`${candidate}.review.txt`, 'utf8')).toContain('1.000–2.000 秒')
    expect(report.warnings.join(' ')).toContain('勿据此认定该时段无对白')
    expect(report.written).toContain(`${candidate}.review.txt`)
    expect(await readFile(files.subtitle, 'utf8')).toBe(source)
  })

  it('keeps a normalized candidate when optional recognition evidence cannot be read', async () => {
    const files = await preparedProject()
    const original = '1\n00:00:01,000 --> 00:00:02,000\n你好，世界！\n'
    await writeFile(files.subtitle, original, 'utf8')
    const review = vi.spyOn(Speech, 'reviewSpeechCoverage').mockRejectedValueOnce(new Error('recognition unavailable'))
    let report: DramaRenderReport
    try {
      report = await run({ method: 'prepare', project: files.project, episode: 2,
        shots: files.shots, subtitleSrt: files.subtitle, speechTranscripts: 'receipts.json' },
      { ...settingsWith(callChannel(files.project).channel), normalizeSubtitleText: true })
    } finally {
      review.mockRestore()
    }
    expect(report.warnings.join(' ')).toContain('现有词级转写或字形测量不可用')
    expect(report.warnings.join(' ')).toContain('recognition unavailable')
    expect(await readFile(report.render_preview?.subtitle.path ?? '', 'utf8')).toContain('你好 世界')
    expect(await readFile(files.subtitle, 'utf8')).toBe(original)
  })

  it('reports omitted display intervals when inspecting a normalized subtitle layout', async () => {
    const files = await preparedProject()
    const source = srtDocument([{ start: '00:00:01,000', end: '00:00:02,000', text: '！' }])
    await writeFile(files.subtitle, source)
    const report = await run({ method: 'subtitle_layout', project: files.project, episode: 2,
      timeline: files.timeline, subtitleSrt: files.subtitle },
    { ...settingsWith(callChannel(files.project).channel), normalizeSubtitleText: true })
    expect(report.subtitle_layout?.status).toBe('not_requested')
    expect(report.warnings.join('\n')).toContain('勿据此认定该时段无对白')
    expect(await readFile(files.subtitle, 'utf8')).toBe(source)
  })

  it('forwards the Host word verifier while fitting repeated cues without measured visual width', async () => {
    const files = await preparedProject()
    await writeFile(files.subtitle, srtDocument([
      { start: '00:00:01,000', end: '00:00:02,000', text: '同一句！' },
      { start: '00:00:03,000', end: '00:00:04,000', text: '同一句！' },
    ]))
    const speechTranscripts = join(files.project, 'receipts.json')
    await writeFile(speechTranscripts, '{"shots":[]}')
    const verifyOfflineWords = vi.fn<OfflineWordReceiptVerifier>()
    const review = vi.spyOn(Speech, 'reviewSpeechCoverage')
    onTestFinished(() => { review.mockRestore() })
    const report = await runDramaRender({ method: 'prepare', project: files.project, episode: 2,
      shots: files.shots, subtitleSrt: files.subtitle, speechTranscripts },
    { ...settingsWith(callChannel(files.project).channel), normalizeSubtitleText: true },
    undefined, undefined, undefined, undefined, undefined, verifyOfflineWords)
    expect(review).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ verifyOfflineWords }))
    expect(validateJsonSchemaValue(dramaRender().output.schema, report, '')).toEqual([])
    expect(report.warnings.filter(warning => warning.includes('宽度未测得'))).toHaveLength(2)
    const candidate = report.render_preview?.subtitle.path ?? ''
    expect((await readFile(candidate, 'utf8')).match(/^同一句$/gmu)).toHaveLength(2)
  })

  it('reports invalid speech comparison timing without discarding the display candidate', async () => {
    const files = await preparedProject()
    await writeFile(files.subtitle, srtDocument([{ start: '00:00:01,000', end: '00:00:01,000', text: '台词！' }]))
    const speechTranscripts = join(files.project, 'receipts.json')
    await writeFile(speechTranscripts, '{"shots":[]}')
    const report = await run({ method: 'prepare', project: files.project, episode: 2,
      shots: files.shots, subtitleSrt: files.subtitle, speechTranscripts },
    { ...settingsWith(callChannel(files.project).channel), normalizeSubtitleText: true })
    expect(report.warnings.join('\n')).toContain('最终 SRT 含无效时间')
    expect(await readFile(report.render_preview?.subtitle.path ?? '', 'utf8')).toContain('台词')
  })

  it('prepares a shared single-line candidate from source-bound word times and measured widths', async () => {
    const files = await preparedProject()
    const original = srtDocument([
      { start: '00:00:01,000', end: '00:00:04,000', text: '今天我们一起去做饭！' },
      { start: '00:00:05,000', end: '00:00:08,000', text: '今天我们一起去做饭！' },
    ])
    await writeFile(files.subtitle, original, 'utf8')
    const audio = join(files.project, 'media', 'p1-clean.mp4')
    const hash = createHash('sha256').update(await readFile(audio)).digest('hex')
    await mkdir(join(files.project, 'transcript', 'jobs'), { recursive: true })
    await mkdir(join(files.project, 'transcript', 'raw'), { recursive: true })
    const receipt = join(files.project, 'transcript', 'jobs', 'p1-v1.json')
    await writeFile(receipt, JSON.stringify({ status: 'complete', source: audio, sourceSha256: hash, stem: 'p1', version: 1 }))
    const words = ['今天', '我们', '一起', '去', '做饭'].map((text, i) => ({ text, start: 1 + i * 0.5, end: 1.4 + i * 0.5 }))
    await writeFile(join(files.project, 'transcript', 'raw', 'p1-v1.json'), JSON.stringify([{ start: 1, end: 4,
      text: words.map(word => word.text).join(''), words }]))
    const mapping = join(files.project, 'receipts.json')
    await writeFile(mapping, JSON.stringify({ shots: [{ shot: 1, receipt }] }))
    const underlying = callChannel(files.project).channel
    const channel: ProcessChannel = { run: async (command, args) => {
      const inputIndex = args.findIndex(arg => arg.startsWith('[0:v]'))
      if (inputIndex < 0) return await underlying.run(command, args)
      const filter = args[inputIndex] ?? ''
      const assPath = /ass='([^']+)'/u.exec(filter)?.[1]?.replace(/\\:/gu, ':')
      if (assPath === undefined) throw new Error(`Missing ASS path: ${filter}`)
      const document = await readFile(assPath, 'utf8')
      const text = (document.split('\n').find(line => line.startsWith('Dialogue:'))?.split(',').at(-1) ?? '')
        .replace(/^.*\}/u, '')
      const width = Array.from(text).length > 4 ? 2000 : 100
      for (const path of args.filter(arg => arg.endsWith('.png'))) await writeFile(path, 'fake image')
      return { code: 0, stdout: '', stderr: `[Parsed_bbox] x1:400 x2:${String(399 + width)} y1:100 y2:119 w:${String(width)} h:20` }
    } }
    const report = await run({ method: 'prepare', project: files.project, episode: 2, shots: files.shots,
      subtitleSrt: files.subtitle, speechTranscripts: mapping }, { ...settingsWith(channel), normalizeSubtitleText: true,
      defaultSubtitleVisual: { schema_version: 1, reference_width: 480, reference_height: 854,
        font_size_px: 48, outline_px: 2, center_y_ratio: 0.736747073, max_width_ratio: 0.9 } })
    const candidate = report.render_preview?.subtitle.path
    expect(candidate).toBeTruthy()
    const text = await readFile(candidate as string, 'utf8')
    expect(text).toContain('今天我们')
    expect(text).toContain('一起去')
    expect(text).toContain('做饭')
    expect(text, report.warnings.join('\n')).toContain('00:00:02,000')
    expect(text).toContain('00:00:05,000 --> 00:00:08,000\n今天我们一起去做饭')
    expect(text).not.toContain('！')
    expect(await readFile(files.subtitle, 'utf8')).toBe(original)

    // Without an explicit visual profile the measurement is unavailable. Repeated
    // text must reuse that unknown result and preserve both original cue times.
    await writeFile(files.subtitle, original, 'utf8')
    const unavailable = await run({ method: 'prepare', project: files.project, episode: 2, shots: files.shots,
      subtitleSrt: files.subtitle, speechTranscripts: mapping },
    { ...settingsWith(channel), normalizeSubtitleText: true })
    expect(unavailable.warnings.filter(warning => warning.includes('宽度未测得'))).toHaveLength(2)
    const unchanged = await readFile(unavailable.render_preview?.subtitle.path ?? '', 'utf8')
    expect(unchanged).toContain('00:00:01,000 --> 00:00:04,000')
    expect(unchanged).toContain('00:00:05,000 --> 00:00:08,000')
  })

  it.each(['absent', 'missing an ending fit'] as const)('captures the deployment ending fit when the old timeline is %s', async (prior) => {
    const files = await preparedProject()
    if (prior === 'absent') await rm(files.timeline)
    await run({ method: 'prepare', project: files.project, episode: 2,
      shots: files.shots, subtitleSrt: files.subtitle },
    { ...settingsWith(callChannel(files.project).channel), defaultEndingEffectFit: 'stretch_to_window' })
    const timeline: unknown = JSON.parse(await readFile(join(files.project, 'editing/02-timeline.json'), 'utf8'))
    expect(timeline).toMatchObject({ ending_effect_fit: 'stretch_to_window' })
  })

  it('installs the enforced product subtitle visual into a legacy project timeline', async () => {
    const files = await preparedProject()
    const visual = { schema_version: 1 as const, reference_width: 480, reference_height: 854,
      font_size_px: 48, outline_px: 2, center_y_ratio: 0.736747073, max_width_ratio: 0.9 }
    await run({ method: 'prepare', project: files.project, episode: 2,
      shots: files.shots, subtitleSrt: files.subtitle },
    { ...settingsWith(callChannel(files.project).channel), defaultSubtitleVisual: visual, enforceSubtitleVisual: true })
    expect(JSON.parse(await readFile(files.timeline, 'utf8'))).toMatchObject({
      delivery: { subtitle_visual: visual },
    })
  })

  it.each([
    ['source_once', 'stretch_to_window'], ['stretch_to_window', 'source_once'],
  ] as const)('preserves existing ending choice %s when preparing again', async (previous, configured) => {
    const files = await preparedProject()
    await writePlaceholder(files.timeline, JSON.stringify({ ...JSON.parse(await readFile(files.timeline, 'utf8')),
      ending_effect_fit: previous }))
    await run({ method: 'prepare', project: files.project, episode: 2,
      shots: files.shots, subtitleSrt: files.subtitle },
    { ...settingsWith(callChannel(files.project).channel), defaultEndingEffectFit: configured })
    const timeline: unknown = JSON.parse(await readFile(files.timeline, 'utf8'))
    expect(timeline).toMatchObject({ ending_effect_fit: previous })
  })

  it.each([
    ['{"ending_effect_fit":"legacy-fit"}', '旧时间线的片尾适配值无效'],
    ['{', '旧时间线无法解析'],
  ])('reports unusable prior ending metadata and writes the deployment fit', async (prior, warning) => {
    const files = await preparedProject()
    await writeFile(files.timeline, prior)
    const report = await run({ method: 'prepare', project: files.project, episode: 2,
      shots: files.shots, subtitleSrt: files.subtitle },
    { ...settingsWith(callChannel(files.project).channel), defaultEndingEffectFit: 'stretch_to_window' })
    expect(report.warnings.join('\n')).toContain(warning)
    expect(JSON.parse(await readFile(files.timeline, 'utf8'))).toMatchObject({ ending_effect_fit: 'stretch_to_window' })
  })

  it('propagates a timeline read error other than a missing file', async () => {
    const files = await preparedProject(), channel = callChannel(files.project)
    await rm(files.timeline)
    await mkdir(files.timeline)
    await expect(run({ method: 'prepare', project: files.project, episode: 2,
      shots: files.shots, subtitleSrt: files.subtitle },
    { ...settingsWith(channel.channel), defaultEndingEffectFit: 'stretch_to_window' })).rejects.toMatchObject({ code: 'EISDIR' })
    expect(channel.calls).toEqual([])
  })

  it.each([
    ['stretch_to_window', JSON.stringify({ ending_effect_fit: 'stretch_to_window' }), 'stretch_to_window', ''],
    ['invalid value', JSON.stringify({ ending_effect_fit: 'unknown' }), 'source_once', '旧时间线的片尾适配值无效'],
    ['malformed JSON', '{', 'source_once', '旧时间线无法解析'],
    ['unrelated JSON', JSON.stringify({ legacy: true }), 'source_once', ''],
    ['null JSON', 'null', 'source_once', ''],
  ] as const)('uses the deployment fit after reading a %s prior timeline', async (_case, previous, fit, warning) => {
    const files = await preparedProject()
    await writeFile(files.timeline, previous, 'utf8')
    const report = await run({ method: 'prepare', project: files.project, episode: 2,
      shots: files.shots, subtitleSrt: files.subtitle },
    { ...settingsWith(callChannel(files.project).channel), defaultEndingEffectFit: 'source_once' })
    expect(JSON.parse(await readFile(files.timeline, 'utf8'))).toMatchObject({ ending_effect_fit: fit })
    if (warning) expect(report.warnings.join(' ')).toContain(warning)
    else expect(report.warnings.join(' ')).not.toContain('旧时间线')
  })

  it('ignores a missing prior timeline but surfaces a different read failure', async () => {
    const files = await preparedProject()
    await rm(files.timeline)
    const args = { method: 'prepare' as const, project: files.project, episode: 2,
      shots: files.shots, subtitleSrt: files.subtitle }
    const settings = { ...settingsWith(callChannel(files.project).channel),
      defaultEndingEffectFit: 'source_once' as const }
    await run(args, settings)
    expect(JSON.parse(await readFile(files.timeline, 'utf8'))).toMatchObject({ ending_effect_fit: 'source_once' })
    await rm(files.timeline)
    await mkdir(files.timeline)
    await expect(runDramaRender(args, settings)).rejects.toMatchObject({ code: 'EISDIR' })
  })

  it('renders the episode and reports the measured delivery', async () => {
    const files = await preparedProject()
    const report = await run({
      method: 'render',
      project: files.project,
      episode: 2,
      timeline: files.timeline,
      subtitleSrt: files.subtitle,
      lastShot: 1,
      bgm: files.bgm,
      endingAudio: files.endingAudio,
      endingEffect: files.endingEffect,
      output: files.output,
    }, settingsWith(callChannel(files.project).channel))
    expect(report.ok).toBe(true)
    expect(report.encoder).toBe('h264_nvenc')
    expect(report.expected_duration_seconds).toBe(116.733332)
    expect(report.log_path.length).toBeGreaterThan(0)
    expect(await readFile(report.log_path, 'utf8')).toContain('encoder=h264_nvenc')
  })

  it('reports the normalized SRT actually burned by the render without modifying the supplied source', async () => {
    const files = await preparedProject(), channel = callChannel(files.project)
    const source = '1\n00:00:01,000 --> 00:00:02,000\n你好，\n世界！\n'
    await writeFile(files.subtitle, source, 'utf8')
    const report = await run({ method: 'render', ...files, episode: 2, subtitleSrt: files.subtitle, lastShot: 1 },
      { ...settingsWith(channel.channel), normalizeSubtitleText: true })
    const candidate = report.render_preview?.subtitle.path
    expect(candidate).toBeTruthy()
    expect(report.written).toContain(candidate)
    expect(await readFile(candidate as string, 'utf8')).toContain('你好 世界')
    expect(await readFile(join(files.project, 'exports/.render_cache/02/display.ass'), 'utf8')).toContain('你好 世界')
    expect(await readFile(files.subtitle, 'utf8')).toBe(source)
  })

  it('verifies a delivered file and reports every check', async () => {
    const files = await preparedProject()
    await run({
      method: 'prepare',
      project: files.project,
      episode: 2,
      shots: files.shots,
      subtitleSrt: files.subtitle,
    }, settingsWith(callChannel(files.project).channel))
    await writePlaceholder(files.output, 'delivered')
    const report = await run({
      method: 'verify',
      project: files.project,
      episode: 2,
      output: files.output,
      timeline: files.timeline,
      subtitleSrt: join(files.project, 'editing', '02.srt'),
    }, settingsWith(callChannel(files.project).channel))
    expect(report.method).toBe('verify')
    expect(report.bgm_plan).toMatchObject({ intended_use: 'unknown', license_records: [], segments: [] })
    expect(report.not_checked).toContain('bgm_license_info')
    expect(report.ok).toBe(true)
    expect(report.failures).toEqual([])
    expect(report.checks.map(check => check.id)).toEqual([
      'duration', 'video_stream', 'frame_rate', 'audio_stream', 'bitrate_floor', 'decode_probe',
      'black_frames', 'fade_to_black', 'silence', 'long_pauses', 'subtitle_bounds', 'subtitle_present',
      'output_source_record',
    ])
    expect(report.written).toEqual([])
  })
})
