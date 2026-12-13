/** Real media and actual model dispatches for complete-episode observation. */
import { mkdtemp, realpath, rm, writeFile, appendFile, copyFile, mkdir, readdir, readFile, symlink, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import { basename, join, relative } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import LocalAttachmentStore from '@deepseek-ai/dsh-attachment-local'
import NodeRuntime from '@deepseek-ai/dsh-ptc-runtime-node'
import LocalSandbox from '@deepseek-ai/dsh-sandbox-local'
import { Session, SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import { LlmAdapter, ToolCallId, createAssistantMessage, createUserMessage, type ContentBlock, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { afterEach, expect, it, vi } from 'vitest'
import * as Video from '../src/index.ts'
import { createVideoSourceQaVerifier } from '../src/source-qa-evidence.ts'
import * as ImageOffload from '@deepseek-ai/dsh-compaction-image-offload'
import { LlmError, IMAGE_OFFLOAD_REQUIRED_CODE, projectOffloadedImages } from '@deepseek-ai/dsh-llm'
import * as Present from '@deepseek-ai/dsh-tool-present'
import { runMedia } from '../src/media.ts'
import * as Media from '../src/media.ts'
import sharp from 'sharp'
import { FsVersion } from '@deepseek-ai/dsh-fs'
import { scanReviewFrames, appearanceCandidates } from '../src/review-scan.ts'
import { reviewsOf, installReviewState, reviewImage, saveReview, pendingReview, reviewEvidenceJson, reviewFrameSchema, VideoReviewId } from '../src/review-state.ts'
import { renderContactPage } from '../src/contact.ts'
import { applyCompleteReview } from '../src/review.ts'
import { compareReviewDraft } from '../src/review-compare.ts'
import { z } from 'zod'

type Plan = { name: string; args: object } | (() => { name: string; args: object }) | 'fail' | 'offload' | 'offload-throw' | undefined
class Model extends LlmAdapter {
  plans: Plan[] = []
  requests: GenerateOptions[] = []
  override async resolveModel(provider: string, id: string) { return { provider, id, name: id, inputModalities: ['text', 'image'] as const } }
  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    const next = this.plans.shift(), plan = typeof next === 'function' ? next() : next
    if (plan === 'offload-throw') throw new LlmError('Synthetic image budget', IMAGE_OFFLOAD_REQUIRED_CODE, { offloadImages: 1 })
    if (plan === 'offload') { yield { type: 'finish', reason: { kind: 'error', failure: { code: IMAGE_OFFLOAD_REQUIRED_CODE, message: 'Synthetic image budget', offloadImages: 1 } } }; return }
    if (plan === 'fail') { yield { type: 'finish', reason: { kind: 'error', failure: { code: 'FIXTURE', message: 'Synthetic failure' } } }; return }
    if (plan === undefined) { yield { type: 'finish', reason: { kind: 'stop' } }; return }
    yield { type: 'block-start', index: 0, blockType: 'tool-call' }
    yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: ToolCallId(`review-${this.requests.length}`), name: plan.name, arguments: JSON.stringify(plan.args) } }
    yield { type: 'finish', reason: { kind: 'tool-calls' } }
  }
}
const fixtures: { ctx: Context; root: string; keep?: boolean; beforeDispose?: () => void }[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const { ctx, root, keep, beforeDispose } of fixtures.splice(0)) {
    beforeDispose?.()
    await ctx.fiber.dispose()
    if (!keep) await rm(root, { recursive: true, force: true })
  }
})
async function fixture(options: {
  ptc?: boolean
  offload?: boolean
  cutSeconds?: number
  loader?: boolean
  companion?: boolean
  artifactRoot?: string
  keep?: boolean
  beforeDispose?: () => void
  config?: Partial<Video.Config>
} = {}) {
  const root = await realpath(await mkdtemp(join(options.artifactRoot ?? tmpdir(), 'dsh-complete-video-'))), ctx = new Context()
  fixtures.push({ ctx, root,
    ...(options.keep === undefined ? {} : { keep: options.keep }),
    ...(options.beforeDispose === undefined ? {} : { beforeDispose: options.beforeDispose }) })
  await mountAgentLoopTestDependencies(ctx, { tools: { mode: options.ptc ? 'ptc' : 'native' } })
  await ctx.plugin(LocalFileSystem, { cwd: root })
  await ctx.plugin(WorkingDirectory); await ctx.plugin(LocalSubprocessRuntime)
  await ctx.plugin(LocalAttachmentStore, { dshHome: join(root, '.state') })
  ctx.provide('sandboxPolicy', { resolve: () => ({ mode: 'danger-full-access', workspaceRoot: root }) } as never)
  if (options.ptc) { await ctx.plugin(LocalSandbox); await ctx.plugin(NodeRuntime).await() }
  if (options.offload) await ctx.plugin(ImageOffload).await()
  const config = Video.Config({ requireCompleteReview: true, reviewBatchFrames: 2, reviewChunkSeconds: 2,
    ...(options.companion ? { requireCompleteReview: false, sourceReviewCompanion: true, trustedEvidence: true } : {}), ...options.config })
  const load = async () => {
    const configuration = join(root, 'cordis.yml')
    await writeFile(configuration, `- name: '@deepseek-ai/dsh-tool-video-inspect'\n  config: ${JSON.stringify(config)}\n`)
    ctx.baseUrl = pathToFileURL(root).href + '/'
    await ctx.plugin(Loader)
    ctx.loader.builtins.include = Include
    ctx.loader.internal = {
      version: 'v2', loadCache: new Map(),
      register() { throw Error('Unexpected Loader hooks') }, getOrCreateModuleJob() { throw Error('Unexpected Loader job') },
      resolveSync() { throw Error('Unexpected Loader resolution') }, load() { throw Error('Unexpected Loader load') },
      async import(specifier: string) {
        if (specifier === '@deepseek-ai/dsh-tool-video-inspect') return Video
        throw Error(`Unexpected Loader module: ${specifier}`)
      },
    }
    await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configuration).href } })
    await ctx.loader.await()
    for (const entry of ctx.loader.entries()) await entry.fiber?.await()
    const fiber = [...ctx.loader.entries()].find(entry => entry.fiber !== undefined)?.fiber
    if (fiber === undefined || ctx.tools.get('video_inspect') === undefined) throw Error('Missing Loader-owned video inspector')
    return fiber
  }
  const plugin = options.loader ? await load() : ctx.plugin(Video, config); await plugin.await()
  await ctx.plugin(Present, { maxFiles: 8 })
  const manuscript = join(root, 'episode-80.md')
  await writeFile(manuscript, '# 第80集\n▲红色背景切换为蓝色背景。\n')
  for (const name of ['screenplay_export_docx']) ctx.tools.register(defineTool({ name,
    description: 'Test delivery sink.', parameters: {}, output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] }, execute: async () => 'delivered' }))
  const input = join(root, 'episode-80.mp4'), ffmpeg = await ctx.subprocess.resolveExecutable('ffmpeg')
  const cutSeconds = options.cutSeconds ?? 1.5
  await runMedia(ctx, [ffmpeg, '-nostdin', '-v', 'error', '-f', 'lavfi', '-i', `color=red:s=96x64:r=10:d=${cutSeconds}`,
    '-f', 'lavfi', '-i', `color=blue:s=96x64:r=10:d=${3 - cutSeconds}`, '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', input], { mode: 'danger-full-access', workspaceRoot: root }, undefined,
  { timeoutMs: 20_000, maxBytes: 1024, graceMs: 1000 })
  const adapter = new Model(); ctx.llm.registerAdapter(['synthetic'], adapter)
  await mountAgentLoopTestHarness(ctx)
  const handle = await ctx.agents.create({ sessionId: SessionId(`episode-${fixtures.length}`),
    agentOptions: { provider: 'synthetic', model: 'vision' }, meta: { cwd: root } })
  const agent = handle.agent
  const readReviews = await installReviewState(ctx)
  const verifySourceQa = await createVideoSourceQaVerifier(ctx)
  const reviewTool = options.companion ? 'video_source_review' : 'video_inspect'
  const call = (method: string, extra = {}) => ({ name: reviewTool, args: { file_path: input, method, episode: '第80集', ...extra } })
  const run = async (...plans: Plan[]) => {
    adapter.plans = plans
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Observe this complete original episode.' }] }))
    await agent.whenIdle()
  }
  const review = () => reviewsOf(readReviews, agent.session)[input]!
  const record = () => call('observe', { observations: review().frames.filter(frame => frame.image !== undefined && frame.observation === undefined)
    .map(frame => ({ frame_id: frame.id, visible: `画面为完整的${frame.time < cutSeconds ? '红色' : '蓝色'}背景，没有可见人物和道具。`,
      change: '根据实际合成画面对照颜色变化。', uncertainty: '' })) })
  const results = () => agent.session.snapshotEvents().flatMap(event => event.type === 'tool/result' ? [event.data.message] : [])
  return { ctx, readReviews, verifySourceQa, root, config, manuscript, handle, input, plugin, agent, adapter,
    run, call, review, record, results, reviewTool }
}

function reportPath(h: Awaited<ReturnType<typeof fixture>>): string {
  const block = h.results().at(-1)!.content.find(block => block.type === 'text')!
  if (block.type !== 'text') throw Error('Missing report')
  return z.object({ observation_report: z.string() }).parse(JSON.parse(block.text)).observation_report
}

it('keeps decoded sampling facts separate from completion in a Loader-owned review and reads earlier tool results', async () => {
  const h = await fixture({ loader: true, config: { reviewBatchFrames: 1 } })
  const body = () => {
    const block = h.results().at(-1)?.content.find(value => value.type === 'text')
    if (block?.type !== 'text') throw Error('Missing review result')
    return z.object({ complete: z.boolean(), sampling: z.object({
      coverage: z.literal('decoded_samples_only'), candidates_with_decoded_time: z.number(),
      distinct_decoded_time_count: z.number(), repeated_decoded_time_candidates: z.number(), candidates_without_decoded_time: z.number(),
      decoded_span: z.object({ first_seconds: z.number(), last_seconds: z.number() }), largest_gap: z.unknown().nullable(),
    }) }).parse(JSON.parse(block.text))
  }
  await h.run(h.call('scan'), undefined)
  expect(body()).toMatchObject({ complete: false, sampling: { candidates_with_decoded_time: 1, distinct_decoded_time_count: 1,
    repeated_decoded_time_candidates: 0, candidates_without_decoded_time: h.review().frames.length - 1,
    decoded_span: { first_seconds: 0, last_seconds: 0 }, largest_gap: null } })
  await finishReview(h)
  expect(body()).toMatchObject({ complete: true, sampling: { coverage: 'decoded_samples_only',
    candidates_with_decoded_time: h.review().frames.length, candidates_without_decoded_time: 0 } })
  const block = h.results().at(-1)?.content.find(value => value.type === 'text')
  if (block?.type !== 'text') throw Error('Missing completed review result')
  const { sampling: _sampling, ...earlier } = z.record(z.string(), z.unknown()).parse(JSON.parse(block.text))
  expect(h.ctx.tools.get('video_inspect')?.output.presentationMeta?.({}, JSON.stringify(earlier)))
    .toMatchObject({ videoReviewEvidence: { observationReport: reportPath(h) } })
  expect(JSON.parse(await readFile(reportPath(h), 'utf8'))).not.toHaveProperty('sampling')
})

type RoutedCall = { name: string; args: object }
function toolRoute(ptc: boolean, call: RoutedCall): RoutedCall {
  return ptc ? { name: 'run_code', args: { description: 'Inspect this actual local source without external providers.',
    code: `await tools.${call.name}(${JSON.stringify(call.args)});` } } : call
}
function actualContent(h: Awaited<ReturnType<typeof fixture>>, ptc: boolean, name: string) {
  return ptc ? h.agent.session.snapshotEvents().flatMap(event =>
    event.type === 'tool/ptc-dispatch' && event.data.name === name && !event.data.isError ? [event.data.content] : []).at(-1)!
    : h.results().at(-1)!.content
}
async function finishReview(h: Awaited<ReturnType<typeof fixture>>, ptc = false): Promise<void> {
  const record = () => toolRoute(ptc, h.record())
  await h.run(toolRoute(ptc, h.call('scan')), record, undefined)
  for (let batch = 0; pendingReview(h.review()) > 0 && batch < 20; batch++) await h.run(toolRoute(ptc, h.call('next')), record, undefined)
  expect(pendingReview(h.review())).toBe(0)
}

it('persists per-character findings for an actual viewed frame and updates only rechecked roles', async () => {
  const h = await fixture({ companion: true })
  await finishReview(h)
  const frameId = h.review().frames[0]!.id
  const note = { frame_id: frameId, visible: '测试画面完整呈现预设的红色背景。', change: '当前帧无切换。' }
  const observe = (observation: object) => h.call('observe', { observations: [observation] })
  const unknown = { character: '顾青', status: 'needs_review', reason: '测试回执中缺正式参考' }
  const mismatch = { character: '周律师', reference_asset_id: '41', status: 'mismatch', reason: '测试回执中记录替脸' }
  await h.run(observe({ ...note, character_checks: [unknown, mismatch] }), undefined)
  const saved = z.object({ frames: z.array(reviewFrameSchema) }).parse(JSON.parse(await readFile(reportPath(h), 'utf8')))
  expect(saved.frames[0]?.observation?.character_checks).toEqual([unknown, mismatch])

  await h.run(observe(note), undefined)
  expect(h.review().frames[0]?.observation?.character_checks).toEqual([unknown, mismatch])
  await h.run(observe({ ...note, character_checks: [{ ...mismatch, reference_asset_id: undefined }] }), undefined)
  expect(h.results().at(-1)?.isError).toBe(true)
  expect(h.review().frames[0]?.observation?.character_checks).toEqual([unknown, mismatch])
  await h.run(observe({ ...note, character_checks: [mismatch, { ...mismatch, status: 'match' }] }), undefined)
  expect(h.results().at(-1)?.isError).toBe(true)

  const rechecked = { ...unknown, reference_asset_id: '42', status: 'match', reason: '测试回执已核对同一角色' }
  await h.run(h.call('revisit', { frame_ids: [frameId] }), observe({ ...note, character_checks: [rechecked] }), undefined)
  expect(h.review().frames[0]?.observation?.character_checks).toEqual([rechecked, mismatch])
}, 30_000)

it('supplements a complete scan with bounded source times while preserving prior frame identities and observations', async () => {
  const h = await fixture()
  await finishReview(h)
  const prior = structuredClone(h.review()), count = prior.frames.length
  await h.run(h.call('scan', { timestamps_seconds: [0.705] }), undefined)
  expect(h.review().id).toBe(prior.id)
  expect(h.review().frames.slice(0, count)).toEqual(prior.frames)
  expect(h.review().frames.slice(count)).toMatchObject([{ id: `F${String(count + 1).padStart(5, '0')}`,
    time: 0.705, reasons: ['requested_time'] }])
  expect(h.review().frames[count]?.observation).toBeUndefined()
  expect(pendingReview(h.review())).toBe(1)
  await h.run(h.record, undefined)
  expect(pendingReview(h.review())).toBe(0)
  const completed = structuredClone(h.review().frames)
  await h.run(h.call('scan', { timestamps_seconds: [0.705] }), undefined)
  expect(h.review().frames).toEqual(completed)
  await h.run(h.call('scan', { timestamps_seconds: [h.review().frames[count]!.decoded_time!] }), undefined)
  expect(h.review().frames).toEqual(completed)
  const beforeInvalid = structuredClone(h.review())
  await h.run(h.call('scan', { timestamps_seconds: [h.review().duration] }), undefined)
  expect(h.results().at(-1)?.isError).toBe(true)
  expect(h.review()).toEqual(beforeInvalid)
  await h.run(h.call('scan', { timestamps_seconds: Array.from({ length: 257 }, () => 0.1) }), undefined)
  expect(h.results().at(-1)?.isError).toBe(true)
  expect(h.review()).toEqual(beforeInvalid)
}, 30_000)

// Each case starts real media runners and, when selected, an actual PTC worker.
it.each([{ ptc: false, companion: false }, { ptc: true, companion: false }, { ptc: true, companion: true }])(
  'binds actual OCR hashes and completed reports to a real Loader Session (%j)', async ({ ptc, companion }) => {
    const h = await fixture({ loader: true, ptc, companion, config: { ocrEngine: 'rapidocr', ocrPythonPath: process.execPath,
      ocrFrameIntervalSeconds: 1, ocrBatchFrames: 4 } })
    if (companion) {
      expect(h.ctx.tools.get('video_contact_sheet')).toBeDefined()
      await h.run(toolRoute(ptc, { name: 'video_inspect', args: { file_path: h.input, method: 'metadata' } }), undefined)
      const manifestPath = join(h.root, 'legacy-sample.json')
      await h.run(toolRoute(ptc, { name: 'video_inspect', args: { file_path: h.input, method: 'sample',
        frame_count: 1, end_seconds: 3, manifest_path: manifestPath } }), undefined)
      expect(h.results().at(-1)?.isError).not.toBe(true)
      await expect(Video.resolveTrustedVideoEvidence(h.ctx, h.agent.session, JSON.parse(await readFile(manifestPath, 'utf8')),
        new AbortController().signal)).resolves.toMatchObject({ manifest_path: manifestPath })
    }
    const originalRun = Media.runMedia
    vi.spyOn(Media, 'runMedia').mockImplementation(async (...args) => {
      if (!args[1].some(value => value.endsWith('ocr_bridge.py'))) return originalRun(...args)
      const input = JSON.parse(args[4].stdin ?? '{}') as { frames: { id: string; timestamp_seconds: number }[] }
      return { bytes: Buffer.from(JSON.stringify({ ok: true, language_used: 'zh-Hans-CN',
        frames: input.frames.map(frame => ({ ...frame, image_width: 96, image_height: 64, lines: [] })) })), diagnostic: '' }
    })
    await h.run(toolRoute(ptc, { name: 'video_ocr', args: { file_path: h.input,
      raw_json_path: 'ocr.json', merged_text_path: 'ocr.txt' } }), undefined)
    expect(h.results().at(-1)?.isError, JSON.stringify(h.results().at(-1))).toBe(false)
    const digest = async (file: string) => createHash('sha256').update(await readFile(file)).digest('hex')
    const ocrPath = join(h.root, 'ocr.json')
    const copy = join(h.root, 'different-file-same-bytes.mp4')
    await copyFile(h.input, copy)
    await h.run(toolRoute(ptc, { name: 'video_ocr', args: { file_path: copy,
      raw_json_path: 'copy-ocr.json', merged_text_path: 'copy-ocr.txt' } }), undefined)
    expect(h.results().at(-1)?.isError).toBe(false)
    await finishReview(h, ptc)
    const observationText = actualContent(h, ptc, h.reviewTool).find(block => block.type === 'text')
    if (observationText?.type !== 'text') throw Error('Missing observation output')
    const observed = JSON.parse(observationText.text) as { observation_report: string
      observation_report_sha256: string
      observation_session_id: string
      source_records: unknown }
    const inspectionPath = observed.observation_report
    expect(observed.observation_session_id).toBe(h.agent.session.id)
    expect(observed.observation_report_sha256).toBe(await digest(inspectionPath))
    const records = { media_path: h.input, ocr: [{ path: ocrPath, sha256: await digest(ocrPath) }],
      inspection: { path: inspectionPath, sha256: observed.observation_report_sha256,
        review_id: h.review().id, session_id: observed.observation_session_id } }
    expect(observed.source_records).toEqual(records)
    await h.run(toolRoute(ptc, { name: h.reviewTool, args: { method: 'status',
      review_id: h.review().id, include_source_records: true } }), undefined)
    const status = actualContent(h, ptc, h.reviewTool).find(block => block.type === 'text')
    if (status?.type !== 'text') throw Error('Missing source review status')
    expect(JSON.parse(status.text)).toMatchObject({ source_records: records })
    const binding: Video.VideoSourceQaEvidenceBinding = { mediaPath: h.input, mediaSha256: await digest(h.input),
      ocrPath, ocrSha256: await digest(ocrPath), inspectionPath, inspectionSha256: await digest(inspectionPath),
      sessionId: observed.observation_session_id, reviewId: h.review().id }
    const verify = (value = binding) => h.verifySourceQa(h.agent.session, value, new AbortController().signal)
    await expect(verify()).resolves.toBeUndefined()
    if (process.platform === 'win32') {
      await expect(verify({ ...binding, mediaPath: binding.mediaPath.toUpperCase(), ocrPath: binding.ocrPath.toUpperCase(),
        inspectionPath: binding.inspectionPath.toUpperCase() })).resolves.toBeUndefined()
      const alias = h.root + '-alias'
      await symlink(h.root, alias, 'junction')
      try {
        await expect(verify({ ...binding, mediaPath: join(alias, basename(binding.mediaPath)),
          ocrPath: join(alias, relative(h.root, binding.ocrPath)),
          inspectionPath: join(alias, relative(h.root, binding.inspectionPath)) })).resolves.toBeUndefined()
      } finally { await unlink(alias) }
    }
    await expect(verify({ ...binding, mediaPath: copy })).rejects.toThrow('SOURCE_QA_REVIEW')
    const restored = Session.create(h.agent.session.id, h.agent.session.snapshotEvents(), h.agent.session.header)
    await expect(h.verifySourceQa(restored, binding, new AbortController().signal)).resolves.toBeUndefined()
    const anotherId = SessionId('different-session'), foreign = Session.create(anotherId, h.agent.session.snapshotEvents(),
      { ...h.agent.session.header, id: anotherId })
    await expect(h.verifySourceQa(foreign, { ...binding, sessionId: anotherId },
      new AbortController().signal)).rejects.toThrow('SOURCE_QA_REVIEW')
    await expect(verify({ ...binding, sessionId: 'another-session' })).rejects.toThrow('SOURCE_QA_SESSION')
    const copied = join(h.root, 'copied-observations.json')
    await copyFile(inspectionPath, copied)
    await expect(verify({ ...binding, inspectionPath: copied })).rejects.toThrow('SOURCE_QA_REVIEW')
    const originalOcr = await readFile(ocrPath)
    await appendFile(ocrPath, ' ')
    await expect(verify({ ...binding, ocrSha256: await digest(ocrPath) })).rejects.toThrow('SOURCE_QA_OCR')
    await writeFile(ocrPath, originalOcr)
    await expect(verify()).resolves.toBeUndefined()
    // Evidence saved without its report no longer matches any recorded report.
    const frame = h.review().frames[0]!
    vi.spyOn(h.ctx.fs, 'writeText').mockRejectedValueOnce(Error('report write failed'))
    await h.run(toolRoute(ptc, h.call('events', { event_groups: [{ event_id: 'E9', frame_ids: [frame.id],
      actor: '', action: '证据在报告后变化', object: '', before: '', after: '', uncertainty: '' }] })), undefined)
    await h.run(toolRoute(ptc, { name: h.reviewTool, args: { method: 'status',
      review_id: h.review().id, include_source_records: true } }), undefined)
    const changed = actualContent(h, ptc, h.reviewTool).find(block => block.type === 'text')
    if (changed?.type !== 'text') throw Error('Missing changed status')
    expect((JSON.parse(changed.text) as { source_records: object }).source_records).not.toHaveProperty('inspection')
    await appendFile(h.input, 'changed source')
    await expect(verify()).rejects.toThrow('SOURCE_QA_CHANGED')
  }, 60_000)

// Real FFmpeg, isolated Python and ONNX model initialization share this case-owned budget.
it.runIf(Boolean(process.env.DSH_SOURCE_QA_OCR_PYTHON)).each([false, true])(
  'runs complete CPU OCR and durable model-image review through the real source resolver (PTC %s)', async (ptc) => {
    const artifactRoot = process.env.DSH_SOURCE_QA_ARTIFACT_DIR
    const h = await fixture({ loader: true, ptc, ...(artifactRoot === undefined ? {} : { artifactRoot, keep: true }),
      config: { ocrEngine: 'rapidocr', ocrPythonPath: process.env.DSH_SOURCE_QA_OCR_PYTHON! } })
    await finishReview(h, ptc)
    const inspectionBlock = actualContent(h, ptc, 'video_inspect').find(block => block.type === 'text')!
    if (inspectionBlock.type !== 'text') throw Error('Missing complete video tool output')
    const inspection = JSON.parse(inspectionBlock.text) as { observation_report: string
      observation_report_sha256: string
      observation_session_id: string
      review_id: string }
    await h.run(toolRoute(ptc, { name: 'video_ocr', args: { file_path: h.input, raw_json_path: 'actual-cpu-ocr.json',
      merged_text_path: 'actual-cpu-ocr.txt' } }), undefined)
    const result = h.results().at(-1)!
    expect(result.isError, JSON.stringify(result)).not.toBe(true)
    const ocrBlock = actualContent(h, ptc, 'video_ocr').find(block => block.type === 'text')!
    if (ocrBlock.type !== 'text') throw Error('Missing real OCR output')
    const ocr = JSON.parse(ocrBlock.text) as { raw_json_path: string; raw_json_sha256: string }
    expect(ocr).toMatchObject({ scan_status: 'complete', interval: { start_seconds: 0, end_seconds: 3 },
      coverage: { planned_frame_count: 6, processed_frame_count: 6, failed_frame_count: 0, frame_interval_seconds: 0.5,
        unscanned_ranges: [], failed_timestamps_seconds: [] } })
    const binding: Video.VideoSourceQaEvidenceBinding = { mediaPath: h.input,
      mediaSha256: createHash('sha256').update(await readFile(h.input)).digest('hex'),
      ocrPath: ocr.raw_json_path, ocrSha256: ocr.raw_json_sha256, inspectionPath: inspection.observation_report,
      inspectionSha256: inspection.observation_report_sha256, sessionId: inspection.observation_session_id, reviewId: inspection.review_id }
    await expect(h.verifySourceQa(h.agent.session, binding, new AbortController().signal)).resolves.toBeUndefined()
    const restored = Session.create(h.agent.session.id, h.agent.session.snapshotEvents(), h.agent.session.header)
    await expect(h.verifySourceQa(restored, binding, new AbortController().signal)).resolves.toBeUndefined()
    if (artifactRoot !== undefined) {
      await writeFile(join(h.root, 'source-qa-binding.json'), JSON.stringify(binding, null, 2) + '\n')
      await writeFile(join(h.root, 'actual-session-evidence.json'), JSON.stringify({ header: h.agent.session.header,
        events: h.agent.session.snapshotEvents() }, null, 2) + '\n')
      console.info(`SOURCE_QA_REAL_ARTIFACTS=${h.root}`)
    }
  }, 120_000)

it('requests a later independent PTC call while a real successful OCR result awaits durable dispatch logging', async () => {
  const release = Promise.withResolvers<undefined>()
  const h = await fixture({ ptc: true, loader: true, beforeDispose: () => { release.resolve(undefined) },
    config: { ocrEngine: 'rapidocr', ocrPythonPath: process.execPath, ocrFrameIntervalSeconds: 1 } })
  await finishReview(h, true)
  const block = actualContent(h, true, h.reviewTool).find(value => value.type === 'text')!
  if (block.type !== 'text') throw Error('Missing actual observation result')
  const report = JSON.parse(block.text) as { observation_report: string
    observation_report_sha256: string
    observation_session_id: string
    review_id: string }
  const original = Media.runMedia, ocrPath = join(h.root, 'pending-ocr.json')
  vi.spyOn(Media, 'runMedia').mockImplementation(async (...args) => {
    if (!args[1].some(value => value.endsWith('ocr_bridge.py'))) return original(...args)
    const input = JSON.parse(args[4].stdin ?? '{}') as { frames: { id: string; timestamp_seconds: number }[] }
    return { bytes: Buffer.from(JSON.stringify({ ok: true, language_used: 'zh-Hans-CN',
      frames: input.frames.map(frame => ({ ...frame, image_width: 96, image_height: 64, lines: [] })) })), diagnostic: '' }
  })
  h.ctx.on('tools/ptc-dispatch-log', async (dispatch, next) => {
    if (dispatch.name === 'video_ocr' && !dispatch.isError) await release.promise
    return next()
  })
  const mediaSha256 = createHash('sha256').update(await readFile(h.input)).digest('hex')
  let pendingReason = ''
  h.ctx.tools.register(defineTool({ name: 'fixture_source_check', description: 'Read actual source evidence in this fixture.',
    parameters: { ocr_sha256: { type: 'string', required: true } },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute: async (args, exec) => {
      try {
        await h.verifySourceQa(exec.agent?.session, { mediaPath: h.input, mediaSha256,
          ocrPath, ocrSha256: args.ocr_sha256, inspectionPath: report.observation_report,
          inspectionSha256: report.observation_report_sha256, sessionId: report.observation_session_id,
          reviewId: report.review_id }, exec.signal)
        return 'accepted'
      } catch (error) { pendingReason = error instanceof Error ? error.message : String(error); throw error }
      finally { release.resolve(undefined) }
    },
  }))
  const ocrArgs = { file_path: h.input, raw_json_path: ocrPath, merged_text_path: join(h.root, 'pending-ocr.txt') }
  await h.run({ name: 'run_code', args: { description: 'Observe a delayed committed OCR result in this real PTC run.',
    code: `const ocr = await tools.video_ocr(${JSON.stringify(ocrArgs)});`
    + 'await tools.fixture_source_check({ocr_sha256:ocr.raw_json_sha256});' } }, undefined)
  expect(pendingReason).toContain('SOURCE_QA_TOOL_PENDING')
  const sha = createHash('sha256').update(await readFile(ocrPath)).digest('hex')
  await h.run({ name: 'run_code', args: { description: 'Continue in a new PTC call after the earlier result commits.',
    code: `await tools.fixture_source_check({ocr_sha256:${JSON.stringify(sha)}});` } }, undefined)
  expect(h.results().at(-1)?.isError, JSON.stringify(h.results().at(-1))).not.toBe(true)
}, 60_000)

it('rejects unknown review identities and observed frames whose original cache reference is absent', async () => {
  const h = await fixture()
  await h.run(h.call('scan'), h.record, undefined)
  const options = { windowSeconds: 1, maxTranscriptBytes: 4096, maxBytes: 100_000, maxFrames: 1 }
  await expect(Video.readVideoSourceTimeline(h.ctx, h.agent.session, VideoReviewId('missing'), options,
    new AbortController().signal, h.readReviews)).rejects.toThrow('VIDEO_TIMELINE_REVIEW')
  const review = h.review(), frame = review.frames.find(value => value.observation !== undefined)!
  const { image: _image, ...withoutCache } = frame
  saveReview(h.readReviews, h.agent.session, { ...review,
    frames: review.frames.map(value => value.id === frame.id ? withoutCache : value) })
  await expect(Video.readVideoSourceTimeline(h.ctx, h.agent.session, review.id, { ...options, frameIds: [frame.id] },
    new AbortController().signal, h.readReviews)).rejects.toThrow('VIDEO_REVISIT_IMAGE_MISSING')
})

it.each([Error('ASR stat unavailable'), 'ASR stat unavailable'])(
  'keeps cached pictures but drops speech when the final ASR freshness check rejects: %s', async (failure) => {
    const h = await fixture(), transcript = join(h.root, 'final-asr.json')
    await writeFile(transcript, JSON.stringify([{ start: 0, end: 1, text: '原台词。' }]))
    await h.run(h.call('scan', { transcript_path: transcript }), h.record, undefined)
    const frame = h.review().frames.find(value => value.observation !== undefined)!
    const readImage = h.ctx.attachments.readImage.bind(h.ctx.attachments), stat = vi.spyOn(h.ctx.fs, 'stat')
    vi.spyOn(h.ctx.attachments, 'readImage').mockImplementation(async (...args) => {
      const image = await readImage(...args)
      stat.mockRejectedValueOnce(failure)
      return image
    })
    const result = await Video.readVideoSourceTimeline(h.ctx, h.agent.session, h.review().id,
      { windowSeconds: 1, maxTranscriptBytes: 4096, maxBytes: 100_000, maxFrames: 1, frameIds: [frame.id] },
      new AbortController().signal, h.readReviews)
    expect(result.timeline.speech).toBeUndefined()
    expect(result.timeline.speech_unavailable?.reason).toBe('ASR stat unavailable')
    expect(result.content.filter(block => block.type === 'image')).toHaveLength(1)
  },
)

it.each(['video', 'observations'] as const)('refuses source material replaced during a cached image read: %s', async (change) => {
  const h = await fixture()
  await h.run(h.call('scan'), h.record, undefined)
  const frame = h.review().frames.find(value => value.observation !== undefined)!
  const readImage = h.ctx.attachments.readImage.bind(h.ctx.attachments)
  vi.spyOn(h.ctx.attachments, 'readImage').mockImplementation(async (...args) => {
    const image = await readImage(...args)
    if (change === 'video') await appendFile(h.input, 'changed source')
    else saveReview(h.readReviews, h.agent.session, { ...h.review(), frames: h.review().frames.map(value => value.id === frame.id
      ? { ...value, observation: { visible: '这是更新后的画面观察记录。', change: '记录已经更新。', uncertainty: '' } } : value) })
    return image
  })
  await expect(Video.readVideoSourceTimeline(h.ctx, h.agent.session, h.review().id,
    { windowSeconds: 1, maxTranscriptBytes: 4096, maxBytes: 100_000, maxFrames: 1, frameIds: [frame.id] },
    new AbortController().signal, h.readReviews)).rejects.toThrow('VIDEO_REVIEW_SOURCE_CHANGED')
})

it('reports a non-Error cache failure without extracting replacement frames', async () => {
  const h = await fixture()
  await h.run(h.call('scan'), h.record, undefined)
  const frame = h.review().frames.find(value => value.observation !== undefined)!
  const spawn = vi.spyOn(h.ctx.subprocess, 'spawn')
  vi.spyOn(h.ctx.attachments, 'readImage').mockRejectedValueOnce('cache unavailable')
  await expect(Video.readVideoSourceTimeline(h.ctx, h.agent.session, h.review().id,
    { windowSeconds: 1, maxTranscriptBytes: 4096, maxBytes: 100_000, maxFrames: 1, frameIds: [frame.id] },
    new AbortController().signal, h.readReviews)).rejects.toThrow('cache unavailable')
  expect(spawn).not.toHaveBeenCalled()
})

it('rejects a directory as explicit ASR and retains an implicit ASR provider failure as a diagnostic', async () => {
  const h = await fixture(), directory = join(h.root, 'directory.json'), transcript = join(h.root, 'asr.json')
  await mkdir(directory)
  await writeFile(transcript, JSON.stringify([{ start: 0, end: 1, text: '原台词。' }]))
  await h.run(h.call('scan', { transcript_path: transcript }), h.record, undefined)
  await h.run(h.call('status', { transcript_path: directory }), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_TRANSCRIPT_SIZE')
  vi.spyOn(h.ctx.fs, 'readBytes').mockRejectedValueOnce('ASR unavailable')
  await h.run(h.call('status'), undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
  expect(JSON.stringify(h.results().at(-1))).toContain('ASR unavailable')
})

it('returns the default whole-video timeline without requiring a transcript or explicit range', async () => {
  const h = await fixture()
  await h.run(h.call('scan'), h.record, undefined)
  expect(Video.videoReviewSummaries(h.readReviews, h.agent.session)[0]).not.toHaveProperty('transcript_reference')
  await h.run(h.call('timeline'), undefined)
  const block = h.results().at(-1)?.content.find(value => value.type === 'text')
  if (block?.type !== 'text') throw Error('Missing source timeline')
  expect(JSON.parse(block.text)).toMatchObject({ source_timeline: { scope: { full_episode: true } } })
})

it.each(['status', 'timeline'])('refuses video changes during an explicit ASR read for %s', async (method) => {
  const h = await fixture(), transcript = join(h.root, 'asr.json')
  await h.run(h.call('scan'), h.record, undefined)
  await writeFile(transcript, JSON.stringify([{ start: 0, end: 1, text: '原台词。' }]))
  const readBytes = h.ctx.fs.readBytes.bind(h.ctx.fs)
  vi.spyOn(h.ctx.fs, 'readBytes').mockImplementation(async (...args) => {
    const bytes = await readBytes(...args)
    if (args[0].displayPath === transcript) await appendFile(h.input, 'changed video')
    return bytes
  })
  await h.run(h.call(method, { transcript_path: transcript }), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_REVIEW_SOURCE_CHANGED')
  expect(h.review().transcript_reference).toBeUndefined()
})

it.each(['reference', 'bytes'])('reports missing revisit cache without rescanning: %s', async (kind) => {
  const h = await fixture()
  await h.run(h.call('scan'), h.record, undefined)
  const review = h.review(), frame = review.frames.find(value => value.observation !== undefined)!
  if (kind === 'reference') {
    const { image: _image, ...withoutCache } = frame
    saveReview(h.readReviews, h.agent.session, { ...review,
      frames: review.frames.map(value => value.id === frame.id ? withoutCache : value) })
  } else vi.spyOn(h.ctx.attachments, 'readImage').mockRejectedValueOnce('cache missing')
  const spawn = vi.spyOn(h.ctx.subprocess, 'spawn')
  await h.run(h.call('revisit', { frame_ids: [frame.id] }), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_REVISIT_IMAGE_MISSING')
  expect(spawn).not.toHaveBeenCalled()
})

it.each(['events', 'revisit'])('does not publish %s after its source changes at the final read', async (method) => {
  const h = await fixture()
  await h.run(h.call('scan'), h.record, undefined)
  const before = JSON.stringify(h.review()), frame = h.review().frames.find(value => value.observation !== undefined)!
  const stat = h.ctx.fs.stat.bind(h.ctx.fs)
  let videoReads = 0
  vi.spyOn(h.ctx.fs, 'stat').mockImplementation(async (...args) => {
    if (args[0].displayPath === h.input && ++videoReads === 2) await appendFile(h.input, 'changed video')
    return await stat(...args)
  })
  const args = method === 'revisit' ? { frame_ids: [frame.id] } : { event_groups: [{ event_id: 'E1', frame_ids: [frame.id],
    actor: '', action: '呈现红色背景', object: '', before: '', after: '', uncertainty: '' }] }
  await h.run(h.call(method, args), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_REVIEW_SOURCE_CHANGED')
  expect(JSON.stringify(h.review())).toBe(before)
})

it('preserves required review output and compacts optional timeline metadata at exact byte budgets', async () => {
  const h = await fixture()
  await h.run(h.call('scan'), h.record, undefined)
  await h.run(h.call('status'), undefined)
  const block = h.results().at(-1)?.content.find(value => value.type === 'text')
  if (block?.type !== 'text') throw Error('Missing review result')
  const { source_timeline_index: _index, ...required } = z.object({ source_timeline_index: z.unknown().optional() })
    .loose().parse(JSON.parse(block.text))
  await h.plugin.dispose()
  const limitedPlugin = h.ctx.plugin(Video, Video.Config({ requireCompleteReview: true, reviewBatchFrames: 2, reviewChunkSeconds: 2,
    reviewCompareMaxBytes: Buffer.byteLength(JSON.stringify(required)) }))
  await limitedPlugin.await()
  await h.run(h.call('status'), undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
  const limited = h.results().at(-1)?.content.find(value => value.type === 'text')
  if (limited?.type !== 'text') throw Error('Missing bounded review result')
  expect(JSON.parse(limited.text)).toEqual(required)
  await limitedPlugin.dispose()
  const { windows: _windows, ...summary } = z.object({ windows: z.array(z.unknown()) }).loose().parse(_index)
  const compact = { ...required, source_timeline_index: { ...summary, index_omitted_for_budget: true } }
  await h.ctx.plugin(Video, Video.Config({ requireCompleteReview: true, reviewBatchFrames: 2, reviewChunkSeconds: 2,
    reviewCompareMaxBytes: Buffer.byteLength(JSON.stringify(compact)) })).await()
  await h.run(h.call('status'), undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
  const reduced = h.results().at(-1)?.content.find(value => value.type === 'text')
  if (reduced?.type !== 'text') throw Error('Missing compact review result')
  expect(JSON.parse(reduced.text)).toEqual(compact)
})

it('finds cuts across the full episode and preserves pending observations through delivery and reload', async () => {
  const h = await fixture()
  await h.run(h.call('scan'), undefined)
  expect(h.results().filter(result => result.isError)).toEqual([])
  expect(h.review()).toMatchObject({ scan_complete: true, scanned_until: 3 })
  expect(h.review().frames.some(frame => frame.reasons.includes('after_cut') && frame.time > 1.5)).toBe(true)
  expect(h.review().frames.some(frame => frame.reasons.includes('closing') && frame.time > 2.5)).toBe(true)
  expect(h.review().frames.filter(frame => frame.exposed)).toHaveLength(2)
  const pending = JSON.stringify(h.review())
  await h.run({ name: 'screenplay_export_docx', args: {} }, undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
  expect(JSON.stringify(h.review())).toBe(pending)
  await h.run(h.record, undefined)
  const recorded = h.review().frames.filter(frame => frame.observation !== undefined).length
  expect(recorded).toBe(2)
  await h.plugin.dispose()
  await h.ctx.plugin(Video, h.config).await()
  expect(h.review().frames.filter(frame => frame.observation !== undefined)).toHaveLength(recorded)
  while (h.review().frames.some(frame => frame.observation === undefined)) await h.run(h.call('next'), h.record, undefined)
  await h.run({ name: 'present', args: { files: [{ path: h.manuscript }] } }, undefined)
  expect(h.results().at(-1)).toMatchObject({ isError: false, content: [{ type: 'text', text: `Presented ${h.manuscript}` }] })
  const updates = h.agent.session.snapshotEvents().filter(event => event.type === 'video/review' && event.data.kind === 'update')
  expect(updates.length).toBeGreaterThan(2)
  await appendFile(h.input, 'source revision')
  await h.run({ name: 'present', args: { files: [{ path: h.manuscript }] } }, undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
  await h.run(h.call('status'), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_REVIEW_SOURCE_CHANGED')
}, 30_000)

it.each([12, 125])('delivers unrelated parent-Session files without reading or changing an old EP47 review with %s recorded frames', async (recorded) => {
  const h = await fixture()
  await h.run(h.call('scan'), undefined)
  const path = join(h.root, 'old-project', 'episodes', '0047', 'episode-0047.mp4')
  const review = { ...h.review(), id: VideoReviewId('old-ep47'), episode: '47', path, source_version: 'old-video-version',
    duration: 125, scanned_until: 125, frames: Array.from({ length: 125 }, (_, index) => ({
      id: `F${String(index + 1).padStart(5, '0')}`, time: index, reasons: ['continuity'], exposed: index < recorded,
      ...index < recorded ? { observation: { visible: '旧项目保存的具体画面观察。', change: '沿用旧项目观察记录。', uncertainty: '' } } : {},
    })) }
  saveReview(h.readReviews, h.agent.session, review)
  const before = JSON.stringify(reviewsOf(h.readReviews, h.agent.session)), stat = h.ctx.fs.stat.bind(h.ctx.fs)
  const reads: string[] = []
  vi.spyOn(h.ctx.fs, 'stat').mockImplementation(async (...args) => {
    reads.push(args[0].displayPath)
    if (args[0].displayPath === path) throw Error('Old video is unavailable')
    return stat(...args)
  })
  const session = h.agent.session.id
  await h.run({ name: 'screenplay_export_docx', args: {} },
    { name: 'present', args: { files: [{ path: h.manuscript }] } }, undefined)
  expect(h.results().slice(-2).map(result => result.isError)).toEqual([false, false])
  expect(h.agent.session.id).toBe(session)
  expect(reads).not.toContain(path)
  expect(JSON.stringify(reviewsOf(h.readReviews, h.agent.session))).toBe(before)
  expect(pendingReview(reviewsOf(h.readReviews, h.agent.session)[path]!)).toBe(125 - recorded)
})

it('closes and reports a legacy review by ID without reading source, transcript or cached images', async () => {
  const h = await fixture()
  await h.run(h.call('scan'), h.record, undefined)
  saveReview(h.readReviews, h.agent.session, { ...h.review(), transcript_reference: {
    path: join(h.root, 'removed-asr.json'), version: 'saved-version', sha256: 'saved-sha',
  } })
  const before = h.review(), initialEvents = h.agent.session.snapshotEvents().filter(event => event.type === 'video/review').length
  expect(before.follow_up).toBeUndefined()
  await rm(h.input)
  const resolvePath = h.ctx.fs.resolve.bind(h.ctx.fs), statPath = h.ctx.fs.stat.bind(h.ctx.fs)
  const resolve = vi.spyOn(h.ctx.fs, 'resolve').mockImplementation(async (...args) => {
    if (args[0] !== h.root) throw Error('No source resolution allowed')
    return resolvePath(...args)
  })
  const stat = vi.spyOn(h.ctx.fs, 'stat').mockImplementation(async (...args) => {
    if (args[0].displayPath !== h.root) throw Error('No source stat allowed')
    return statPath(...args)
  })
  const readBytes = vi.spyOn(h.ctx.fs, 'readBytes').mockRejectedValue(Error('No ASR read allowed'))
  const images = vi.spyOn(h.ctx.attachments, 'readImage').mockRejectedValue(Error('No cached image read allowed'))
  const spawn = vi.spyOn(h.ctx.subprocess, 'spawn')
  const call = (method: string, extra = {}) => ({ name: 'video_inspect', args: { method, review_id: before.id, ...extra } })
  await h.run(call('close', { reason: '当前用途已完成，保留画面缺口。' }), call('close'), call('status'), undefined)
  expect(h.results().slice(-3).map(result => result.isError)).toEqual([false, false, false])
  const output = z.object({}).loose().parse(JSON.parse(h.results().at(-1)!.content.filter(block => block.type === 'text')[0]!.text))
  expect(output).toMatchObject({ follow_up: { status: 'closed', reason: '当前用途已完成，保留画面缺口。' },
    next: 'closed', complete: false, pending: before.frames.length - 2, frames: [], event_groups: [] })
  expect(output).not.toHaveProperty('speech')
  expect(output).not.toHaveProperty('source_timeline_index')
  expect(h.results().slice(-3).every(result => result.content.every(block => block.type === 'text'))).toBe(true)
  expect(h.review()).toEqual({ ...before, follow_up: { status: 'closed', reason: '当前用途已完成，保留画面缺口。' } })
  expect(h.agent.session.snapshotEvents().filter(event => event.type === 'video/review')).toHaveLength(initialEvents + 1)
  expect(resolve.mock.calls.every(([path]) => path === h.root)).toBe(true)
  expect(stat.mock.calls.every(([target]) => target.displayPath === h.root)).toBe(true)
  expect(readBytes).not.toHaveBeenCalled()
  expect(images).not.toHaveBeenCalled()
  expect(spawn).not.toHaveBeenCalled()
  await h.plugin.dispose()
  await h.ctx.plugin(Video, h.config).await()
  expect(h.review().follow_up?.status).toBe('closed')
})

it('closes a removed source by its provider-resolved saved path without changing evidence', async () => {
  const h = await fixture()
  await h.run(h.call('scan'), undefined)
  const before = h.review()
  await mkdir(join(h.root, 'unused'))
  await rm(h.input)
  const stat = vi.spyOn(h.ctx.fs, 'stat')
  await h.run({ name: 'video_inspect', args: { method: 'close', file_path: 'unused/../episode-80.mp4' } }, undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
  expect(h.review()).toEqual({ ...before, follow_up: { status: 'closed' } })
  expect(stat.mock.calls.every(([target]) => target.displayPath === h.root)).toBe(true)
})

it('retains an unresolvable old review when another source has no saved review and still accepts its ID', async () => {
  const h = await fixture(), directory = join(h.root, 'retired-project'), oldSource = join(directory, 'episode-80.mp4')
  await mkdir(directory)
  await copyFile(h.input, oldSource)
  await h.run(h.call('scan', { file_path: oldSource }), undefined)
  const saved = reviewsOf(h.readReviews, h.agent.session), before = saved[oldSource]!
  expect(before).toBeDefined()
  await rm(directory, { recursive: true, force: true })
  await writeFile(directory, 'The former source directory is now a regular file.')
  await expect(h.ctx.fs.resolve(oldSource, { cwd: h.root })).rejects.toMatchObject({ code: 'FS_NOT_FOUND' })
  await h.run({ name: 'video_inspect', args: { method: 'close', file_path: h.input } }, undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_REVIEW_REQUIRED')
  expect(reviewsOf(h.readReviews, h.agent.session)).toBe(saved)
  expect(saved[oldSource]).toBe(before)
  await h.run({ name: 'video_inspect', args: { method: 'status', review_id: before.id } }, undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
  expect(reviewsOf(h.readReviews, h.agent.session)).toBe(saved)
  await h.run({ name: 'video_inspect', args: { method: 'close', review_id: before.id } }, undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
  expect(reviewsOf(h.readReviews, h.agent.session)[oldSource]).toEqual({ ...before, follow_up: { status: 'closed' } })
})

it('requires a review ID when formerly separate saved sources become filesystem aliases', async () => {
  const h = await fixture(), primary = join(h.root, 'primary'), secondary = join(h.root, 'secondary')
  const alias = join(h.root, 'source-alias'), primaryFile = join(primary, 'episode.mp4'), secondaryFile = join(secondary, 'episode.mp4')
  await mkdir(primary)
  await mkdir(secondary)
  await copyFile(h.input, primaryFile)
  await copyFile(h.input, secondaryFile)
  await symlink(primary, alias, process.platform === 'win32' ? 'junction' : 'dir')
  await h.run(h.call('scan', { file_path: primaryFile }), h.call('scan', { file_path: secondaryFile }), undefined)
  const saved = reviewsOf(h.readReviews, h.agent.session), first = saved[primaryFile]!, second = saved[secondaryFile]!
  expect(first.id).not.toBe(second.id)
  const aliasFile = join(alias, 'episode.mp4')
  expect((await h.ctx.fs.resolve(aliasFile)).targetKey).toBe((await h.ctx.fs.resolve(primaryFile)).targetKey)
  await h.run({ name: 'video_inspect', args: { method: 'status', file_path: aliasFile, review_id: first.id } },
    { name: 'video_inspect', args: { method: 'status', file_path: aliasFile } }, undefined)
  expect(h.results().slice(-2).map(result => result.isError)).toEqual([false, false])
  expect(reviewsOf(h.readReviews, h.agent.session)).toBe(saved)
  await rm(secondary, { recursive: true, force: true })
  await symlink(primary, secondary, process.platform === 'win32' ? 'junction' : 'dir')
  expect((await h.ctx.fs.resolve(secondaryFile)).targetKey).toBe((await h.ctx.fs.resolve(primaryFile)).targetKey)
  await h.run({ name: 'video_inspect', args: { method: 'close', file_path: aliasFile } }, undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_REVIEW_SELECTOR')
  expect(reviewsOf(h.readReviews, h.agent.session)).toBe(saved)
  await h.run({ name: 'video_inspect', args: { method: 'close', file_path: aliasFile, review_id: first.id } }, undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
  expect(reviewsOf(h.readReviews, h.agent.session)[primaryFile]).toEqual({ ...first, follow_up: { status: 'closed' } })
  expect(reviewsOf(h.readReviews, h.agent.session)[secondaryFile]).toBe(second)
})

it('accepts matching file path and review ID without changing saved evidence', async () => {
  const h = await fixture()
  await h.run(h.call('scan'), undefined)
  const before = h.review(), saved = reviewsOf(h.readReviews, h.agent.session)
  await h.run({ name: 'video_inspect', args: { method: 'status', file_path: h.input, review_id: before.id } }, undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
  const output = z.object({ review_id: z.string() }).loose().parse(JSON.parse(
    h.results().at(-1)!.content.filter(block => block.type === 'text')[0]!.text))
  expect(output.review_id).toBe(before.id)
  expect(reviewsOf(h.readReviews, h.agent.session)).toBe(saved)
  expect(h.review()).toBe(before)
})

it('finds a saved review through a stable native directory alias without decoding it again', async () => {
  const h = await fixture(), directory = join(h.root, 'physical'), alias = join(h.root, 'stable-alias')
  const physical = join(directory, 'episode-80.mp4')
  await mkdir(directory)
  await copyFile(h.input, physical)
  await symlink(directory, alias, process.platform === 'win32' ? 'junction' : 'dir')
  try {
    await h.run(h.call('scan', { file_path: physical }), undefined)
    const before = reviewsOf(h.readReviews, h.agent.session)[physical]!
    expect(before).toBeDefined()
    const spawn = vi.spyOn(h.ctx.subprocess, 'spawn')
    await h.run({ name: 'video_inspect', args: { method: 'close', file_path: join(alias, 'episode-80.mp4') } }, undefined)
    expect(h.results().at(-1)?.isError).toBe(false)
    expect(reviewsOf(h.readReviews, h.agent.session)).toEqual({ [physical]: { ...before, follow_up: { status: 'closed' } } })
    expect(spawn).not.toHaveBeenCalled()
  } finally { await unlink(alias) }
})

it('requires a review ID for recovered records behind stable native directory aliases', async () => {
  const h = await fixture(), directory = join(h.root, 'physical')
  const physical = join(directory, 'episode-80.mp4'), aliases: string[] = []
  await mkdir(directory)
  await copyFile(h.input, physical)
  try {
    for (const name of ['saved-alias', 'query-alias']) {
      const alias = join(h.root, name)
      await symlink(directory, alias, process.platform === 'win32' ? 'junction' : 'dir')
      aliases.push(alias)
    }
    await h.run(h.call('scan', { file_path: physical }), undefined)
    const first = reviewsOf(h.readReviews, h.agent.session)[physical]!
    expect(first).toBeDefined()
    const secondPath = join(aliases[0]!, 'episode-80.mp4')
    const second = { ...first, id: VideoReviewId('recovered-stable-provider-alias'), path: secondPath }
    saveReview(h.readReviews, h.agent.session, second)
    const recovered = reviewsOf(h.readReviews, h.agent.session), queryPath = join(aliases[1]!, 'episode-80.mp4')
    const spawn = vi.spyOn(h.ctx.subprocess, 'spawn')
    await h.run({ name: 'video_inspect', args: { method: 'close', file_path: queryPath } }, undefined)
    expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_REVIEW_SELECTOR')
    expect(h.results().at(-1)?.isError).toBe(true)
    expect(reviewsOf(h.readReviews, h.agent.session)).toBe(recovered)
    expect(recovered[physical]).toBe(first)
    expect(recovered[secondPath]).toEqual(second)
    await h.run({ name: 'video_inspect', args: { method: 'close', file_path: queryPath, review_id: first.id } }, undefined)
    expect(h.results().at(-1)?.isError).toBe(false)
    expect(reviewsOf(h.readReviews, h.agent.session)).toEqual({
      [physical]: { ...first, follow_up: { status: 'closed' } }, [secondPath]: second,
    })
    expect(spawn).not.toHaveBeenCalled()
  } finally { for (const alias of aliases.toReversed()) await unlink(alias) }
})

it('accepts one file path that resolves to the selected saved review', async () => {
  const h = await fixture()
  await h.run(h.call('scan'), undefined)
  const before = h.review(), saved = reviewsOf(h.readReviews, h.agent.session)
  expect(before).toBeDefined()
  await h.run({ name: 'video_inspect', args: { method: 'status', file_path: h.input, review_id: before.id } }, undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
  expect(reviewsOf(h.readReviews, h.agent.session)).toBe(saved)
  expect(h.review()).toBe(before)
})

it('requires a review ID when native directory aliases identify one source through two saved records', async () => {
  const h = await fixture(), physical = join(h.root, 'physical'), file = join(physical, 'episode-80.mp4')
  await mkdir(physical)
  await copyFile(h.input, file)
  const savedAlias = join(h.root, 'saved-alias'), queryAlias = join(h.root, 'query-alias')
  for (const alias of [savedAlias, queryAlias]) await symlink(physical, alias, process.platform === 'win32' ? 'junction' : 'dir')
  try {
    await h.run(h.call('scan', { file_path: file }), undefined)
    const first = reviewsOf(h.readReviews, h.agent.session)[file]!
    expect(first).toBeDefined()
    const secondPath = join(savedAlias, 'episode-80.mp4')
    saveReview(h.readReviews, h.agent.session, { ...first, id: VideoReviewId('native-alias-second'), path: secondPath })
    const recovered = reviewsOf(h.readReviews, h.agent.session), queryPath = join(queryAlias, 'episode-80.mp4')
    expect(recovered[queryPath]).toBeUndefined()
    const spawn = vi.spyOn(h.ctx.subprocess, 'spawn')
    await h.run({ name: 'video_inspect', args: { method: 'close', file_path: queryPath } }, undefined)
    expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_REVIEW_SELECTOR')
    expect(h.results().at(-1)?.isError).toBe(true)
    expect(reviewsOf(h.readReviews, h.agent.session)).toBe(recovered)
    await h.run({ name: 'video_inspect', args: { method: 'close', file_path: queryPath, review_id: first.id } }, undefined)
    expect(h.results().at(-1)?.isError).toBe(false)
    expect(reviewsOf(h.readReviews, h.agent.session)).toEqual({
      [file]: { ...first, follow_up: { status: 'closed' } }, [secondPath]: recovered[secondPath],
    })
    expect(spawn).not.toHaveBeenCalled()
  } finally { for (const alias of [queryAlias, savedAlias]) await unlink(alias) }
})

it.skipIf(process.platform === 'win32')('passes symlink-parent traversal to the filesystem provider before probing the source', async () => {
  const h = await fixture(), physical = join(h.root, 'physical', 'episode-80.mp4')
  await mkdir(join(h.root, 'physical', 'nested'), { recursive: true })
  await copyFile(h.input, physical)
  await appendFile(physical, 'distinct physical video')
  await symlink('physical/nested', join(h.root, 'link'), 'dir')
  expect(await readFile(physical)).not.toEqual(await readFile(h.input))
  const spawn = vi.spyOn(h.ctx.subprocess, 'spawn')
  await h.run({ name: 'video_inspect', args: { method: 'metadata', file_path: 'link/../episode-80.mp4' } }, undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
  expect(spawn.mock.calls.some(([spec]) => spec.argv.includes(physical))).toBe(true)
  expect(spawn.mock.calls.some(([spec]) => spec.argv.includes(h.input))).toBe(false)
})

it.skipIf(process.platform === 'win32')('matches review IDs against provider-resolved identities and rejects a lexical sibling', async () => {
  const h = await fixture(), physical = join(h.root, 'physical', 'episode-80.mp4')
  await mkdir(join(h.root, 'physical', 'nested'), { recursive: true })
  await copyFile(h.input, physical)
  await symlink('physical/nested', join(h.root, 'link'), 'dir')
  await h.run(h.call('scan', { file_path: physical }), undefined)
  const before = reviewsOf(h.readReviews, h.agent.session)[physical]!
  expect(before).toBeDefined()
  await h.run({ name: 'video_inspect', args: { method: 'status', review_id: before.id,
    file_path: 'link/../episode-80.mp4' } }, undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
  expect(reviewsOf(h.readReviews, h.agent.session)[physical]).toBe(before)
  await h.run({ name: 'video_inspect', args: { method: 'timeline', review_id: before.id,
    file_path: 'link/../episode-80.mp4' } }, undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
  await h.run({ name: 'video_inspect', args: { method: 'close', review_id: before.id,
    file_path: h.input } }, undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_REVIEW_SELECTOR')
  const retained = reviewsOf(h.readReviews, h.agent.session)[physical]
  await rm(physical)
  const stat = vi.spyOn(h.ctx.fs, 'stat')
  await h.run({ name: 'video_inspect', args: { method: 'close', file_path: 'link/../episode-80.mp4' } }, undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
  expect(reviewsOf(h.readReviews, h.agent.session)[physical]).toEqual({ ...retained, follow_up: { status: 'closed' } })
  expect(stat.mock.calls.every(([target]) => target.displayPath === h.root)).toBe(true)
})

it.skipIf(process.platform === 'win32')('requires a review ID when provider aliases identify multiple saved records', async () => {
  const h = await fixture(), physical = join(h.root, 'physical', 'episode-80.mp4')
  await mkdir(join(h.root, 'physical', 'nested'), { recursive: true })
  await copyFile(h.input, physical)
  await symlink('physical/nested', join(h.root, 'link'), 'dir')
  await h.run(h.call('scan', { file_path: physical }), undefined)
  const first = reviewsOf(h.readReviews, h.agent.session)[physical]!
  const secondPath = `${h.root}/link/../episode-80.mp4`
  saveReview(h.readReviews, h.agent.session, { ...first, id: VideoReviewId('second-provider-alias'), path: secondPath })
  const alias = 'physical/nested/../episode-80.mp4'
  await h.run({ name: 'video_inspect', args: { method: 'close', file_path: alias } }, undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_REVIEW_SELECTOR')
  expect(reviewsOf(h.readReviews, h.agent.session)[physical]?.follow_up).toBeUndefined()
  expect(reviewsOf(h.readReviews, h.agent.session)[secondPath]?.follow_up).toBeUndefined()
  await h.run({ name: 'video_inspect', args: { method: 'close', file_path: alias, review_id: first.id } }, undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
  expect(reviewsOf(h.readReviews, h.agent.session)[physical]?.follow_up?.status).toBe('closed')
  expect(reviewsOf(h.readReviews, h.agent.session)[secondPath]?.follow_up).toBeUndefined()
})

it('reopens only the saved source revision and keeps repeated lifecycle operations idempotent', async () => {
  const h = await fixture()
  await h.run(h.call('scan'), h.record, undefined)
  const before = h.review(), call = (method: string) => ({ name: 'video_inspect', args: { method, review_id: before.id } })
  await h.run(call('close'), undefined)
  const closedEvents = h.agent.session.snapshotEvents().filter(event => event.type === 'video/review').length
  await h.run(call('reopen'), call('reopen'), undefined)
  expect(h.results().slice(-2).map(result => result.isError)).toEqual([false, false])
  expect(h.review()).toEqual({ ...before, follow_up: { status: 'active' } })
  expect(h.agent.session.snapshotEvents().filter(event => event.type === 'video/review')).toHaveLength(closedEvents + 1)
  await h.run(call('close'), undefined)
  const closed = h.review()
  await appendFile(h.input, 'new source revision')
  await h.run(call('reopen'), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_REVIEW_SOURCE_CHANGED')
  expect(h.review()).toBe(closed)
  await h.run(call('scan'), undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
  expect(h.review().id).not.toBe(before.id)
  expect(h.review().follow_up).toBeUndefined()
  expect(h.review().frames.every(frame => frame.observation === undefined)).toBe(true)
})

it('does not guess another review when selectors are missing, unknown, ambiguous or conflicting', async () => {
  const h = await fixture()
  await h.run(h.call('scan'), undefined)
  const before = h.review()
  const calls = [
    { method: 'close' },
    { method: 'status', review_id: 'missing', file_path: h.input },
    { method: 'close', review_id: before.id, file_path: join(h.root, 'other.mp4') },
  ]
  await h.run(...calls.map(args => ({ name: 'video_inspect', args })), undefined)
  expect(h.results().slice(-3).map(result => result.isError)).toEqual([true, true, true])
  expect(h.review()).toBe(before)
  saveReview(h.readReviews, h.agent.session, { ...before, path: join(h.root, 'duplicate.mp4') })
  await h.run({ name: 'video_inspect', args: { method: 'close', review_id: before.id } }, undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_REVIEW_ID')
  expect(h.review()).toBe(before)
})

it('keeps a closed review closed during explicit observation, image admission and legacy progress saves', async () => {
  const h = await fixture()
  await h.run(h.call('scan'), h.record, undefined)
  const id = h.review().id
  await h.run({ name: 'video_inspect', args: { method: 'close', review_id: id } }, undefined)
  const before = h.review(), note = before.follow_up
  await h.run(h.call('next'), h.record, undefined)
  expect(h.results().slice(-2).map(result => result.isError)).toEqual([false, false])
  expect(h.review().frames.filter(frame => frame.observation !== undefined)).toHaveLength(4)
  expect(h.review().follow_up).toEqual(note)
  const { follow_up: _followUp, ...legacy } = h.review()
  saveReview(h.readReviews, h.agent.session, { ...legacy, scanned_until: legacy.scanned_until + 1 })
  expect(h.review().follow_up).toEqual(note)
  const output = z.object({}).loose().parse(JSON.parse(h.results().at(-1)!.content.filter(block => block.type === 'text')[0]!.text))
  expect(output).toMatchObject({ follow_up: { status: 'closed' }, next: 'closed' })
})

it('retains an explicit close committed while the image request is finishing', async () => {
  const h = await fixture()
  await h.run(h.call('scan'), h.record, undefined)
  const before = h.review(), stream = h.adapter.stream.bind(h.adapter)
  vi.spyOn(h.adapter, 'stream').mockImplementation(async function* (options) {
    for await (const chunk of stream(options)) {
      if (chunk.type === 'finish') saveReview(h.readReviews, h.agent.session,
        { ...h.review(), follow_up: { status: 'closed', reason: '当前用途已完成。' } })
      yield chunk
    }
  })
  await h.run(h.call('next'), undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
  expect(h.review().follow_up).toEqual({ status: 'closed', reason: '当前用途已完成。' })
  expect(h.review().frames.filter(frame => frame.exposed).length).toBeGreaterThan(before.frames.filter(frame => frame.exposed).length)
  expect(h.review().frames.filter(frame => frame.observation !== undefined)).toHaveLength(2)
})

it('keeps completed evidence report bytes and paths unchanged through close, reads and reopen', async () => {
  const h = await fixture()
  await h.run(h.call('scan'), h.record, undefined)
  while (pendingReview(h.review()) > 0) await h.run(h.call('next'), h.record, undefined)
  const report = reportPath(h), contents = await readFile(report, 'utf8'), frames = h.review().frames
  const call = (method: string) => ({ name: 'video_inspect', args: { method, review_id: h.review().id } })
  await h.run(call('close'), h.call('status'), undefined)
  expect(h.results().slice(-2).map(result => result.isError)).toEqual([false, false])
  expect(reportPath(h)).toBe(report)
  expect(await readFile(report, 'utf8')).toBe(contents)
  expect(h.review().follow_up?.status).toBe('closed')
  await h.run(call('reopen'), h.call('status'), undefined)
  expect(h.results().slice(-2).map(result => result.isError)).toEqual([false, false])
  expect(reportPath(h)).toBe(report)
  expect(await readFile(report, 'utf8')).toBe(contents)
  expect(h.review().frames).toEqual(frames)
  expect(contents).not.toContain('follow_up')
})

it('renders legacy saved tool results with active follow-up without adding approval state', async () => {
  const h = await fixture()
  const result = JSON.stringify({ review_id: 'legacy-review', episode: '47', total: 125, recorded: 12, pending: 113,
    complete: false, frames: [] })
  const tool = h.ctx.tools.get('video_inspect')
  expect(tool?.output.presentationMeta?.({}, result)).toMatchObject({ follow_up: { status: 'active' }, pending: 113, complete: false })
  const rendered = tool?.output.render({}, result)
  expect(JSON.stringify(rendered)).toContain('active')
})

it('refuses unseen frame claims, caller-selected frame budgets, and failed image requests', async () => {
  const h = await fixture()
  await h.run(h.call('scan'), 'fail')
  expect(h.review().frames.some(frame => frame.exposed)).toBe(false)
  await h.run(h.call('observe', { observations: [{ frame_id: h.review().frames.at(-1)!.id,
    visible: '画面中有一名站立的人物。', change: '人物进入。', uncertainty: '' }] }), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_FRAME_NOT_VIEWED')
  await h.run(h.call('next', { frame_count: 1 }), undefined)
  expect(h.results().at(-1)?.isError).toBe(true)
  expect(h.review().frames.every(frame => frame.observation === undefined)).toBe(true)
}, 30_000)

it('compares recorded observations with the actual draft without completing pending images or requiring comparison for delivery', async () => {
  const h = await fixture()
  await h.run(h.call('scan'), h.record, undefined)
  const before = JSON.stringify(h.review())
  const observed: string[] = []
  h.ctx.on('fs/observed', (target, _observation, actor) => { if (actor !== undefined) observed.push(target.displayPath) })
  await h.run(h.call('compare', { draft_path: h.manuscript }), undefined)
  const result = h.results().at(-1)!
  expect(result.isError).toBe(false)
  const block = result.content.find(block => block.type === 'text')!
  if (block.type !== 'text') throw Error('Missing comparison')
  const { comparison } = z.object({ comparison: z.object({ advisory: z.boolean(), semantic_assessment: z.string(),
    observation_scope: z.string(), observations: z.array(z.unknown()), checks: z.string(),
    draft: z.object({ path: z.string(), sha256: z.string(), numbered_text: z.string() }) }) }).parse(JSON.parse(block.text))
  expect(comparison).toMatchObject({ advisory: true, semantic_assessment: 'not_performed',
    observation_scope: 'recorded_frames_only', draft: { path: h.manuscript } })
  expect(comparison.observations).toHaveLength(2)
  expect(comparison.draft.numbered_text).toContain('2: ▲红色背景切换为蓝色背景。')
  expect(comparison.checks).toContain('无对白反应')
  expect(comparison.checks).toContain('切镜不等于换场')
  expect(JSON.stringify(h.review())).toBe(before)
  expect(observed).toContain(h.manuscript)
  expect(result.content.filter(block => block.type === 'image')).toHaveLength(0)
  await appendFile(h.manuscript, '甲（低声）：等一下。\n')
  await h.run(h.call('compare', { draft_path: h.manuscript }), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('等一下')
  expect(JSON.stringify(h.results().at(-1))).not.toContain(comparison.draft.sha256)
  while (h.review().frames.some(frame => frame.observation === undefined)) await h.run(h.call('next'), h.record, undefined)
  await h.run({ name: 'present', args: { files: [{ path: h.manuscript }] } }, undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
}, 30_000)

it('returns the source window index from scan and status only, and cached original image blocks without extraction or observation changes', async () => {
  const h = await fixture({ config: { reviewTimelineWindowSeconds: 1 } })
  const transcript = join(h.root, 'timeline-asr.json')
  await writeFile(transcript, JSON.stringify([{ start: 0, end: 1, text: '先别走。', speaker_id: '1' }]))
  await h.run(h.call('scan', { transcript_path: transcript }), h.record, undefined)
  const [scanned, observed] = h.results().slice(-2).map(result => result.content.find(block => block.type === 'text'))
  if (scanned?.type !== 'text' || observed?.type !== 'text') throw Error('Missing scan or observation result')
  expect(JSON.parse(scanned.text)).toMatchObject({ source_timeline_index: {
    available: true, total_windows: 3, scan_complete: true, pending_frames: h.review().frames.length,
    speech_status: 'available', speech_segment_count: 1,
    windows: [{ window_id: 'W00001', speech_segment_ids: ['S00001'] }, { window_id: 'W00002' }, { window_id: 'W00003' }],
  } })
  expect(JSON.parse(observed.text)).not.toHaveProperty('source_timeline_index')
  await h.run(h.call('status'), undefined)
  const status = h.results().at(-1)?.content.find(block => block.type === 'text')
  if (status?.type !== 'text') throw Error('Missing status result')
  expect(JSON.parse(status.text)).toMatchObject({ source_timeline_index: { pending_frames: h.review().frames.length - 2,
    windows: [{ window_id: 'W00001' }, { window_id: 'W00002' }, { window_id: 'W00003' }] } })
  const recorded = h.review().frames.find(value => value.observation !== undefined)!
  await h.run(h.call('revisit', { frame_ids: [recorded.id] }), h.call('events', { event_groups: [] }), h.call('next'), undefined)
  for (const result of h.results().slice(-3)) {
    const text = result.content.find(block => block.type === 'text')
    if (text?.type !== 'text') throw Error('Missing follow-up result')
    expect(result.isError).toBe(false)
    expect(JSON.parse(text.text)).not.toHaveProperty('source_timeline_index')
  }
  const before = JSON.stringify(h.review()), options = { windowSeconds: 1, maxTranscriptBytes: 4096,
    maxBytes: 100_000, maxFrames: 2 }
  const summary = Video.videoReviewSummaries(h.readReviews, h.agent.session)[0]!
  expect(summary).toMatchObject({ path: h.input, transcript_reference: { path: transcript } })
  const frame = h.review().frames.find(value => value.observation !== undefined)!
  const extraction = vi.spyOn(h.ctx.subprocess, 'spawn')
  const result = await Video.readVideoSourceTimeline(h.ctx, h.agent.session, summary.review_id,
    { ...options, frameIds: [frame.id] },
    new AbortController().signal, h.readReviews)
  expect(result.timeline.speech?.segments[0]?.text).toBe('先别走。')
  expect(result.timeline.windows).toHaveLength(3)
  expect(result.content.filter(block => block.type === 'image')).toHaveLength(1)
  expect(result.content.some(block => block.type === 'text' && block.text.startsWith('VIDEO_FRAME '))).toBe(true)
  expect(extraction).not.toHaveBeenCalled()
  expect(JSON.stringify(h.review())).toBe(before)
  await h.run(h.call('timeline', { timeline_start_seconds: 1, timeline_end_seconds: 2 }), undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
  const timelineText = h.results().at(-1)?.content.find(block => block.type === 'text')
  if (timelineText?.type !== 'text') throw Error('Missing source timeline')
  expect(JSON.parse(timelineText.text)).toMatchObject({ source_timeline: { scope: { full_episode: false } } })
  expect(JSON.stringify(h.review())).toBe(before)
}, 30_000)

it('omits bulky timeline windows when the compact index exactly fits the result budget', async () => {
  const h = await fixture()
  await h.run(h.call('scan'), undefined)
  await h.run(h.call('status'), undefined)
  const block = h.results().at(-1)!.content.find(value => value.type === 'text')!
  if (block.type !== 'text') throw Error('Missing review status')
  const full = z.object({ source_timeline_index: z.object({ windows: z.array(z.unknown()),
    index_omitted_for_budget: z.boolean() }).loose() }).loose().parse(JSON.parse(block.text))
  const { windows: _windows, ...index } = full.source_timeline_index
  const compactBytes = Buffer.byteLength(JSON.stringify({ ...full,
    source_timeline_index: { ...index, index_omitted_for_budget: true } }))
  expect(Buffer.byteLength(block.text)).toBeGreaterThan(compactBytes)
  await h.plugin.dispose()
  await h.ctx.plugin(Video, Video.Config({ requireCompleteReview: true, reviewBatchFrames: 2,
    reviewChunkSeconds: 2, reviewCompareMaxBytes: compactBytes })).await()
  await h.run(h.call('status'), undefined)
  const limited = h.results().at(-1)!.content.find(value => value.type === 'text')!
  if (limited.type !== 'text') throw Error('Missing compact review status')
  const compact = z.object({ source_timeline_index: z.object({ index_omitted_for_budget: z.boolean() }).loose() })
    .parse(JSON.parse(limited.text)).source_timeline_index
  expect(compact.index_omitted_for_budget).toBe(true)
  expect(compact).not.toHaveProperty('windows')
}, 30_000)

it('keeps source timeline failures advisory and refuses stale sources, missing cache and oversized full results', async () => {
  const h = await fixture()
  const transcript = join(h.root, 'timeline-asr.json')
  await writeFile(transcript, JSON.stringify([{ start: 0, end: 1, text: '原台词。', speaker_id: '1' }]))
  await h.run(h.call('scan', { transcript_path: transcript }), h.record, undefined)
  const id = h.review().id, frame = h.review().frames.find(value => value.observation !== undefined)!
  const options = { windowSeconds: 1, maxTranscriptBytes: 4096, maxBytes: 100_000, maxFrames: 1 }
  const read = (extra = {}) => Video.readVideoSourceTimeline(h.ctx, h.agent.session, id,
    { ...options, ...extra }, new AbortController().signal, h.readReviews)
  await expect(read({ frameIds: [frame.id], startSeconds: 2, endSeconds: 3 })).rejects.toThrow('VIDEO_TIMELINE_FRAME')
  await expect(read({ frameIds: [frame.id, frame.id] })).rejects.toThrow('VIDEO_TIMELINE_IMAGES')
  await expect(read({ maxBytes: 1 })).rejects.toThrow('VIDEO_TIMELINE_SIZE')
  await writeFile(transcript, JSON.stringify([{ start: 0, end: 1, text: '新台词。' }]))
  const stale = await read()
  expect(stale.timeline.speech).toBeUndefined()
  expect(stale.timeline.speech_unavailable).toBeDefined()
  expect(JSON.stringify(stale)).not.toContain('新台词')
  const cached = vi.spyOn(h.ctx.attachments, 'readImage').mockRejectedValueOnce(Error('missing cache'))
  await expect(read({ frameIds: [frame.id] })).rejects.toThrow('VIDEO_REVISIT_IMAGE_MISSING')
  cached.mockRestore()
  await appendFile(h.input, 'changed source')
  await expect(read()).rejects.toThrow('VIDEO_REVIEW_SOURCE_CHANGED')
  expect(h.review().frames.at(-1)?.observation).toBeUndefined()
}, 30_000)

it('returns same-directory successful-read ASR candidates and cached images when scan omitted an explicit transcript', async () => {
  const h = await fixture(), transcript = join(h.root, 'candidate-asr.json')
  await writeFile(transcript, JSON.stringify([{ start: 1, end: 2, text: '先放下茶杯。', speaker_id: '1' }]))
  await h.run(h.call('scan'), h.record, undefined)
  const before = JSON.stringify(h.review()), frame = h.review().frames.find(value => value.observation !== undefined)!
  const result = await Video.readVideoSourceTimeline(h.ctx, h.agent.session, h.review().id,
    { windowSeconds: 1, maxTranscriptBytes: 4096, maxBytes: 100_000, maxFrames: 1, frameIds: [frame.id],
      transcriptCandidates: { taskStartSeq: SessionSeq(0), reads: [{ path: transcript,
        readCallId: ToolCallId('successful-read'), readResultSeq: SessionSeq(1) },
      { path: join(h.root, 'missing.json'), readCallId: ToolCallId('missing-read'), readResultSeq: SessionSeq(2) }] } }, new AbortController().signal, h.readReviews)
  expect(result.timeline.transcript_resolution).toMatchObject({ kind: 'successful_read_candidate', same_source_verified: false,
    reference: { path: transcript }, read_receipts: [{ readCallId: 'successful-read' }] })
  expect(result.timeline.speech?.segments[0]?.text).toBe('先放下茶杯。')
  expect(result.content.filter(block => block.type === 'image')).toHaveLength(1)
  expect(JSON.stringify(h.review())).toBe(before)
  expect(h.review().transcript_reference).toBeUndefined()
}, 30_000)

it.each(['explicit', 'candidate'])('drops %s ASR that changes while cached frames are read without resubmitting transcription or changing observations', async (association) => {
  const h = await fixture(), transcript = join(h.root, 'timeline-asr.json')
  await writeFile(transcript, JSON.stringify([{ start: 0, end: 1, text: '旧台词。', speaker_id: '1' }]))
  await h.run(h.call('scan', association === 'explicit' ? { transcript_path: transcript } : {}), h.record, undefined)
  const before = JSON.stringify(h.review()), frame = h.review().frames.find(value => value.observation !== undefined)!
  const original = h.ctx.attachments.readImage.bind(h.ctx.attachments)
  vi.spyOn(h.ctx.attachments, 'readImage').mockImplementation(async (...args) => {
    const image = await original(...args)
    await writeFile(transcript, JSON.stringify([{ start: 0, end: 1, text: '新台词。' }]))
    return image
  })
  const result = await Video.readVideoSourceTimeline(h.ctx, h.agent.session, h.review().id,
    { windowSeconds: 1, maxTranscriptBytes: 4096, maxBytes: 100_000, maxFrames: 1, frameIds: [frame.id],
      transcriptCandidates: { taskStartSeq: SessionSeq(0), reads: [{ path: transcript,
        readCallId: ToolCallId('successful-read'), readResultSeq: SessionSeq(1) },
      { path: join(h.root, 'missing.json'), readCallId: ToolCallId('missing-read'), readResultSeq: SessionSeq(2) }] } }, new AbortController().signal, h.readReviews)
  expect(result.timeline.speech).toBeUndefined()
  expect(result.timeline.speech_unavailable?.reason).toContain('VIDEO_TRANSCRIPT_CHANGED')
  expect(result.timeline.transcript_resolution?.kind).toBe(association === 'explicit' ? 'explicit_reference' : 'unavailable')
  expect(result.content.filter(block => block.type === 'image')).toHaveLength(1)
  expect(JSON.stringify(result)).not.toContain('旧台词')
  expect(JSON.stringify(result)).not.toContain('新台词')
  expect(JSON.stringify(h.review())).toBe(before)
}, 30_000)

it('rejects an unknown or cancelled source timeline and an uncached selected frame', async () => {
  const h = await fixture()
  await h.run(h.call('scan'), h.record, undefined)
  expect(Video.videoReviewSummaries(h.readReviews, h.agent.session)[0]).not.toHaveProperty('transcript_reference')
  const frame = h.review().frames.find(value => value.observation !== undefined)!
  const options = { windowSeconds: 1, maxTranscriptBytes: 4096, maxBytes: 100_000, maxFrames: 1, frameIds: [frame.id] }
  const signal = new AbortController().signal
  await expect(Video.readVideoSourceTimeline(h.ctx, h.agent.session, VideoReviewId('missing'), options, signal, h.readReviews))
    .rejects.toThrow('VIDEO_TIMELINE_REVIEW')
  const cancelled = new AbortController()
  cancelled.abort()
  await expect(Video.readVideoSourceTimeline(h.ctx, h.agent.session, h.review().id, options, cancelled.signal, h.readReviews))
    .rejects.toMatchObject({ name: 'AbortError' })
  const review = h.review(), { image: _image, ...uncached } = frame
  h.agent.session.append('video/review', { kind: 'update', path: h.input, id: review.id, frames: [uncached],
    frame_count: review.frames.length, scanned_until: review.scanned_until, scan_complete: review.scan_complete })
  await expect(Video.readVideoSourceTimeline(h.ctx, h.agent.session, h.review().id, options, signal, h.readReviews))
    .rejects.toThrow('VIDEO_REVISIT_IMAGE_MISSING')
}, 30_000)

it('reports non-Error cache and transcript freshness failures without substituting speech', async () => {
  const h = await fixture(), transcript = join(h.root, 'timeline-asr.json')
  await writeFile(transcript, JSON.stringify([{ start: 0, end: 1, text: '原台词。' }]))
  await h.run(h.call('scan', { transcript_path: transcript }), h.record, undefined)
  const frame = h.review().frames.find(value => value.observation !== undefined)!
  const options = { windowSeconds: 1, maxTranscriptBytes: 4096, maxBytes: 100_000, maxFrames: 1, frameIds: [frame.id] }
  const read = () => Video.readVideoSourceTimeline(h.ctx, h.agent.session, h.review().id, options,
    new AbortController().signal, h.readReviews)
  const originalImage = h.ctx.attachments.readImage.bind(h.ctx.attachments)
  const cacheSpy = vi.spyOn(h.ctx.attachments, 'readImage').mockRejectedValueOnce('cache offline')
  await expect(read()).rejects.toThrow('cache offline')
  cacheSpy.mockRestore()
  let afterImage = false
  vi.spyOn(h.ctx.attachments, 'readImage').mockImplementation(async (...args) => {
    const image = await originalImage(...args)
    afterImage = true
    return image
  })
  const originalStat = h.ctx.fs.stat.bind(h.ctx.fs)
  let failure: string | Error = 'ASR freshness unavailable'
  vi.spyOn(h.ctx.fs, 'stat').mockImplementation((target, signal) => {
    if (target.displayPath === transcript && afterImage) throw failure
    return originalStat(target, signal)
  })
  const result = await read()
  expect(result.timeline.speech).toBeUndefined()
  expect(result.timeline.speech_unavailable?.reason).toContain('ASR freshness unavailable')
  expect(result.timeline.transcript_resolution?.kind).toBe('explicit_reference')
  afterImage = false
  failure = Error('ASR freshness failed')
  expect((await read()).timeline.speech_unavailable?.reason).toContain('ASR freshness failed')
}, 30_000)

it('retains unavailable candidate diagnostics when a valid ASR changes during image reading', async () => {
  const h = await fixture(), transcript = join(h.root, 'candidate-asr.json')
  await writeFile(transcript, JSON.stringify([{ start: 0, end: 1, text: '原台词。' }]))
  await writeFile(join(h.root, 'invalid-asr.json'), '{}')
  await h.run(h.call('scan'), h.record, undefined)
  const frame = h.review().frames.find(value => value.observation !== undefined)!
  const originalImage = h.ctx.attachments.readImage.bind(h.ctx.attachments)
  vi.spyOn(h.ctx.attachments, 'readImage').mockImplementation(async (...args) => {
    const image = await originalImage(...args)
    await writeFile(transcript, JSON.stringify([{ start: 0, end: 1, text: '变化后的台词。' }]))
    return image
  })
  const result = await Video.readVideoSourceTimeline(h.ctx, h.agent.session, h.review().id,
    { windowSeconds: 1, maxTranscriptBytes: 4096, maxBytes: 100_000, maxFrames: 1, frameIds: [frame.id],
      transcriptCandidates: { taskStartSeq: SessionSeq(0), reads: [
        { path: transcript, readCallId: ToolCallId('valid-read'), readResultSeq: SessionSeq(1) },
        { path: join(h.root, 'invalid-asr.json'), readCallId: ToolCallId('invalid-read'), readResultSeq: SessionSeq(2) },
      ] } }, new AbortController().signal, h.readReviews)
  expect(result.timeline.speech).toBeUndefined()
  expect(result.timeline.transcript_resolution?.kind).toBe('unavailable')
  expect(result.timeline.transcript_resolution?.diagnostics).toMatchObject([
    { status: 'unavailable' },
    { status: 'unavailable' },
  ])
  expect(result.timeline.transcript_resolution?.diagnostics[0]?.reason).toContain('VIDEO_TRANSCRIPT_CHANGED')
}, 30_000)

it('keeps completed ASR reports distinct and reports a stale saved digest or non-Error read failure', async () => {
  const h = await fixture(), transcript = join(h.root, 'saved-asr.json')
  await writeFile(transcript, JSON.stringify([{ start: 0, end: 1, text: '先别走。' }]))
  await h.run(h.call('scan', { transcript_path: transcript }), h.record, undefined)
  while (h.review().frames.some(frame => frame.observation === undefined)) await h.run(h.call('next'), h.record, undefined)
  await h.run(h.call('status'), undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
  await h.run(h.call('status', { transcript_path: h.root }), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_TRANSCRIPT_SIZE')
  const reference = h.review().transcript_reference!
  saveReview(h.readReviews, h.agent.session, { ...h.review(), transcript_reference: { ...reference, sha256: 'wrong-digest' } })
  await h.run(h.call('status'), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_TRANSCRIPT_CHANGED')
  const originalResolve = h.ctx.fs.resolve.bind(h.ctx.fs)
  vi.spyOn(h.ctx.fs, 'resolve').mockImplementation((path, options) => {
    if (path === transcript) throw 'ASR path unavailable'
    return originalResolve(path, options)
  })
  await h.run(h.call('status'), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('ASR path unavailable')
}, 30_000)

it('rejects a video revision changed during a speech description, timeline or event update', async () => {
  const h = await fixture(), transcript = join(h.root, 'saved-asr.json')
  await writeFile(transcript, JSON.stringify([{ start: 0, end: 1, text: '先别走。' }]))
  await h.run(h.call('scan', { transcript_path: transcript }), h.record, undefined)
  const stat = h.ctx.fs.stat.bind(h.ctx.fs)
  const changedDuring = async (method: 'status' | 'timeline' | 'events', changedAfter = 1) => {
    let sourceReads = 0
    const spy = vi.spyOn(h.ctx.fs, 'stat').mockImplementation(async (target, signal) => {
      const current = await stat(target, signal)
      return target.displayPath === h.input && ++sourceReads > changedAfter && current !== undefined
        ? { ...current, version: FsVersion('changed') } : current
    })
    try {
      await h.run(h.call(method, method === 'events' ? { event_groups: [] } : {}), undefined)
      expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_REVIEW_SOURCE_CHANGED')
    } finally { spy.mockRestore() }
  }
  await changedDuring('status')
  await changedDuring('timeline')
  await changedDuring('events', 2)
}, 30_000)

it('returns a compact source-timeline index when the full index exceeds the response budget', async () => {
  const h = await fixture()
  await h.run(h.call('scan'), h.record, undefined)
  await h.run(h.call('status'), undefined)
  const block = h.results().at(-1)?.content.find(value => value.type === 'text')
  if (block?.type !== 'text') throw Error('Missing review status')
  const complete = z.object({ source_timeline_index: z.object({ windows: z.array(z.unknown()),
    index_omitted_for_budget: z.boolean() }).loose() }).loose().parse(JSON.parse(block.text))
  const { windows, ...compact } = complete.source_timeline_index
  expect(windows.length).toBeGreaterThan(0)
  const reducedBytes = Buffer.byteLength(JSON.stringify({ ...complete, source_timeline_index: {
    ...compact, index_omitted_for_budget: true,
  } }))
  expect(reducedBytes).toBeLessThan(Buffer.byteLength(block.text))
  await h.plugin.dispose()
  await h.ctx.plugin(Video, Video.Config({ requireCompleteReview: true, reviewBatchFrames: 2,
    reviewChunkSeconds: 2, reviewCompareMaxBytes: reducedBytes })).await()
  await h.run(h.call('status'), undefined)
  const bounded = h.results().at(-1)?.content.find(value => value.type === 'text')
  if (bounded?.type !== 'text') throw Error('Missing bounded review status')
  const compactResult = z.object({ source_timeline_index: z.object({ index_omitted_for_budget: z.boolean() })
    .loose() }).parse(JSON.parse(bounded.text))
  expect(compactResult.source_timeline_index.index_omitted_for_budget).toBe(true)
  expect(compactResult.source_timeline_index).not.toHaveProperty('windows')
}, 30_000)

it('accepts optional timeline bounds and refuses a missing or unreadable revisited image', async () => {
  const h = await fixture()
  await h.run(h.call('scan'), h.record, undefined)
  for (const extra of [{}, { timeline_start_seconds: 1 }, { timeline_end_seconds: 2 }]) {
    await h.run(h.call('timeline', extra), undefined)
    expect(h.results().at(-1)?.isError).toBe(false)
  }
  const frame = h.review().frames.find(value => value.observation !== undefined)!
  vi.spyOn(h.ctx.attachments, 'readImage').mockRejectedValueOnce('image cache offline')
  await h.run(h.call('revisit', { frame_ids: [frame.id] }), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('image cache offline')
  const review = h.review(), { image: _image, ...uncached } = frame
  saveReview(h.readReviews, h.agent.session, { ...review, frames: review.frames.map(value => value.id === frame.id ? uncached : value) })
  await h.run(h.call('revisit', { frame_ids: [frame.id] }), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_REVISIT_IMAGE_MISSING')
}, 30_000)

it('refuses a source revision that changes while a cached frame is read', async () => {
  const h = await fixture()
  await h.run(h.call('scan'), h.record, undefined)
  const frame = h.review().frames.find(value => value.observation !== undefined)!
  const originalImage = h.ctx.attachments.readImage.bind(h.ctx.attachments)
  let afterImage = false
  vi.spyOn(h.ctx.attachments, 'readImage').mockImplementation(async (...args) => {
    const image = await originalImage(...args)
    afterImage = true
    return image
  })
  const originalStat = h.ctx.fs.stat.bind(h.ctx.fs)
  vi.spyOn(h.ctx.fs, 'stat').mockImplementation(async (target, signal) => {
    const stat = await originalStat(target, signal)
    return target.displayPath === h.input && afterImage && stat !== undefined
      ? { ...stat, version: FsVersion('changed') } : stat
  })
  await expect(Video.readVideoSourceTimeline(h.ctx, h.agent.session, h.review().id,
    { windowSeconds: 1, maxTranscriptBytes: 4096, maxBytes: 100_000, maxFrames: 1, frameIds: [frame.id] },
    new AbortController().signal, h.readReviews)).rejects.toThrow('VIDEO_REVIEW_SOURCE_CHANGED')
}, 30_000)

it('omits the inspection reference from source records until this Session owns a finished review', async () => {
  const h = await fixture()
  await h.run(h.call('scan'), h.record, undefined)
  const status = async () => {
    await h.run(h.call('status', { review_id: h.review().id, include_source_records: true }), undefined)
    const text = JSON.stringify(h.results().at(-1))
    expect(text).toContain('source_records')
    return text
  }
  expect(await status()).not.toContain('inspection')
  while (h.review().frames.some(frame => frame.observation === undefined)) await h.run(h.call('next'), h.record, undefined)
  expect(await status()).toContain('media_path')
  // A review changed after its report was issued no longer matches the recorded report.
  await h.run(h.call('close', { review_id: h.review().id, reason: 'covered' }), undefined)
  expect(await status()).not.toContain('"inspection"')
}, 30_000)

it('returns source records only from bounded status calls of a saved review', async () => {
  const h = await fixture({ config: { reviewCompareMaxBytes: 180 } })
  await h.run(h.call('scan', { include_source_records: true }), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_SOURCE_RECORDS: ')
  await h.run(h.call('scan'), h.record, undefined)
  while (h.review().frames.some(frame => frame.observation === undefined)) await h.run(h.call('next'), h.record, undefined)
  await h.run(h.call('status', { include_source_records: true }), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_SOURCE_RECORDS: ')
  const before = JSON.stringify(h.review())
  await h.run(h.call('status', { review_id: h.review().id, include_source_records: true }), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_SOURCE_RECORDS_SIZE')
  expect(JSON.stringify(h.review())).toBe(before)
}, 30_000)

it('bounds the entire UTF-8 comparison and leaves delivery and observations unchanged after comparison failure', async () => {
  const h = await fixture({ config: { reviewCompareMaxBytes: 180 } })
  await h.run(h.call('scan'), h.record, undefined)
  while (h.review().frames.some(frame => frame.observation === undefined)) await h.run(h.call('next'), h.record, undefined)
  const before = JSON.stringify(h.review())
  await h.run(h.call('compare', { draft_path: h.manuscript }), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_COMPARE_SIZE')
  expect(JSON.stringify(h.review())).toBe(before)
  expect(await readFile(h.manuscript, 'utf8')).toBe('# 第80集\n▲红色背景切换为蓝色背景。\n')
  await h.run({ name: 'present', args: { files: [{ path: h.manuscript }] } }, undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
}, 30_000)

it('requires a saved bounded regular draft and preserves observations for invalid comparison inputs', async () => {
  const h = await fixture({ config: { reviewCompareMaxBytes: 180 } })
  await h.run(h.call('scan'), h.record, undefined)
  const before = JSON.stringify(h.review())
  await h.run(h.call('compare'), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_COMPARE_DRAFT')
  for (const draft_path of [h.root, join(h.root, 'missing.md')]) {
    await h.run(h.call('compare', { draft_path }), undefined)
    expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_COMPARE_SIZE')
  }
  await writeFile(h.manuscript, '甲'.repeat(181))
  await h.run(h.call('compare', { draft_path: h.manuscript }), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_COMPARE_SIZE')
  expect(JSON.stringify(h.review())).toBe(before)
}, 30_000)

it.each(['draft', 'video'] as const)('rejects comparison if the %s changes during the draft read', async (changed) => {
  const h = await fixture()
  await h.run(h.call('scan'), h.record, undefined)
  const before = JSON.stringify(h.review()), readBytes = h.ctx.fs.readBytes.bind(h.ctx.fs)
  const observed: string[] = []
  h.ctx.on('fs/observed', (target, _observation, actor) => { if (actor !== undefined) observed.push(target.displayPath) })
  vi.spyOn(h.ctx.fs, 'readBytes').mockImplementation(async (...args) => {
    const bytes = await readBytes(...args)
    if (args[0].displayPath === h.manuscript) await appendFile(changed === 'draft' ? h.manuscript : h.input, 'revision')
    return bytes
  })
  await h.run(h.call('compare', { draft_path: h.manuscript }), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_COMPARE_CHANGED')
  expect(JSON.stringify(h.review())).toBe(before)
  expect(observed).not.toContain(h.manuscript)
}, 30_000)

it('orders context frames by source time and retains uncertainty without inventing correspondence', () => {
  const frame = (id: string, time: number, uncertainty: string) => ({ id, time, reasons: ['uncertainty_context'], exposed: true,
    observation: { visible: '男子在门边抬起手臂，女子背向他。', change: '手臂位置发生变化。', uncertainty } })
  const result = compareReviewDraft({ id: VideoReviewId('review'), path: 'video.mp4', episode: '第1集', source_version: 'v1',
    duration: 3, scan_complete: true, scanned_until: 3,
    frames: [frame('F00001', 2, '是否碰到手臂不清楚'), frame('F00002', 1, '')] },
  { path: 'draft.md', version: 'v2', text: '甲（抬手）：等一下。' })
  expect(result.observations.map(frame => frame.frame_id)).toEqual(['F00002', 'F00001'])
  expect(result.observations[1]?.uncertainty).toBe('是否碰到手臂不清楚')
  expect(result).not.toHaveProperty('coverage_passed')
})

it('records optional event groups and saved speech, resumes them, and compares current evidence without changing observation completion', async () => {
  const h = await fixture()
  const transcript = join(h.root, 'episode-asr.json')
  const segments = [{ start: 0, end: 0.8, text: '等一下，', speaker_id: '1' },
    { start: 0.9, end: 1.2, text: '先别走。', speaker_id: '1' },
    { start: 1.3, end: 2, text: '啊？', speaker_id: '2' }]
  await writeFile(transcript, JSON.stringify(segments))
  await h.run(h.call('scan', { transcript_path: transcript }), h.record, undefined)
  expect(JSON.stringify(h.results())).toContain('continuous_speech_candidates')
  const count = h.review().frames.filter(frame => frame.observation !== undefined).length
  const event = { event_id: 'E1', frame_ids: [h.review().frames[0]!.id, h.review().frames[1]!.id],
    actor: '', action: '背景色发生变化', object: '', before: '合成背景', after: '合成背景', uncertainty: '纯合成画面，无人物动作' }
  await h.run(h.call('events', { event_groups: [event], transcript_path: transcript }), undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
  expect(h.review().event_groups).toHaveLength(1)
  expect(h.review().frames.filter(frame => frame.observation !== undefined)).toHaveLength(count)
  await h.plugin.dispose()
  await h.ctx.plugin(Video, h.config).await()
  expect(h.review().event_groups?.[0]?.event_id).toBe('E1')
  const observed: string[] = []
  h.ctx.on('fs/observed', (target, _observation, actor) => { if (actor !== undefined) observed.push(target.displayPath) })
  await h.run(h.call('compare', { draft_path: h.manuscript, transcript_path: transcript }), undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
  const text = JSON.stringify(h.results().at(-1))
  expect(text).toContain('speaker_identity_unverified')
  expect(text).toContain('literal_draft_candidates')
  expect(text).toContain('ungrouped_recorded_frame_ids')
  expect(text).toContain('asr.json')
  expect(observed).toEqual(expect.arrayContaining([h.manuscript, transcript]))
  await h.run(h.call('observe', { observations: [{ frame_id: event.frame_ids[0],
    visible: '画面是完整红色背景，没有可见人物。', change: '重新核对过的观察。', uncertainty: '' }] }), undefined)
  await h.run(h.call('compare', { draft_path: h.manuscript }), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('evidence_current\\\":false')
  await h.run(h.call('events', { event_groups: [] }), undefined)
  expect(h.review().event_groups).toEqual([])
  while (h.review().frames.some(frame => frame.observation === undefined)) await h.run(h.call('next'), h.record, undefined)
  await h.run({ name: 'present', args: { files: [{ path: h.manuscript }] } }, undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
}, 30_000)

it('rejects invalid or oversized event notes before committing optional event state', async () => {
  const h = await fixture({ config: { reviewCompareMaxBytes: 180 } })
  await h.run(h.call('scan'), h.record, undefined)
  const before = JSON.stringify(h.review())
  await h.run(h.call('events'), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_EVENT_INPUT')
  const event = { event_id: 'E1', frame_ids: [h.review().frames[0]!.id],
    actor: '', action: '背景颜色没有变化', object: '', before: '', after: '', uncertainty: '' }
  await h.run(h.call('events', { event_groups: [event] }), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_COMPARE_SIZE')
  expect(JSON.stringify(h.review())).toBe(before)
  await h.run(h.call('events', { event_groups: [{ ...event, frame_ids: ['missing'] }] }), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_EVENT_FRAME')
  expect(JSON.stringify(h.review())).toBe(before)
}, 30_000)

it('publishes event reports under distinct content filenames without replacing the completed frame-only report', async () => {
  const h = await fixture()
  await h.run(h.call('scan'), h.record, undefined)
  while (h.review().frames.some(frame => frame.observation === undefined)) await h.run(h.call('next'), h.record, undefined)
  const before = reportPath(h), contents = await readFile(before, 'utf8')
  await h.run(h.call('events', { event_groups: [{ event_id: 'E1', frame_ids: [h.review().frames[0]!.id],
    actor: '', action: '呈现红色背景', object: '', before: '', after: '红色背景', uncertainty: '' }] }), undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
  const after = reportPath(h)
  expect(after).not.toBe(before)
  expect(await readFile(before, 'utf8')).toBe(contents)
  expect(await readFile(after, 'utf8')).toContain('"event_groups"')
  await h.run(h.call('status'), undefined)
  expect(reportPath(h)).toBe(after)
}, 30_000)

it('keeps transcript-linked report digests stable across workspace roots while distinguishing relative ASR locations', async () => {
  const digest = (path: string) => /([a-f0-9]{64})\.json$/.exec(path)?.[1]
  const first = await fixture(), second = await fixture()
  const source = JSON.stringify([{ start: 0, end: 1, text: '同一份原始转写。' }])
  for (const h of [first, second]) {
    const transcript = join(h.root, 'episode-asr.json')
    await writeFile(transcript, source)
    const stat = h.ctx.fs.stat.bind(h.ctx.fs)
    vi.spyOn(h.ctx.fs, 'stat').mockImplementation(async (...args) => {
      const value = await stat(...args)
      return args[0].displayPath.endsWith('-asr.json') && value !== undefined ? { ...value, version: FsVersion('asr-v1') } : value
    })
    await h.run(h.call('scan', { transcript_path: transcript }), h.record, undefined)
    while (h.review().frames.some(frame => frame.observation === undefined)) await h.run(h.call('next'), h.record, undefined)
  }
  const firstPath = reportPath(first), secondPath = reportPath(second)
  expect(digest(firstPath)).toMatch(/^[a-f0-9]{64}$/)
  expect(digest(firstPath)).toBe(digest(secondPath))
  const before = await readFile(firstPath, 'utf8')
  const reportSchema = z.object({ transcript_reference: z.object({ path: z.string() }) })
  expect(reportSchema.parse(JSON.parse(before)).transcript_reference.path).toBe(join(first.root, 'episode-asr.json'))
  expect(reportSchema.parse(JSON.parse(await readFile(secondPath, 'utf8'))).transcript_reference.path)
    .toBe(join(second.root, 'episode-asr.json'))
  const different = join(first.root, 'alternate-asr.json')
  await writeFile(different, source)
  await first.run(first.call('status', { transcript_path: different }), undefined)
  expect(first.results().at(-1)?.isError).toBe(false)
  expect(digest(reportPath(first))).not.toBe(digest(firstPath))
  expect(await readFile(firstPath, 'utf8')).toBe(before)
}, 30_000)

it('uses the complete serialized UTF-8 byte length at an exact comparison limit', async () => {
  const h = await fixture()
  await h.run(h.call('scan'), h.record, undefined)
  await writeFile(h.manuscript, '# 第80集\n▲红色背景。\n甲：等一下。\n')
  await h.run(h.call('compare', { draft_path: h.manuscript }), undefined)
  const block = h.results().at(-1)!.content.find(block => block.type === 'text')!
  if (block.type !== 'text') throw Error('Missing comparison')
  const bytes = Buffer.byteLength(block.text)
  expect(bytes).toBeGreaterThan(block.text.length)
  const limited = (reviewCompareMaxBytes: number) => Video.Config({ requireCompleteReview: true, reviewBatchFrames: 2,
    reviewChunkSeconds: 2, reviewCompareMaxBytes })
  await h.plugin.dispose()
  const exact = h.ctx.plugin(Video, limited(bytes))
  await exact.await()
  await h.run(h.call('compare', { draft_path: h.manuscript }), undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
  await exact.dispose()
  await h.ctx.plugin(Video, limited(bytes - 1)).await()
  await h.run(h.call('compare', { draft_path: h.manuscript }), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_COMPARE_SIZE')
}, 30_000)

it('checks the completed event report wrapper before committing event notes at an exact byte limit', async () => {
  const h = await fixture()
  await h.run(h.call('scan'), h.record, undefined)
  while (h.review().frames.some(frame => frame.observation === undefined)) await h.run(h.call('next'), h.record, undefined)
  const event = { event_id: 'E1', frame_ids: [h.review().frames[0]!.id],
    actor: '', action: '呈现红色背景', object: '', before: '', after: '红色背景', uncertainty: '' }
  await h.run(h.call('events', { event_groups: [event] }), undefined)
  const block = h.results().at(-1)!.content.find(block => block.type === 'text')!
  if (block.type !== 'text') throw Error('Missing event result')
  const { source_timeline_index: _optionalIndex, ...requiredResult } = z.object({ source_timeline_index: z.unknown().optional() })
    .loose().parse(JSON.parse(block.text))
  const bytes = Buffer.byteLength(JSON.stringify(requiredResult))
  await h.run(h.call('events', { event_groups: [] }), undefined)
  const before = JSON.stringify(h.review()), reportRoot = join(h.root, '.muse/video-observations')
  const reports = await readdir(reportRoot)
  const reportBytes = await Promise.all(reports.map(name => readFile(join(reportRoot, name), 'utf8')))
  const limited = (reviewCompareMaxBytes: number) => Video.Config({ requireCompleteReview: true, reviewBatchFrames: 2,
    reviewChunkSeconds: 2, reviewCompareMaxBytes })
  await h.plugin.dispose()
  const short = h.ctx.plugin(Video, limited(bytes - 1))
  await short.await()
  await h.run(h.call('events', { event_groups: [{ ...event, event_id: 'E2' }] }), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_COMPARE_SIZE')
  expect(JSON.stringify(h.review())).toBe(before)
  expect(await readdir(reportRoot)).toEqual(reports)
  expect(await Promise.all(reports.map(name => readFile(join(reportRoot, name), 'utf8')))).toEqual(reportBytes)
  await short.dispose()
  await h.ctx.plugin(Video, limited(bytes)).await()
  await h.run(h.call('events', { event_groups: [{ ...event, event_id: 'E2' }] }), undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
  expect(h.review().event_groups?.[0]?.event_id).toBe('E2')
}, 30_000)

it('rejects transcript changes and complete-result overflow without pretending partial ASR is complete', async () => {
  const h = await fixture({ config: { reviewCompareMaxBytes: 2000 } })
  await h.run(h.call('scan'), h.record, undefined)
  const transcript = join(h.root, 'episode-asr.json')
  await writeFile(transcript, JSON.stringify([{ start: 0, end: 1, text: '等一下。', speaker_id: '1' }]))
  const before = JSON.stringify(h.review()), readBytes = h.ctx.fs.readBytes.bind(h.ctx.fs)
  const read = vi.spyOn(h.ctx.fs, 'readBytes').mockImplementation(async (...args) => {
    const bytes = await readBytes(...args)
    if (args[0].displayPath === transcript) await appendFile(transcript, ' ')
    return bytes
  })
  await h.run(h.call('status', { transcript_path: transcript }), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_TRANSCRIPT_CHANGED')
  read.mockRestore()
  await writeFile(transcript, JSON.stringify([{ start: 0, end: 1, text: '甲'.repeat(1000), speaker_id: '1' }]))
  await h.run(h.call('status', { transcript_path: transcript }), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_COMPARE_SIZE')
  expect(JSON.stringify(h.review())).toBe(before)
}, 30_000)

it('reuses the saved transcript safely beside events and comparison after reload without requiring the path again', async () => {
  const h = await fixture()
  const transcript = join(h.root, 'episode-asr.json')
  await writeFile(transcript, JSON.stringify([{ start: 0, end: 1, text: '先别走。', speaker_id: '1' }]))
  await h.run(h.call('scan', { transcript_path: transcript }), h.record, undefined)
  const reference = h.review().transcript_reference
  expect(reference).toMatchObject({ path: transcript })
  const note = { event_id: 'E1', frame_ids: [h.review().frames[0]!.id],
    actor: '', action: '红色背景', object: '', before: '', after: '', uncertainty: '' }
  await h.run(h.call('events', { event_groups: [note] }), undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
  expect(JSON.stringify(h.results().at(-1))).toContain('先别走')
  expect(JSON.stringify(h.results().at(-1))).toContain('model_authored_observations')
  await h.plugin.dispose()
  await h.ctx.plugin(Video, h.config).await()
  expect(h.review().transcript_reference).toEqual(reference)
  await h.run(h.call('compare', { draft_path: h.manuscript }), undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
  expect(JSON.stringify(h.results().at(-1))).toContain('先别走')
  await writeFile(transcript, JSON.stringify([{ start: 0, end: 1, text: '全新ASR台词。', speaker_id: '1' }]))
  await h.run(h.call('events', { event_groups: [{ ...note, action: '仍为红色背景' }] }), undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
  expect(JSON.stringify(h.results().at(-1))).toContain('speech_unavailable')
  expect(JSON.stringify(h.results().at(-1))).not.toContain('全新ASR台词')
  expect(h.review().transcript_reference).toEqual(reference)
  await h.run(h.call('compare', { draft_path: h.manuscript }), undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
  expect(JSON.stringify(h.results().at(-1))).toContain('speech_unavailable')
  await h.run(h.call('status', { transcript_path: transcript }), undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
  expect(JSON.stringify(h.results().at(-1))).toContain('全新ASR台词')
  expect(h.review().transcript_reference?.sha256).not.toBe(reference?.sha256)
  await rm(transcript)
  await h.run(h.call('events', { event_groups: [] }), undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
  expect(h.review().event_groups).toEqual([])
  expect(JSON.stringify(h.results().at(-1))).toContain('speech_unavailable')
  const oldId = h.review().id
  await appendFile(h.input, 'new video revision')
  await h.run(h.call('scan'), undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
  expect(h.review().id).not.toBe(oldId)
  expect(h.review().transcript_reference).toBeUndefined()
  expect(JSON.stringify(h.results().at(-1))).not.toContain('speech_unavailable')
}, 30_000)

it('keeps implicit ASR output optional when the whole result cannot retain its complete raw segments', async () => {
  const h = await fixture()
  const transcript = join(h.root, 'episode-asr.json')
  await writeFile(transcript, JSON.stringify([{ start: 0, end: 1, text: '甲'.repeat(5000), speaker_id: '1' }]))
  await h.run(h.call('scan', { transcript_path: transcript }), h.record, undefined)
  const reference = h.review().transcript_reference
  await h.plugin.dispose()
  await h.ctx.plugin(Video, Video.Config({ requireCompleteReview: true, reviewBatchFrames: 2, reviewChunkSeconds: 2,
    reviewCompareMaxBytes: 7000 })).await()
  await h.run(h.call('status'), undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
  expect(JSON.stringify(h.results().at(-1))).toContain('speech_unavailable')
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_COMPARE_SIZE')
  await h.run(h.call('events', { event_groups: [] }), undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
  expect(h.review().transcript_reference).toEqual(reference)
  await h.run(h.call('compare', { draft_path: h.manuscript }), undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
  expect(JSON.stringify(h.results().at(-1))).toContain('speech_unavailable')
  await h.run(h.call('status', { transcript_path: transcript }), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_COMPARE_SIZE')
}, 30_000)

it('does not persist a new explicit transcript reference or event notes when their complete output exceeds the limit', async () => {
  const h = await fixture({ config: { reviewCompareMaxBytes: 180 } })
  await h.run(h.call('scan'), h.record, undefined)
  const transcript = join(h.root, 'episode-asr.json')
  await writeFile(transcript, JSON.stringify([{ start: 0, end: 1, text: '小心。' }]))
  const before = JSON.stringify(h.review())
  await h.run(h.call('status', { transcript_path: transcript }), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_COMPARE_SIZE')
  expect(JSON.stringify(h.review())).toBe(before)
  await h.run(h.call('revisit', { transcript_path: transcript, frame_ids: [h.review().frames[0]!.id] }), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_COMPARE_SIZE')
  expect(JSON.stringify(h.review())).toBe(before)
  await h.run(h.call('events', { transcript_path: transcript, event_groups: [{ event_id: 'E1',
    frame_ids: [h.review().frames[0]!.id], actor: '', action: '红色背景', object: '', before: '', after: '', uncertainty: '' }] }), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_COMPARE_SIZE')
  expect(JSON.stringify(h.review())).toBe(before)
}, 30_000)

it('detects a saved ASR digest mismatch even if its reported filesystem version is unchanged', async () => {
  const h = await fixture()
  const transcript = join(h.root, 'episode-asr.json')
  await writeFile(transcript, JSON.stringify([{ start: 0, end: 1, text: '原句。' }]))
  await h.run(h.call('scan', { transcript_path: transcript }), undefined)
  const reference = h.review().transcript_reference!
  await writeFile(transcript, JSON.stringify([{ start: 0, end: 1, text: '新句。' }]))
  const stat = h.ctx.fs.stat.bind(h.ctx.fs)
  vi.spyOn(h.ctx.fs, 'stat').mockImplementation(async (...args) => {
    const result = await stat(...args)
    return args[0].displayPath === transcript && result !== undefined ? { ...result, version: FsVersion(reference.version) } : result
  })
  await h.run(h.call('status'), undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
  expect(JSON.stringify(h.results().at(-1))).toContain('文件摘要变化')
  expect(JSON.stringify(h.results().at(-1))).not.toContain('新句')
  expect(h.review().transcript_reference).toEqual(reference)
}, 30_000)

it('preserves a non-Error failure reason when a previously linked ASR becomes unavailable', async () => {
  const h = await fixture(), transcript = join(h.root, 'episode-asr.json')
  await writeFile(transcript, JSON.stringify([{ start: 0, end: 1, text: '先别走。' }]))
  await h.run(h.call('scan', { transcript_path: transcript }), undefined)
  const reference = h.review().transcript_reference
  const resolve = h.ctx.fs.resolve.bind(h.ctx.fs)
  vi.spyOn(h.ctx.fs, 'resolve').mockImplementation(async (path, ...rest) => {
    if (path === transcript) throw 'ASR storage unavailable'
    return resolve(path, ...rest)
  })
  await h.run(h.call('status'), undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
  expect(JSON.stringify(h.results().at(-1))).toContain('ASR storage unavailable')
  expect(h.review().transcript_reference).toEqual(reference)
}, 30_000)

it('puts referenced event observations beside their summary even when those frames are outside the normal status batch', async () => {
  const h = await fixture()
  await h.run(h.call('scan'), h.record, undefined)
  while (h.review().frames.some(frame => frame.observation === undefined)) await h.run(h.call('next'), h.record, undefined)
  const frame = h.review().frames.at(-1)!
  await h.run(h.call('events', { event_groups: [{ event_id: 'E1', frame_ids: [frame.id],
    actor: '', action: '总结的蓝色背景', object: '', before: '', after: '', uncertainty: '' }] }), undefined)
  const block = h.results().at(-1)!.content.find(block => block.type === 'text')!
  if (block.type !== 'text') throw Error('Missing evidence')
  const parsed = z.object({ frames: z.array(z.object({ id: z.string() })), event_groups: z.array(z.object({
    evidence_source: z.string(), evidence: z.array(z.object({ frame_id: z.string(), visible: z.string() })),
  })) }).parse(JSON.parse(block.text))
  expect(parsed.frames.some(row => row.id === frame.id)).toBe(false)
  expect(parsed.event_groups[0]).toMatchObject({ evidence_source: 'model_authored_observations',
    evidence: [{ frame_id: frame.id, visible: frame.observation!.visible }] })
}, 30_000)

it('revisits one exposed cached frame before observation without decoding or advancing its record', async () => {
  const h = await fixture()
  await h.run(h.call('scan'), undefined)
  const frame = h.review().frames.find(frame => frame.exposed && frame.image !== undefined)!
  expect(frame).toMatchObject({ exposed: true })
  expect(frame.grid).toBeUndefined()
  expect(frame.observation).toBeUndefined()
  const before = JSON.stringify(h.review()), pending = pendingReview(h.review())
  const media = vi.spyOn(Media, 'runMedia')
  await h.run(h.call('revisit', { frame_ids: [frame.id] }), undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
  expect(h.results().at(-1)!.content.filter(block => block.type === 'image'))
    .toEqual([{ type: 'image', attachment: reviewImage(frame) }])
  expect(JSON.stringify(h.review())).toBe(before)
  expect(pendingReview(h.review())).toBe(pending)
  expect(h.review().frames.filter(frame => frame.observation !== undefined)).toHaveLength(0)
  expect(media).not.toHaveBeenCalled()
  await h.run(h.call('observe', { observations: [{ frame_id: frame.id,
    visible: '画面为红色背景，没有可见人物或道具。', change: '合成片开头。', uncertainty: '' }] }), undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
  expect(pendingReview(h.review())).toBe(pending - 1)
  expect(h.review().frames.filter(frame => frame.observation !== undefined)).toHaveLength(1)
}, 30_000)

it('refuses an unexposed cache after a failed image request and preserves pending work', async () => {
  const h = await fixture()
  await h.run(h.call('scan'), 'fail')
  const frame = h.review().frames.find(frame => frame.image !== undefined)!
  expect(frame.exposed).toBe(false)
  expect(frame.grid).toBeUndefined()
  const before = JSON.stringify(h.review()), media = vi.spyOn(Media, 'runMedia')
  const result = await executeToolFixture(h.ctx, { name: h.reviewTool,
    arguments: h.call('revisit', { frame_ids: [frame.id] }).args, agent: h.agent,
    callId: ToolCallId('unexposed-cache'), signal: new AbortController().signal })
  expect(result.isError).toBe(true)
  expect(JSON.stringify(result)).toContain('VIDEO_REVISIT_FRAME')
  expect(JSON.stringify(h.review())).toBe(before)
  expect(media).not.toHaveBeenCalled()
}, 30_000)

it('keeps unrecorded non-grid revisits single even when both cached frames were exposed', async () => {
  const h = await fixture()
  await h.run(h.call('scan'), undefined)
  const frames = h.review().frames.filter(frame => frame.exposed)
  expect(frames).toHaveLength(2)
  const before = JSON.stringify(h.review())
  await h.run(h.call('revisit', { frame_ids: frames.map(frame => frame.id) }), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_REVISIT_FRAME')
  expect(JSON.stringify(h.review())).toBe(before)
}, 30_000)

it.each(['permission', 'version', 'changed-while-reading', 'model', 'cache'] as const)(
  'preserves the exposed single-frame revisit checks after %s changes', async (failure) => {
    const h = await fixture()
    await h.run(h.call('scan'), undefined)
    const frame = h.review().frames.find(frame => frame.exposed)!, before = JSON.stringify(h.review())
    const media = vi.spyOn(Media, 'runMedia')
    if (failure === 'permission') vi.spyOn(h.ctx.fs, 'readByteRange').mockRejectedValue(new Error('Synthetic source read revoked'))
    if (failure === 'version') await appendFile(h.input, 'source version changed')
    if (failure === 'changed-while-reading') {
      const read = h.ctx.attachments.readImage.bind(h.ctx.attachments)
      vi.spyOn(h.ctx.attachments, 'readImage').mockImplementation(async (...args) => {
        const image = await read(...args)
        await appendFile(h.input, 'source changed while reading cached image')
        return image
      })
    }
    if (failure === 'model') vi.spyOn(h.ctx.llm, 'resolveModelInfo').mockResolvedValue({
      provider: 'synthetic', id: 'vision', name: 'text-only route', inputModalities: ['text'],
    })
    if (failure === 'cache') vi.spyOn(h.ctx.attachments, 'readImage').mockRejectedValue(new Error('Synthetic cache unavailable'))
    const result = await executeToolFixture(h.ctx, { name: h.reviewTool,
      arguments: h.call('revisit', { frame_ids: [frame.id] }).args, agent: h.agent,
      callId: ToolCallId(`exposed-${failure}`), signal: new AbortController().signal })
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result)).toContain(failure === 'permission' ? 'Synthetic source read revoked'
      : failure === 'model' ? 'VIDEO_MODEL_NO_IMAGES' : failure === 'cache' ? 'VIDEO_REVISIT_IMAGE_MISSING' : 'VIDEO_REVIEW_SOURCE_CHANGED')
    expect(result.content.some(block => block.type === 'image')).toBe(false)
    expect(JSON.stringify(h.review())).toBe(before)
    expect(media).not.toHaveBeenCalled()
  }, 30_000)

it('retains the request image limit when selecting exposed frames before observation', async () => {
  const h = await fixture({ offload: true })
  await h.run(h.call('scan'), 'offload', undefined)
  expect(h.review().frames.filter(frame => frame.exposed)).toHaveLength(1)
  const frames = h.review().frames.filter(frame => frame.image !== undefined)
  expect(frames).toHaveLength(2)
  const before = JSON.stringify(h.review())
  await h.run(h.call('revisit', { frame_ids: frames.map(frame => frame.id) }), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_REVISIT_INPUT: frame_ids须为1至1个')
  expect(JSON.stringify(h.review())).toBe(before)
}, 30_000)

it('separates the requested time from the decoded time while retaining the single original image', async () => {
  const h = await fixture({ config: { reviewBatchFrames: 16 } })
  await h.run(h.call('scan', { timestamps_seconds: [0.05] }), undefined)
  const frame = h.review().frames.find(frame => frame.time === 0.05)!
  expect(frame).toMatchObject({ exposed: true, decoded_time: 0.1 })
  const image = reviewImage(frame)
  if (image === undefined) throw Error('Missing requested frame image')
  const bytes = (await h.ctx.attachments.readImage(image)).data
  const digest = createHash('sha256').update(bytes).digest('hex')
  await h.run(h.call('revisit', { frame_ids: [frame.id] }), undefined)
  const result = h.results().at(-1)!
  expect(result.isError).toBe(false)
  expect(result.content).toContainEqual({ type: 'text',
    text: `VIDEO_FRAME ${h.review().id}/${frame.id} 第80集 目标0.05s，实际0.1s：重看缓存原图；待逐图观察记录。` })
  expect(result.content.filter(block => block.type === 'image')).toEqual([{ type: 'image', attachment: image }])
  expect(createHash('sha256').update((await h.ctx.attachments.readImage(image)).data).digest('hex')).toBe(digest)
  expect(h.review().frames.every(frame => frame.observation === undefined)).toBe(true)
}, 30_000)

it.each([undefined, 0])('does not invent a decoded time for the single-image marker: %s', async (decodedTime) => {
  const h = await fixture()
  await h.run(h.call('scan'), undefined)
  const result = h.results()[0]!.content.find(block => block.type === 'text')
  if (result?.type !== 'text') throw Error('Missing review result')
  const { decoded_time: _decoded, ...frame } = h.review().frames.find(frame => frame.image !== undefined)!
  const value = { ...z.record(z.string(), z.unknown()).parse(JSON.parse(result.text)),
    frames: [{ ...frame, time: 0.05, status: '待记录', ...decodedTime === undefined ? {} : { decoded_time: decodedTime } }] }
  const rendered = h.ctx.tools.get(h.reviewTool)!.output.render({}, JSON.stringify(value))
  expect(rendered).toContainEqual({ type: 'text', text: `VIDEO_FRAME ${h.review().id}/${value.frames[0]!.id} 第80集 `
    + `目标0.05s，实际${decodedTime === undefined ? '未知' : '0s'}：待逐图观察记录。` })
}, 30_000)

it('revisits recorded cached images beside the original notes without decoding, resetting progress or rewriting reports', async () => {
  const h = await fixture()
  await h.run(h.call('scan'), h.record, undefined)
  while (h.review().frames.some(frame => frame.observation === undefined)) await h.run(h.call('next'), h.record, undefined)
  const before = JSON.stringify(h.review()), frames = h.review().frames.slice(-2)
  const reportRoot = join(h.root, '.muse/video-observations'), reports = await readdir(reportRoot)
  const reportBytes = await Promise.all(reports.map(name => readFile(join(reportRoot, name), 'utf8')))
  const media = vi.spyOn(Media, 'runMedia')
  await h.run(h.call('revisit', { frame_ids: frames.map(frame => frame.id) }), undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
  expect(h.results().at(-1)!.content.filter(block => block.type === 'image').map(block => block.attachment.attachmentId))
    .toEqual(frames.map(frame => frame.image!.attachmentId))
  expect(JSON.stringify(h.results().at(-1))).toContain('重看缓存原图')
  expect(JSON.stringify(h.results().at(-1))).toContain('revisited')
  expect(JSON.stringify(h.review())).toBe(before)
  expect(media).not.toHaveBeenCalled()
  expect(await readdir(reportRoot)).toEqual(reports)
  expect(await Promise.all(reports.map(name => readFile(join(reportRoot, name), 'utf8')))).toEqual(reportBytes)
  await h.run({ name: 'present', args: { files: [{ path: h.manuscript }] } }, undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
}, 30_000)

it('allows an explicit ASR association during revisit without changing frames or writing a replacement observation report', async () => {
  const h = await fixture()
  await h.run(h.call('scan'), h.record, undefined)
  while (h.review().frames.some(frame => frame.observation === undefined)) await h.run(h.call('next'), h.record, undefined)
  const before = JSON.stringify(h.review().frames), transcript = join(h.root, 'episode-asr.json')
  const reportRoot = join(h.root, '.muse/video-observations'), reports = await readdir(reportRoot)
  await writeFile(transcript, JSON.stringify([{ start: 0, end: 1, text: '回看这句。' }]))
  const frame_ids = [h.review().frames[0]!.id]
  await h.run(h.call('revisit', { frame_ids, transcript_path: transcript }), undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
  expect(h.review().transcript_reference?.path).toBe(transcript)
  expect(JSON.stringify(h.results().at(-1))).toContain('回看这句')
  expect(JSON.stringify(h.review().frames)).toBe(before)
  expect(await readdir(reportRoot)).toEqual(reports)
  await h.run(h.call('revisit', { frame_ids }), undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
  expect(JSON.stringify(h.results().at(-1))).toContain('回看这句')
  expect(await readdir(reportRoot)).toEqual(reports)
}, 30_000)

it('rejects invalid revisit selections and missing image caches without decoding or altering observations', async () => {
  const h = await fixture()
  await h.run(h.call('scan'), h.record, undefined)
  const before = JSON.stringify(h.review()), id = h.review().frames[0]!.id
  const media = vi.spyOn(Media, 'runMedia')
  for (const frame_ids of [[], [id, id], [id, 'F00002', 'F00003'], ['missing'], ['F00003']]) {
    await h.run(h.call('revisit', { frame_ids }), undefined)
    expect(h.results().at(-1)?.isError).toBe(true)
  }
  vi.spyOn(h.ctx.attachments, 'readImage').mockRejectedValue(new Error('cached image unavailable'))
  await h.run(h.call('revisit', { frame_ids: [id] }), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_REVISIT_IMAGE_MISSING')
  expect(JSON.stringify(h.review())).toBe(before)
  expect(media).not.toHaveBeenCalled()
}, 30_000)

it('rejects a video revision change during cached-image revisit without replacing its recorded notes', async () => {
  const h = await fixture()
  await h.run(h.call('scan'), h.record, undefined)
  const before = JSON.stringify(h.review()), readImage = h.ctx.attachments.readImage.bind(h.ctx.attachments)
  vi.spyOn(h.ctx.attachments, 'readImage').mockImplementation(async (...args) => {
    const result = await readImage(...args)
    await appendFile(h.input, 'changed during revisit')
    return result
  })
  await h.run(h.call('revisit', { frame_ids: [h.review().frames[0]!.id] }), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_REVIEW_SOURCE_CHANGED')
  expect(JSON.stringify(h.review())).toBe(before)
}, 30_000)

it('rejects missing cached images and preserves the underlying non-Error cache failure', async () => {
  const h = await fixture()
  await h.run(h.call('scan'), h.record, undefined)
  const frame = h.review().frames.find(value => value.observation !== undefined)!
  const original = h.review(), before = JSON.stringify(original)
  saveReview(h.readReviews, h.agent.session, { ...h.review(), frames: h.review().frames.map((value) => {
    if (value.id !== frame.id) return value
    const { image: _image, ...withoutImage } = value
    return withoutImage
  }) })
  await h.run(h.call('revisit', { frame_ids: [frame.id] }), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_REVISIT_IMAGE_MISSING')
  saveReview(h.readReviews, h.agent.session, original)
  vi.spyOn(h.ctx.attachments, 'readImage').mockRejectedValueOnce('cache unavailable')
  await h.run(h.call('revisit', { frame_ids: [frame.id] }), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('cache unavailable')
  expect(JSON.stringify(h.review())).toBe(before)
}, 30_000)

it('refuses a video revision that changes while timeline or event evidence is prepared', async () => {
  const h = await fixture()
  await h.run(h.call('scan'), h.record, undefined)
  const before = JSON.stringify(h.review()), stat = h.ctx.fs.stat.bind(h.ctx.fs)
  let inputStats = 0
  const changed = vi.spyOn(h.ctx.fs, 'stat').mockImplementation(async (...args) => {
    const result = await stat(...args)
    if (args[0].displayPath === h.input && ++inputStats === 2 && result !== undefined) {
      return { ...result, version: FsVersion('changed-during-timeline') }
    }
    return result
  })
  await h.run(h.call('timeline'), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_REVIEW_SOURCE_CHANGED')
  changed.mockRestore()
  inputStats = 0
  const changedEvent = vi.spyOn(h.ctx.fs, 'stat').mockImplementation(async (...args) => {
    const result = await stat(...args)
    if (args[0].displayPath === h.input && ++inputStats === 2 && result !== undefined) {
      return { ...result, version: FsVersion('changed-during-events') }
    }
    return result
  })
  await h.run(h.call('events', { event_groups: [] }), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_REVIEW_SOURCE_CHANGED')
  changedEvent.mockRestore()
  expect(JSON.stringify(h.review())).toBe(before)
}, 30_000)

it('rejects an ASR file that is not regular and a video that changes during ASR reading', async () => {
  const h = await fixture()
  await h.run(h.call('scan'), undefined)
  await h.run(h.call('status', { transcript_path: h.root }), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_TRANSCRIPT_SIZE')
  const transcript = join(h.root, 'episode-asr.json')
  await writeFile(transcript, JSON.stringify([{ start: 0, end: 1, text: '先别走。' }]))
  const readBytes = h.ctx.fs.readBytes.bind(h.ctx.fs)
  vi.spyOn(h.ctx.fs, 'readBytes').mockImplementation(async (...args) => {
    const bytes = await readBytes(...args)
    if (args[0].displayPath === transcript) await appendFile(h.input, 'changed during ASR')
    return bytes
  })
  await h.run(h.call('status', { transcript_path: transcript }), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_REVIEW_SOURCE_CHANGED')
}, 30_000)

it('retains cumulative within-shot appearance changes rather than comparing only adjacent frames', () => {
  const config = Video.Config({ reviewAnalysisFps: 4, reviewChangeThreshold: 0.12, reviewCheckpointSeconds: 20 })
  const size = 48 * 32 * 3
  const bytes = Buffer.concat([0, 10, 20, 30, 40, 50].map(value => Buffer.alloc(size, value)))
  const samples = Array.from({ length: 6 }, (_, index) => ({ time: index / 4,
    decode: { start_seconds: 0, frame_index: index } }))
  expect(appearanceCandidates(bytes, config, samples)).toEqual([0, 4])
  expect(() => appearanceCandidates(bytes.subarray(1), config, samples)).toThrow('VIDEO_SCAN_INCOMPLETE')
})

const acceptanceSource = process.env.MUSE_VIDEO_REVIEW_ACCEPT_SOURCE
it.runIf(Boolean(acceptanceSource))('scans the entire existing local episode without submitting transcription or rewriting source media', async () => {
  const defaults = Video.Config({})
  const h = await fixture({ config: { reviewChunkSeconds: defaults.reviewChunkSeconds, reviewBatchFrames: defaults.reviewBatchFrames } })
  await copyFile(acceptanceSource!, h.input)
  const started = Date.now()
  await h.run(h.call('scan'), undefined)
  const errors = h.results().filter(result => result.isError)
  expect(errors).toEqual([])
  const review = h.review()
  expect(review.scan_complete).toBe(true)
  expect(review.scanned_until).toBe(review.duration)
  expect(review.frames.at(-1)!.time).toBeGreaterThan(review.duration - 1)
  const output = join(process.cwd(), '.artifacts/video-observation-20261023')
  await mkdir(output, { recursive: true })
  await writeFile(join(output, 'local-episode-scan.json'), JSON.stringify({ source: acceptanceSource,
    seconds: review.duration, elapsedMs: Date.now() - started, frames: review.frames.length,
    config: { chunkSeconds: h.config.reviewChunkSeconds, batchFrames: h.config.reviewBatchFrames },
    cuts: review.frames.filter(frame => frame.reasons.includes('after_cut')).length,
    presented: review.frames.filter(frame => frame.exposed).length,
    pending: review.frames.filter(frame => frame.observation === undefined).length,
    observations: review.frames.map(({ image: _image, ...frame }) => frame) }, null, 2))
}, 120_000)

it('does not accept a same-program observation before the next actual image request', async () => {
  const h = await fixture({ ptc: true })
  await h.run({ name: 'run_code', args: { description: 'Try claiming a newly extracted frame without a model step.',
    code: `await tools.video_inspect(${JSON.stringify(h.call('scan').args)});`
      + `await tools.video_inspect(${JSON.stringify(h.call('observe', { observations: [{ frame_id: 'F00001',
        visible: '画面是合成的红色背景，没有人物或道具。', change: '初始画面。', uncertainty: '' }] }).args)});` } }, undefined)
  expect(JSON.stringify(h.results())).toContain('VIDEO_FRAME_NOT_VIEWED')
  expect(h.review().frames.every(frame => frame.observation === undefined)).toBe(true)
}, 30_000)

it('detects cumulative changes during an actual pan even when cut detection is intentionally insensitive', async () => {
  const h = await fixture({ config: { sceneThreshold: 0.99 } })
  await rm(h.input)
  const ffmpeg = await h.ctx.subprocess.resolveExecutable('ffmpeg')
  await runMedia(h.ctx, [ffmpeg, '-nostdin', '-v', 'error', '-f', 'lavfi', '-i',
    'color=gray:s=384x64:r=10:d=3,drawbox=x=180:y=0:w=100:h=64:c=red:t=fill,crop=96:64:x=8*n:y=0',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', h.input], { mode: 'danger-full-access', workspaceRoot: h.root }, undefined,
  { timeoutMs: 20_000, maxBytes: 1024, graceMs: 1000 })
  await h.run(h.call('scan'), undefined)
  expect(h.results().filter(result => result.isError)).toEqual([])
  expect(h.review().frames.filter(frame => frame.reasons.includes('appearance_or_continuity') && frame.time > 0.5).length).toBeGreaterThan(2)
}, 30_000)

it('adds bounded adjacent observations when a viewed frame remains uncertain', async () => {
  const h = await fixture()
  await h.run(h.call('scan'), undefined)
  const count = h.review().frames.length
  const first = h.review().frames[0]!
  await h.run(h.call('observe', { observations: [{ frame_id: first.id,
    visible: '画面是红色背景，没有可确认的人物或道具。', change: '初始画面。', uncertainty: '需要结合前后画面核实。' }] }), undefined)
  expect(h.review().frames.length).toBeGreaterThan(count)
  expect(h.review().frames.some(frame => frame.reasons.includes('uncertainty_context') && !frame.exposed)).toBe(true)
  const pending = JSON.stringify(h.review())
  await h.run({ name: 'present', args: { files: [{ path: h.manuscript }] } }, undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
  expect(JSON.stringify(h.review())).toBe(pending)
}, 30_000)

it.each([false, true])('records omitted uncertainty as an empty string without context expansion in ptc=%s', async (ptc) => {
  const h = await fixture({ ptc })
  const route = (call: { name: string; args: object }) => ptc ? { name: 'run_code', args: {
    description: 'Record an observed frame without an uncertainty concern.', code: `await tools.video_inspect(${JSON.stringify(call.args)});`,
  } } : call
  await h.run(route(h.call('scan')), undefined)
  const count = h.review().frames.length, frame = h.review().frames[0]!
  await h.run(route(h.call('observe', { observations: [{ frame_id: frame.id,
    visible: '画面是合成红色背景，没有可见人物或道具。', change: '初始画面。' }] })), undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
  expect(h.review().frames).toHaveLength(count)
  expect(h.review().frames[0]?.observation).toEqual({ visible: '画面是合成红色背景，没有可见人物或道具。',
    change: '初始画面。', uncertainty: '' })
}, 30_000)

it.each([null, 42])('rejects a non-string uncertainty value %j without recording or expanding frames', async (uncertainty) => {
  const h = await fixture()
  await h.run(h.call('scan'), undefined)
  const before = JSON.stringify(h.review())
  await h.run(h.call('observe', { observations: [{ frame_id: h.review().frames[0]!.id,
    visible: '画面是合成红色背景，没有可见人物或道具。', change: '初始画面。', uncertainty }] }), undefined)
  expect(h.results().at(-1)?.isError).toBe(true)
  expect(JSON.stringify(h.review())).toBe(before)
}, 30_000)

it.each(['无', '无。', '无疑点！', '无新增疑点', '没有新增疑点。', '未发现新增疑点', ' None. ', ' n / a； '])('retains the empty marker %s without expanding context frames', async (uncertainty) => {
  const h = await fixture()
  await h.run(h.call('scan'), undefined)
  const count = h.review().frames.length
  await h.run(h.call('observe', { observations: [{ frame_id: h.review().frames[0]!.id,
    visible: '画面是红色背景，没有可见人物或道具。', change: '初始画面。', uncertainty }] }), undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
  expect(h.review().frames).toHaveLength(count)
  expect(h.review().frames[0]?.observation?.uncertainty).toBe(uncertainty.trim())
}, 30_000)

it.each(['status', 'next', 'observe'])('requires an episode scan before %s', async (method) => {
  const h = await fixture()
  await h.run(h.call(method), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_REVIEW_REQUIRED')
})

it('keeps metadata-only queries outside the observation gate and supports cached scans and status', async () => {
  const h = await fixture()
  await h.run(h.call('metadata'), { name: 'present', args: { files: [{ path: h.manuscript }] } }, undefined)
  expect(h.results().some(result => result.isError)).toBe(false)
  await h.run(h.call('scan'), h.call('status'), h.call('scan'), undefined)
  expect(h.review().frames.filter(frame => frame.image !== undefined)).toHaveLength(2)
  expect(h.results().at(-1)?.isError).toBe(false)
})

it.each(['empty', 'excessive', 'duplicate', 'placeholder'])('rejects %s observation submissions without advancing pending frames', async (kind) => {
  const h = await fixture()
  await h.run(h.call('scan'), undefined)
  const note = { frame_id: 'F00001', visible: '画面为红色背景，没有可见人物或道具。', change: '初始画面。', uncertainty: '' }
  const observations = kind === 'empty' ? [] : kind === 'excessive' ? [note, note, note] : kind === 'duplicate' ? [note, note]
    : [{ ...note, visible: '已查看。。。。。' }]
  await h.run(h.call('observe', { observations }), undefined)
  expect(h.results().at(-1)?.isError).toBe(true)
  expect(h.review().frames.every(frame => frame.observation === undefined)).toBe(true)
})

it.each(['size', 'duration', 'pixels', 'candidates', 'scan_bytes'])('fails explicitly at the %s budget instead of claiming complete coverage', async (budget) => {
  const config = budget === 'size' ? { maxSourceBytes: 1 } : budget === 'duration' ? { maxDurationSeconds: 1 }
    : budget === 'pixels' ? { maxSourcePixels: 1 } : budget === 'scan_bytes' ? { reviewMaxScanBytes: 1 } : { reviewMaxFrames: 2 }
  const h = await fixture({ config })
  await h.run(h.call('scan'), undefined)
  expect(h.results().at(-1)?.isError).toBe(true)
  if (budget === 'candidates' || budget === 'scan_bytes') {
    expect(h.review().scan_complete).toBe(false)
    await h.run(h.call('next'), undefined)
    expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_SCAN_INCOMPLETE')
    const pending = JSON.stringify(h.review())
    await h.run({ name: 'present', args: { files: [{ path: h.manuscript }] } }, undefined)
    expect(h.results().at(-1)?.isError).toBe(false)
    expect(JSON.stringify(h.review())).toBe(pending)
  }
})

it('rejects non-image routes, naming image-capable models of the provider, and missing video inputs', async () => {
  const h = await fixture()
  vi.spyOn(h.ctx.llm, 'resolveModelInfo').mockResolvedValue({ provider: 'synthetic', id: 'vision', name: 'vision', inputModalities: ['text'] })
  vi.spyOn(h.ctx.llm, 'listModels').mockResolvedValue([{ provider: 'synthetic', id: 'text-only', name: 'text-only', inputModalities: ['text'] },
    { provider: 'synthetic', id: 'seer', name: 'seer', inputModalities: ['text', 'image'] }])
  await h.run(h.call('scan'), undefined)
  const refused = JSON.stringify(h.results().at(-1))
  expect(refused).toContain('VIDEO_MODEL_NO_IMAGES: 当前模型 vision 不能看图片')
  expect(refused).toContain('（例如 seer）')
  expect(refused).not.toContain('text-only')
  vi.spyOn(h.ctx.llm, 'listModels').mockRejectedValue(new Error('catalog offline'))
  await h.run(h.call('scan'), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('请让用户在模型选择里换成能看图的模型再继续')
  await rm(h.input)
  await h.run(h.call('scan'), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('regular file')
})

it('never shows more frames in one batch than one message may carry images', async () => {
  const imagesShown = async (cap: number | undefined) => {
    const h = await fixture({ config: { reviewBatchFrames: 16 } })
    if (cap !== undefined) {
      Object.defineProperty(h.ctx.attachments, 'imageLimits', { value: { ...h.ctx.attachments.imageLimits, maxImagesPerMessage: cap }, configurable: true })
    }
    await h.run(h.call('scan'), undefined)
    await h.run(h.call('next'), undefined)
    return h.results().at(-1)!.content.filter(block => block.type === 'image').length
  }
  expect(await imagesShown(undefined)).toBeGreaterThan(1)
  expect(await imagesShown(1)).toBe(1)
})

it('retains a pending scan when the source changes before scan completion', async () => {
  const h = await fixture(), stat = h.ctx.fs.stat.bind(h.ctx.fs)
  let reads = 0
  vi.spyOn(h.ctx.fs, 'stat').mockImplementation(async (target, signal) => {
    const value = await stat(target, signal)
    return target.displayPath === h.input && ++reads > 1 && value !== undefined ? { ...value, version: FsVersion('changed') } : value
  })
  await h.run(h.call('scan'), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_REVIEW_SOURCE_CHANGED')
  expect(h.review().scan_complete).toBe(false)
})

it('rejects extraction without a verified timestamp and invalid scan metadata', async () => {
  const h = await fixture(), media = Media.runMedia
  const spy = vi.spyOn(Media, 'runMedia').mockImplementation(async (...args) => {
    const output = await media(...args)
    return args[1].some(argument => argument.includes('showinfo')) ? { ...output, diagnostic: '' } : output
  })
  await h.run(h.call('scan'), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('source timestamp')
  expect(h.review().frames.every(frame => !frame.exposed)).toBe(true)
  const saved = h.review()
  spy.mockImplementation(async (...args) => {
    const output = await media(...args)
    return args[1].some(argument => argument.includes('gte(scene,0)')) ? { ...output, bytes: Buffer.from('invalid metadata') } : output
  })
  await appendFile(h.input, 'revision')
  await h.run(h.call('scan'), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_SCAN_INCOMPLETE')
  expect(h.review()).toEqual(saved)
  await h.run(h.call('status'), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_REVIEW_SOURCE_CHANGED')
})

it('uses path labels when no episode name is supplied and denies execution without a Session', async () => {
  const h = await fixture()
  await h.run({ name: 'video_inspect', args: { file_path: h.input, method: 'metadata' } },
    { name: 'video_inspect', args: { file_path: h.input } }, undefined)
  expect(h.review().episode).toBe(h.input)
  const result = await executeToolFixture(h.ctx, { name: 'video_inspect', arguments: { file_path: h.input, method: 'status' },
    callId: ToolCallId('no-session-review'), signal: new AbortController().signal })
  expect(JSON.stringify(result)).toContain('initiating Session')
  await h.handle.dispose()
})

it('blocks a separately registered overview tool from bypassing the fixed scan policy', async () => {
  const h = await fixture()
  h.ctx.tools.register(defineTool({ name: 'video_contact_sheet', description: 'Legacy overview.', parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] }, execute: async () => 'unused' }))
  await h.run({ name: 'video_contact_sheet', args: {} }, undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_REVIEW_REQUIRED')
})

it('lets complete review make gap-free frame strips and close-read frames with the video contact sheet', async () => {
  const h = await fixture({ config: { reviewContactSheets: true } })
  await h.run({ name: 'video_contact_sheet', args: { file_path: h.input, columns: 6, rows: 2, frame_interval_seconds: 0.25,
    start_seconds: 0, end_seconds: 3 } }, undefined)
  const strip = h.results().at(-1)!
  expect(strip.isError).toBe(false)
  expect(JSON.stringify(strip)).not.toContain('VIDEO_REVIEW_REQUIRED')
  expect(strip.content.some(block => block.type === 'image')).toBe(true)
  await h.run({ name: 'video_contact_sheet', args: { file_path: h.input, columns: 3, rows: 1, timestamps_seconds: [1.5, 1, 1.25],
    start_seconds: 1, end_seconds: 2 } }, undefined)
  const close = h.results().at(-1)!
  expect(close.isError).toBe(false)
  expect(close.content.some(block => block.type === 'image')).toBe(true)
  expect(reviewsOf(h.readReviews, h.agent.session)[h.input]).toBeUndefined()
})

it.each([
  ['the default overview', {}],
  ['a frame count', { frame_count: 12 }],
  ['scene sampling', { strategy: 'scene' }],
  ['spacing wider than the strip limit', { frame_interval_seconds: 1 }],
  ['moments further apart than the strip limit', { timestamps_seconds: [0, 2] }],
  ['moments combined with spacing', { timestamps_seconds: [0], frame_interval_seconds: 0.25 }],
  ['a moment that is not a list', { timestamps_seconds: 1 }],
  ['an empty moment list', { timestamps_seconds: [] }],
  ['a moment that is not a number', { timestamps_seconds: ['1'] }],
])('still refuses %s from the video contact sheet during complete review', async (_name, extra) => {
  const h = await fixture({ config: { reviewContactSheets: true } })
  await h.run({ name: 'video_contact_sheet', args: { file_path: h.input, ...extra } }, undefined)
  const refusal = JSON.stringify(h.results().at(-1))
  expect(refusal).toContain('VIDEO_REVIEW_REQUIRED')
  expect(refusal).toContain('frame_interval_seconds 不超过 0.25 秒')
})

it('requires observation services and handles a nameless image reference without inventing a name', async () => {
  const h = await fixture(), empty = new Context()
  try {
    await expect(installReviewState(empty)).rejects.toThrow('sessionProjections')
    await expect(applyCompleteReview(empty, h.config, { track: async (exec, operation) => operation(exec.signal),
      capacity: async (_exec, signal, work) => work(signal) }, async () => {}))
      .rejects.toThrow('sessionProjections and llm')
    expect(reviewImage({ id: 'F00001', time: 0, reasons: [], exposed: false,
      image: { attachmentId: 'sha256:' + '0'.repeat(64), mediaType: 'image/png', bytes: 1, width: 1, height: 1 } })).not.toHaveProperty('name')
  } finally { await empty.fiber.dispose() }
  await h.plugin.dispose()
  expect(reviewsOf(h.readReviews, h.agent.session)).toEqual({})
})

it('rejects malformed durable review updates during projection recovery', async () => {
  const h = await fixture()
  expect(() => {
    h.agent.session.append('video/review', { kind: 'update', path: h.input, id: VideoReviewId('missing'), frames: [],
      frame_count: 1, scanned_until: 1, scan_complete: false })
    reviewsOf(h.readReviews, h.agent.session)
  }).toThrow('matching source revision')
})

it('rejects a durable update that omits a newly introduced frame', async () => {
  const h = await fixture()
  await h.run(h.call('scan'), undefined)
  expect(() => {
    h.agent.session.append('video/review', { kind: 'update', path: h.input, id: h.review().id, frames: [],
      frame_count: h.review().frames.length + 1, scanned_until: 3, scan_complete: true })
    reviewsOf(h.readReviews, h.agent.session)
  }).toThrow('missing a frame')
})

it('requires one original frame location per analysis image and retains source-time continuity', () => {
  const config = Video.Config({ reviewAnalysisFps: 4, reviewCheckpointSeconds: 20 })
  const size = 48 * 32 * 3
  const samples = Array.from({ length: 5 }, (_, index) => ({ time: index / 4,
    decode: { start_seconds: 0, frame_index: index } }))
  expect(() => appearanceCandidates(Buffer.alloc(size * 2), config, samples)).toThrow('incomplete')
  expect(appearanceCandidates(Buffer.alloc(size * 5), config, samples)).toEqual([0])
})

it('rejects invalid scan times and an original frame inventory that cannot identify the analysis images', async () => {
  const h = await fixture(), media = Media.runMedia
  const spy = vi.spyOn(Media, 'runMedia').mockImplementation(async (...args) => {
    const output = await media(...args)
    return args[1].some(argument => argument.includes('gte(scene,0)'))
      ? { ...output, bytes: Buffer.from('frame:0 pts:0 pts_time:bad\nlavfi.scene_score=0.9\n') } : output
  })
  const ffmpeg = await h.ctx.subprocess.resolveExecutable('ffmpeg')
  const scan = () => scanReviewFrames(h.ctx, h.input, 1, ffmpeg, h.config, { mode: 'danger-full-access', workspaceRoot: h.root },
    new AbortController().signal, () => {})
  await expect(scan()).rejects.toThrow('invalid decoded timecode')
  spy.mockImplementation(async (...args) => {
    const output = await media(...args)
    return args[1].some(argument => argument.includes('gte(scene,0)'))
      ? { ...output, bytes: Buffer.from('frame:0 pts:0 pts_time:0.9\nlavfi.scene_score=0.9\n') } : output
  })
  await expect(scan()).rejects.toThrow('analysis source time is missing or ambiguous')
})

it('refuses a changed video during batch extraction and requires scanning its new revision', async () => {
  const h = await fixture()
  await h.run(h.call('scan'), h.record, undefined)
  const stat = h.ctx.fs.stat.bind(h.ctx.fs)
  let reads = 0
  const spy = vi.spyOn(h.ctx.fs, 'stat').mockImplementation(async (target, signal) => {
    const value = await stat(target, signal)
    return target.displayPath === h.input && ++reads > 1 && value !== undefined ? { ...value, version: FsVersion('changed') } : value
  })
  await h.run(h.call('next'), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_REVIEW_SOURCE_CHANGED')
  spy.mockRestore()
  await appendFile(h.input, 'new source')
  await h.run(h.call('status'), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_REVIEW_SOURCE_CHANGED')
})

it('preserves pending frames when additional context exceeds the product budget', async () => {
  const h = await fixture()
  await h.run(h.call('scan'), undefined)
  const count = h.review().frames.length
  await h.plugin.dispose()
  await h.ctx.plugin(Video, Video.Config({ requireCompleteReview: true, reviewBatchFrames: 2,
    reviewChunkSeconds: 2, reviewMaxFrames: count })).await()
  await h.run(h.call('observe', { observations: [{ frame_id: 'F00001', visible: '画面是红色背景，没有可见人物或道具。',
    change: '初始画面。', uncertainty: '需核对邻近画面。' }] }), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_SCAN_LIMIT')
  expect(h.review().frames.every(frame => frame.observation === undefined)).toBe(true)
})

it('keeps independent model requests outside the episode admission ledger', async () => {
  const h = await fixture()
  await h.run(h.call('scan'), undefined)
  const { sessionId: _session, ...request } = h.adapter.requests[0]!
  for await (const chunk of h.ctx.llm.stream(request)) { void chunk }
  expect(h.review().frames.filter(frame => frame.exposed)).toHaveLength(2)
})

it('publishes all observations, reuses unchanged reports, and refuses changed report bytes', async () => {
  const h = await fixture()
  await h.run(h.call('scan'), undefined)
  while (h.review().frames.some(frame => frame.observation === undefined)) await h.run(h.call('next'), h.record, undefined)
  const directory = join(h.root, '.muse/video-observations')
  const reports = await readdir(directory)
  expect(reports).toHaveLength(1)
  await h.run(h.call('status'), undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
  await writeFile(join(directory, reports[0]!), 'changed report')
  await h.run(h.call('status'), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_OBSERVATION_REPORT_CHANGED')
  expect(h.review().frames.every(frame => frame.observation !== undefined)).toBe(true)
})

it('reuses saved frames after a later extraction in the same batch fails', async () => {
  const h = await fixture(), media = Media.runMedia
  let extractions = 0
  vi.spyOn(Media, 'runMedia').mockImplementation(async (...args) => {
    if (args[1].includes('image2pipe') && ++extractions === 2) throw Error('Synthetic second-frame extraction failure')
    return media(...args)
  })
  await h.run(h.call('scan'), undefined)
  expect(h.results().at(-1)?.isError).toBe(true)
  expect(h.review().frames.filter(frame => frame.image !== undefined)).toHaveLength(1)
  expect(h.review().frames.every(frame => !frame.exposed)).toBe(true)
  await h.plugin.dispose()
  await h.ctx.plugin(Video, h.config).await()
  expect(h.review().frames.filter(frame => frame.image !== undefined)).toHaveLength(1)
  await h.run(h.call('next'), undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
  expect(extractions).toBe(3)
  expect(h.review().frames.filter(frame => frame.exposed)).toHaveLength(2)
})

it('publishes revised observations separately and retains the previous report', async () => {
  const h = await fixture()
  await h.run(h.call('scan'), undefined)
  while (h.review().frames.some(frame => frame.observation === undefined)) await h.run(h.call('next'), h.record, undefined)
  const directory = join(h.root, '.muse/video-observations')
  const [previous] = await readdir(directory)
  const original = await readFile(join(directory, previous!), 'utf8')
  await h.run(h.call('observe', { observations: [{ frame_id: 'F00001', visible: '画面为红色背景，边缘没有可见人物。',
    change: '开头背景保持红色。', uncertainty: '' }] }), undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
  expect(await readdir(directory)).toHaveLength(2)
  expect(await readFile(join(directory, previous!), 'utf8')).toBe(original)
})

it.each(['offload', 'offload-throw'] as const)('reduces transport batches after %s without marking omitted frames as viewed', async (failure) => {
  const h = await fixture({ offload: true })
  await h.run(h.call('scan'), failure, undefined)
  expect(h.agent.session.snapshotEvents().some(event => event.type === 'image/offload')).toBe(true)
  expect(h.review().frames.filter(frame => frame.exposed).length).toBeLessThan(2)
  await h.run(h.call('next'), undefined)
  expect(h.results().at(-1)!.content.filter(block => block.type === 'image')).toHaveLength(1)
  expect(h.review().frames.every(frame => frame.observation === undefined)).toBe(true)
})

it.each(['offload', 'offload-throw'] as const)('keeps transport batches after %s only removes previously viewed image history', async (failure) => {
  const h = await fixture({ offload: true })
  await h.run(h.call('scan'), h.record, h.call('next'), failure, undefined)
  expect(h.agent.session.snapshotEvents().some(event => event.type === 'image/offload')).toBe(true)
  expect(h.review().frames.filter(frame => frame.exposed)).toHaveLength(4)
  expect(h.review().frames.filter(frame => frame.observation !== undefined)).toHaveLength(2)
  await h.run(h.call('next'), undefined)
  expect(h.results().at(-1)!.content.filter(block => block.type === 'image')).toHaveLength(2)
  expect(h.review().frames.filter(frame => frame.observation !== undefined)).toHaveLength(2)
})

it.each([true, false])('offloads the images of observed frames only when offloadObservedFrames is %s', async (enabled) => {
  const h = await fixture({ offload: true, config: { offloadObservedFrames: enabled } })
  await h.run(h.call('scan'), h.record, h.call('next'), undefined)
  const review = h.review()
  const observed = new Set(review.frames.filter(frame => frame.observation !== undefined).map(frame => `${review.id}/${frame.id}`))
  const images: { label: string | undefined; offloaded: boolean }[] = []
  for (const message of h.agent.session.deriveMessages()) {
    let label: string | undefined
    for (const block of message.content) {
      if (block.type === 'text') label = /^VIDEO_FRAME (\S+) /u.exec(block.text)?.[1] ?? label
      if (block.type === 'image') images.push({ label, offloaded: block.offloaded === true })
    }
  }
  expect(observed.size).toBeGreaterThan(0)
  expect(images.some(image => image.label !== undefined && !observed.has(image.label))).toBe(true)
  for (const image of images) expect(image.offloaded).toBe(enabled && image.label !== undefined && observed.has(image.label))
})

const FRAME_REMOVED = '该帧图已在之前的步骤中展示给你，为控制请求大小已从之后的请求中移除。你当时记录的observe仍有效；需要再看时，单帧用video_inspect的revisit，待查看帧用next。'
const retainedImages = (h: Awaited<ReturnType<typeof fixture>>, index: number) => h.adapter.requests[index]!.messages
  .flatMap(message => message.content).filter(block => block.type === 'image' && block.offloaded !== true).length

it.each([true, false])('keeps an unrecorded batch as images through a busy error, retries and detours when offloadObservedFrames is %s',
  async (enabled) => {
    const h = await fixture({ offload: true, config: { offloadObservedFrames: enabled } })
    let busy = true
    h.ctx.tools.guard(exec => exec.name === 'video_inspect' && busy && JSON.stringify(exec.arguments).includes('"next"')
      ? (busy = false, 'VIDEO_INSPECT_BUSY: Video inspection is busy. Call the tool again.') : undefined)
    const invalid = h.call('observe', { observations: [{ frame_id: 'F99999', visible: '画面为红色背景，没有可见人物。', change: '无变化说明。', uncertainty: '' }] })
    await h.run(h.call('scan'), h.call('next'), invalid, h.call('status'), { name: 'screenplay_export_docx', args: {} }, 'fail')
    expect(h.results().filter(result => result.isError)).toHaveLength(2)
    const batch = retainedImages(h, 1), detours = h.adapter.requests.length
    expect(batch).toBeGreaterThan(0)
    for (let index = 2; index < detours; index++) expect(retainedImages(h, index)).toBe(batch)
    await h.run(h.call('next'), h.call('status'), undefined)
    expect(retainedImages(h, detours)).toBe(batch)
    expect(retainedImages(h, detours + 1)).toBe(batch * 2)
    expect(retainedImages(h, detours + 2)).toBe(enabled ? batch : batch * 2)
    expect(h.review().frames.every(frame => frame.observation === undefined)).toBe(true)
    await h.run(h.record, undefined)
    expect(retainedImages(h, h.adapter.requests.length - 1)).toBe(enabled ? 0 : batch * 2)
    const removed = h.agent.session.deriveMessages().flatMap(message => message.content)
      .filter(block => block.type === 'image' && block.offloaded === true)
    expect(removed).toHaveLength(enabled ? batch * 2 : 0)
    for (const block of removed) expect(block).toMatchObject({ offloadNotice: FRAME_REMOVED })
    const text = projectOffloadedImages(h.adapter.requests.at(-1)!.messages, () => 'request-limit placeholder')
      .flatMap(message => message.content).flatMap(block => block.type === 'text' ? [block.text] : [])
    expect(text.filter(line => line.endsWith(`: ${FRAME_REMOVED}]`))).toHaveLength(enabled ? batch * 2 : 0)
    expect(text).not.toContain('request-limit placeholder')
  })

it('removes a revisit result after one reply and keeps the request-limit text for request-limit omissions', async () => {
  const h = await fixture({ offload: true, config: { offloadObservedFrames: true } })
  await h.run(h.call('scan'), h.record, undefined)
  const recorded = h.review().frames.filter(frame => frame.observation !== undefined).map(frame => frame.id)
  await h.run(h.call('revisit', { frame_ids: recorded }), h.call('status'), undefined)
  const revisit = h.results().find(result => result.content.some(block => block.type === 'text' && block.text.includes('重看缓存原图')))!
  const shown = (index: number) => h.adapter.requests[index]!.messages.find(message => message.id === revisit.id)!.content
    .filter(block => block.type === 'image' && block.offloaded !== true).length
  const replied = h.adapter.requests.length - 2
  expect(shown(replied)).toBe(recorded.length)
  expect(shown(replied + 1)).toBe(0)
  await h.run(h.call('next'), 'offload', undefined)
  const limited = h.agent.session.deriveMessages().flatMap(message => message.content)
    .filter(block => block.type === 'image' && block.offloaded === true && block.offloadNotice === undefined)
  expect(limited.length).toBeGreaterThan(0)
  expect(projectOffloadedImages(h.agent.session.deriveMessages(), () => 'request-limit placeholder')
    .flatMap(message => message.content).filter(block => block.type === 'text' && block.text === 'request-limit placeholder'))
    .toHaveLength(limited.length)
})

it.each(['close', 'fresh_scan'] as const)('removes frame images whose review stopped awaiting them after %s', async (method) => {
  const h = await fixture({ offload: true, config: { offloadObservedFrames: true } })
  await h.run(h.call('scan'), method === 'close' ? h.call('close') : h.call('scan', { fresh_scan: true }), h.call('status'), undefined)
  const last = h.adapter.requests.length - 1
  expect(retainedImages(h, 1)).toBeGreaterThan(0)
  expect(retainedImages(h, last)).toBe(method === 'close' ? 0 : retainedImages(h, 1))
  const current = h.review().id
  const labels = h.agent.session.deriveMessages().flatMap((message) => {
    let label: string | undefined
    return message.content.flatMap((block) => {
      if (block.type === 'text') label = /^VIDEO_FRAME (\S+) /u.exec(block.text)?.[1] ?? label
      return block.type === 'image' && block.offloaded !== true ? [label] : []
    })
  })
  expect(labels.every(label => method === 'fresh_scan' && label?.startsWith(`${current}/`))).toBe(true)
})

it.each([true, false])('tells the model how seen frame images leave context only when offloadObservedFrames is %s', async (enabled) => {
  const h = await fixture({ offload: true, config: { offloadObservedFrames: enabled } })
  await h.run(h.call('scan'), h.call('status'), undefined)
  const note = (index: number) => h.results()[index]!.content.some(block => block.type === 'text' && block.text.startsWith('帧图说明：'))
  expect(note(0)).toBe(enabled)
  expect(note(1)).toBe(enabled)
  if (enabled) {
    const results = h.results().map(result => result.content.filter(block => block.type === 'text').map(block => block.text).join('\n'))
    expect(results[0]).toContain('本次工具结果附带2张图片')
    expect(results[1]).toContain('本次工具结果仅返回文字，没有新图片')
    expect(results[1]).toContain('status等进度查询不会重新附图')
    expect(h.results()[1]!.content.some(block => block.type === 'image')).toBe(false)
  }
  expect(h.ctx.tools.get('video_inspect')!.description.includes('已在之前的步骤中展示给你')).toBe(enabled)
})

it('omits a labelled frame image in a Host user message after one reply while its unrecorded tool-result copy stays', async () => {
  const h = await fixture({ offload: true, config: { offloadObservedFrames: true } })
  await h.run(h.call('scan'), undefined)
  const review = h.review(), frame = review.frames.find(row => row.image !== undefined)!
  const image = h.results()[0]!.content.find(block => block.type === 'image')!
  h.adapter.plans = [h.call('status'), undefined]
  h.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [
    { type: 'text', text: `VIDEO_FRAME ${review.id}/${frame.id} evidence` }, image] }))
  await h.agent.whenIdle()
  const evidence = (index: number) => h.adapter.requests[index]!.messages.filter(message => message.role === 'user')
    .flatMap(message => message.content).filter(block => block.type === 'image' && block.offloaded !== true).length
  expect(evidence(2)).toBe(1)
  expect(evidence(3)).toBe(0)
  expect(retainedImages(h, 3)).toBe(retainedImages(h, 1))
  const messages = h.agent.session.deriveMessages().filter(message => message.role === 'user')
  expect(messages.flatMap(message => message.content).filter(block => block.type === 'image'))
    .toEqual([{ ...image, offloaded: true, offloadNotice: FRAME_REMOVED }])
})

it.each([true, false])('returns the next batch from observe only when reviewObserveNextBatch is %s', async (enabled) => {
  const h = await fixture({ config: { reviewObserveNextBatch: enabled } })
  await h.run(h.call('scan'), h.record, undefined)
  const pending = h.review().frames.filter(frame => frame.observation === undefined)
  expect(pending.length).toBeGreaterThan(0)
  const images = h.results()[1]!.content.filter(block => block.type === 'image').length
  expect(images).toBe(enabled ? Math.min(2, pending.length) : 0)
  expect(h.ctx.tools.get('video_inspect')!.description.includes('不必再调用next')).toBe(enabled)
})

it('returns no further images from observe once every frame is recorded', async () => {
  const h = await fixture({ config: { reviewObserveNextBatch: true } })
  await h.run(h.call('scan'), undefined)
  for (let step = 0; step < 40 && h.review().frames.some(frame => frame.observation === undefined); step++) await h.run(h.record, undefined)
  expect(h.review().frames.every(frame => frame.observation !== undefined)).toBe(true)
  expect(h.results().at(-1)!.content.some(block => block.type === 'image')).toBe(false)
})

it('shrinks a partially oversized new batch to its retained pending count rather than always to one', async () => {
  const h = await fixture({ offload: true, config: { reviewBatchFrames: 3 } })
  await h.run(h.call('scan'), 'offload', undefined)
  expect(h.review().frames.filter(frame => frame.exposed)).toHaveLength(2)
  await h.run(h.call('next'), undefined)
  expect(h.results().at(-1)!.content.filter(block => block.type === 'image')).toHaveLength(2)
  expect(h.review().frames.every(frame => frame.observation === undefined)).toBe(true)
})

it('does not attribute unrelated image requests or their budget failures to an episode', async () => {
  const h = await fixture()
  await h.run(h.call('scan'), undefined)
  const { sessionId: _session, ...request } = h.adapter.requests[0]!
  const image = reviewImage(h.review().frames[0]!)
  if (image === undefined) throw Error('Expected extracted image')
  h.adapter.plans = ['offload']
  const messages = [createUserMessage({ source: { kind: 'user' }, content: [
    { type: 'text', text: 'Unrelated image request.' }, { type: 'image', attachment: image },
  ] }), createAssistantMessage({ source: { provider: 'synthetic', model: 'vision' },
    content: [{ type: 'image', attachment: image }] })]
  for await (const chunk of h.ctx.llm.stream({ ...request, messages })) { void chunk }
  await h.run(h.call('next'), undefined)
  expect(h.results().at(-1)!.content.filter(block => block.type === 'image')).toHaveLength(2)
})

it('completes a scan whose last interval would be shorter than one analysis sample', async () => {
  const h = await fixture({ config: { reviewChunkSeconds: 1 } })
  await rm(h.input)
  const ffmpeg = await h.ctx.subprocess.resolveExecutable('ffmpeg')
  await runMedia(h.ctx, [ffmpeg, '-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=red:s=96x64:r=25:d=2.04',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', h.input], { mode: 'danger-full-access', workspaceRoot: h.root }, undefined,
  { timeoutMs: 20_000, maxBytes: 1024, graceMs: 1000 })
  const calls = vi.spyOn(Media, 'runMedia')
  await h.run(h.call('scan'), undefined)
  expect(h.results().filter(result => result.isError)).toEqual([])
  expect(h.review().scan_complete).toBe(true)
  expect(h.review().scanned_until).toBe(h.review().duration)
  // Two intervals, 0–1 s and 1–2.04 s, each run cut detection and thumbnail sampling once.
  expect(calls.mock.calls.filter(([, argv]) => argv.some(argument => argument.includes('gte(scene,0)')))).toHaveLength(2)
  expect(h.review().frames.at(-1)?.reasons).toContain('closing')
}, 30_000)

it('decodes the exact first frame after a cut in a later scan chunk', async () => {
  const h = await fixture()
  await rm(h.input)
  const ffmpeg = await h.ctx.subprocess.resolveExecutable('ffmpeg')
  await runMedia(h.ctx, [ffmpeg, '-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=red:s=96x64:r=10:d=2.5',
    '-f', 'lavfi', '-i', 'color=blue:s=96x64:r=10:d=0.5', '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', h.input], { mode: 'danger-full-access', workspaceRoot: h.root }, undefined,
  { timeoutMs: 20_000, maxBytes: 1024, graceMs: 1000 })
  await h.run(h.call('scan'), undefined)
  const first = h.review().frames.filter(frame => frame.image !== undefined).map(frame => ({ frame_id: frame.id,
    visible: '画面是红色背景，没有人物、动作或道具。', change: '此时仍是切镜前的红色画面。', uncertainty: '' }))
  await h.run(h.call('observe', { observations: first }), h.call('next'), undefined)
  for (let batch = 0; batch < h.review().frames.length
    && h.review().frames.find(frame => frame.reasons.includes('cut'))?.image === undefined; batch++) {
    await h.run(h.record, h.call('next'), undefined)
  }
  const frame = h.review().frames.find(frame => frame.reasons.includes('cut'))!
  expect(frame.decode).toEqual({ start_seconds: 2, frame_index: 5 })
  expect(frame.decoded_time).toBe(2.5)
  const reference = reviewImage(frame)
  if (reference === undefined) throw Error('Expected decoded cut image')
  const image = await h.ctx.attachments.readImage(reference)
  const pixel = await sharp(image.data).removeAlpha().raw().toBuffer()
  expect(pixel[2]).toBeGreaterThan(200)
  expect(pixel[0]).toBeLessThan(30)
})

it('honors the configured JPEG encoding while preserving original frame evidence', async () => {
  const h = await fixture({ config: { frameFormat: 'jpeg', frameJpegQuality: 2 } })
  await h.run(h.call('scan'), undefined)
  const frame = h.review().frames[0]!
  expect(frame.image?.mediaType).toBe('image/jpeg')
  const reference = reviewImage(frame)
  if (reference === undefined) throw Error('Expected JPEG observation')
  const image = await h.ctx.attachments.readImage(reference)
  expect([...image.data.subarray(0, 2)]).toEqual([255, 216])
  expect(frame.exposed).toBe(true)
})

it('keeps a chunk-boundary cut when the output cutoff allows decoder lookahead', async () => {
  const h = await fixture({ cutSeconds: 2 }), media = Media.runMedia
  vi.spyOn(Media, 'runMedia').mockImplementation(async (ctx, argv, ...rest) => {
    if (!argv.some(argument => argument.includes('gte(scene,0)')) && !argv.includes('rawvideo')) {
      return media(ctx, argv, ...rest)
    }
    // Filter evaluation can run ahead of the output -t cutoff.
    // Delay only the output cutoff; retain real decoding and filter evaluation.
    if (!argv.includes('-t')) return media(ctx, argv, ...rest)
    const delayed = [...argv], duration = delayed.indexOf('-t') + 1
    delayed[duration] = String(Number(delayed[duration]) + 0.5)
    return media(ctx, delayed, ...rest)
  })
  await h.run(h.call('scan'), undefined)
  expect(h.results().filter(result => result.isError)).toEqual([])
  expect(h.review()).toMatchObject({ scan_complete: true, scanned_until: 3 })
  const cut = h.review().frames.find(frame => frame.reasons.includes('cut'))
  expect(cut).toMatchObject({ time: 2, decode: { start_seconds: 0, frame_index: 20 } })
  await h.run(h.record, h.call('next'), undefined)
  const observed = h.review().frames.find(frame => frame.id === cut?.id)
  if (observed === undefined) throw Error('Missing chunk-boundary cut')
  expect(observed.decoded_time).toBe(2)
  const reference = reviewImage(observed)
  if (reference === undefined) throw Error('Expected exact chunk-boundary image')
  const image = await h.ctx.attachments.readImage(reference)
  const pixel = await sharp(image.data).removeAlpha().raw().toBuffer()
  expect(pixel[2]).toBeGreaterThan(200)
  expect(pixel[0]).toBeLessThan(30)
})


it('requires saved review identity and current source when reopening and preserves an active legacy review', async () => {
  const h = await fixture()
  await h.run(h.call('scan'), undefined)
  const before = h.review()
  await h.run(h.call('reopen'), undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
  expect(h.review()).toEqual(before)
  await h.run({ name: 'video_inspect', args: { method: 'reopen', file_path: h.input, reason: '继续核对镜头。' } }, undefined)
  expect(h.review().follow_up).toEqual({ status: 'active', reason: '继续核对镜头。' })
  const reopened = h.review()
  await h.run({ name: 'video_inspect', args: { method: 'close', file_path: h.manuscript } }, undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_REVIEW_REQUIRED')
  await h.run({ name: 'video_inspect', args: { method: 'reopen', file_path: h.manuscript } }, undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_REVIEW_REQUIRED')
  await appendFile(h.input, 'changed source before reopen')
  await h.run(h.call('reopen'), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_REVIEW_SOURCE_CHANGED')
  expect(h.review()).toEqual(reopened)
})

it('rejects supplemental timestamps for non-scan methods before changing saved observations', async () => {
  const h = await fixture()
  await h.run(h.call('status', { timestamps_seconds: [0.5] }), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('补看时间仅用于scan')
  expect(reviewsOf(h.readReviews, h.agent.session)).toEqual({})
})

it('rejects an out-of-duration initial supplemental timestamp before creating a review', async () => {
  const h = await fixture()
  await h.run(h.call('scan', { timestamps_seconds: [3] }), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('补看时间必须小于真实视频时长')
  expect(reviewsOf(h.readReviews, h.agent.session)).toEqual({})
})

it('sorts multiple supplemental timestamps and preserves the source review when its frame bound is exceeded', async () => {
  const h = await fixture()
  await h.run(h.call('scan'), undefined)
  const before = h.review()
  await h.plugin.dispose()
  await h.ctx.plugin(Video, Video.Config({ requireCompleteReview: true, reviewBatchFrames: 2,
    reviewChunkSeconds: 2, reviewMaxFrames: before.frames.length })).await()
  await h.run(h.call('scan', { timestamps_seconds: [2.34567, 0.12345] }), undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_SCAN_LIMIT')
  expect(h.review()).toEqual(before)
})

it('keeps legacy report-path presentation separate from missing source-issuance hashes', async () => {
  const h = await fixture()
  await h.run(h.call('metadata'), undefined)
  const block = h.results().at(-1)?.content.find(block => block.type === 'text')
  if (block?.type !== 'text') throw Error('Missing actual metadata output')
  const value = JSON.parse(block.text) as Record<string, unknown>
  const legacy = JSON.stringify({ ...value, path: h.input, source_version: 'legacy-source', observation_report: 'legacy-report.json' })
  const meta = h.ctx.tools.get('video_inspect')?.output.presentationMeta?.({}, legacy)
  expect(meta).toMatchObject({ videoReviewEvidence: { observationReport: 'legacy-report.json' } })
  expect(meta).toHaveProperty('videoReviewEvidence')
  expect((meta as { videoReviewEvidence: object }).videoReviewEvidence).not.toHaveProperty('sha256')
})

it('allows a fork to explicitly start its own scan without changing the inherited review in the parent', async () => {
  const h = await fixture()
  await h.run(h.call('scan'), undefined)
  const parentReview = h.review()
  expect(parentReview.scan_complete).toBe(true)
  const child = await h.ctx.agents.create({ sessionId: SessionId('fresh-scan-child'),
    meta: { cwd: h.root, isSeeded: true, parentSession: h.agent.session.id },
    inheritedEventCount: h.agent.session.seq, seed: h.agent.session.snapshotEvents(),
    agentOptions: { provider: 'synthetic', model: 'vision' } })
  try {
    const call = async (method: string, fresh_scan?: boolean) => executeToolFixture(h.ctx, {
      name: h.reviewTool, arguments: { file_path: h.input, method, ...(fresh_scan === undefined ? {} : { fresh_scan }) },
      callId: ToolCallId(`fork-${method}-${String(fresh_scan)}`), signal: new AbortController().signal, agent: child.agent,
    })
    const cached = await call('scan')
    expect(cached.isError).toBe(false)
    expect(reviewsOf(h.readReviews, child.agent.session)[h.input]?.id).toBe(parentReview.id)
    const invalid = await call('status', true)
    expect(invalid.isError).toBe(true)
    expect(JSON.stringify(invalid)).toContain('fresh_scan仅用于scan')
    const fresh = await call('scan', true)
    expect(fresh.isError).toBe(false)
    const freshReview = reviewsOf(h.readReviews, child.agent.session)[h.input]
    expect(freshReview?.id).not.toBe(parentReview.id)
    expect(freshReview?.scan_complete).toBe(true)
    expect(freshReview?.frames.every(frame => frame.observation === undefined)).toBe(true)
    expect(h.review()).toEqual(parentReview)
  } finally { await child.dispose() }
}, 30_000)

it('ignores an unresolvable saved source while selecting one exact provider alias', async () => {
  const h = await fixture(), missing = 'unresolvable-saved.mp4', alias = relative(h.root, h.input)
  const fields = { episode: 'episode-1', source_version: 'recorded-source', duration: 80,
    scanned_until: 0, scan_complete: false, frames: [] }
  saveReview(h.readReviews, h.agent.session, { ...fields, id: VideoReviewId('unresolvable-saved'), path: missing })
  saveReview(h.readReviews, h.agent.session, { ...fields, id: VideoReviewId('selected-alias'), path: alias })
  const original = h.ctx.fs.resolve.bind(h.ctx.fs)
  const resolve = vi.spyOn(h.ctx.fs, 'resolve').mockImplementation(async (path, options) => {
    if (path === missing) throw Error('Saved source cannot be resolved')
    return await original(path, options)
  })
  try {
    await h.run({ name: 'video_inspect', args: { method: 'close', file_path: h.input } }, undefined)
    expect(h.results().at(-1)?.isError).toBe(false)
    const reviews = reviewsOf(h.readReviews, h.agent.session)
    expect(reviews[alias]?.follow_up?.status).toBe('closed')
    expect(reviews[missing]?.follow_up).toBeUndefined()
  } finally { resolve.mockRestore() }
})

it('requires one saved review when portable provider aliases resolve to the same source', async () => {
  const h = await fixture(), alias = relative(h.root, h.input), secondPath = `./${alias}`
  const fields = { episode: 'episode-1', source_version: 'recorded-source', duration: 80,
    scanned_until: 0, scan_complete: false, frames: [] }
  const first = { ...fields, id: VideoReviewId('first-portable-alias'), path: alias }
  const second = { ...fields, id: VideoReviewId('second-portable-alias'), path: secondPath }
  saveReview(h.readReviews, h.agent.session, first)
  saveReview(h.readReviews, h.agent.session, second)
  const other = join(h.root, 'other-source.mp4')
  await copyFile(h.input, other)
  await h.run({ name: 'video_inspect', args: { method: 'close', review_id: first.id, file_path: other } }, undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_REVIEW_SELECTOR')
  await h.run({ name: 'video_inspect', args: { method: 'close', file_path: h.input } }, undefined)
  expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_REVIEW_SELECTOR')
  expect(reviewsOf(h.readReviews, h.agent.session)[alias]?.follow_up).toBeUndefined()
  expect(reviewsOf(h.readReviews, h.agent.session)[secondPath]?.follow_up).toBeUndefined()
  await h.run({ name: 'video_inspect', args: { method: 'close', file_path: h.input, review_id: first.id } }, undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
  expect(reviewsOf(h.readReviews, h.agent.session)[alias]?.follow_up?.status).toBe('closed')
  expect(reviewsOf(h.readReviews, h.agent.session)[secondPath]?.follow_up).toBeUndefined()
})

const TILE = { contactTileWidth: 160 } as const
const gridded = (call: RoutedCall): RoutedCall => ({ ...call, args: { ...call.args, contact_sheet: true } })
const texts = (content: readonly ContentBlock[]) => content.flatMap(block => block.type === 'text' ? [block.text] : [])
const gridMarkers = (content: readonly ContentBlock[]) => texts(content).filter(text => text.startsWith('VIDEO_FRAME_GRID '))
const gridIds = (marker: string) => (/^VIDEO_FRAME_GRID \S+\/(\S+) /u.exec(marker)?.[1] ?? '').split(',')
/** Frame IDs each result delivered as images, single frames and grid tiles alike, in result order. */
const deliveredBatches = (h: Awaited<ReturnType<typeof fixture>>) => h.results().map(result => [
  ...texts(result.content).flatMap(text => /^VIDEO_FRAME \S+\/(\S+) /u.exec(text)?.[1] ?? []),
  ...gridMarkers(result.content).flatMap(gridIds)]).filter(batch => batch.length > 0)

it.each([true, false])('returns a batch as one captioned grid page only when contact_sheet is %s', async (enabled) => {
  const h = await fixture({ config: TILE })
  await h.run(h.call('scan', enabled ? { contact_sheet: true } : {}), undefined)
  const content = h.results()[0]!.content, review = h.review()
  const shown = review.frames.filter(frame => frame.image !== undefined)
  expect(shown).toHaveLength(2)
  expect(shown.every(frame => frame.exposed)).toBe(true)
  const images = content.flatMap(block => block.type === 'image' ? [block.attachment] : [])
  expect(images).toHaveLength(enabled ? 1 : 2)
  expect(texts(content).filter(text => text.startsWith('VIDEO_FRAME '))).toHaveLength(enabled ? 0 : 2)
  expect(gridMarkers(content)).toEqual(enabled ? [`VIDEO_FRAME_GRID ${review.id}/${shown.map(frame => frame.id).join(',')} 第80集 `
    + '网格图：每格是一帧，格下标注帧号和时间，计为已查看，待逐帧观察记录；单帧原图可用revisit。'] : [])
  expect(shown.map(frame => frame.grid?.attachmentId))
    .toEqual(enabled ? [images[0]!.attachmentId, images[0]!.attachmentId] : [undefined, undefined])
  const summary = z.object({ frames: z.array(z.record(z.string(), z.unknown())) }).loose().parse(JSON.parse(texts(content)[0]!))
  expect(Object.keys(summary)).not.toContain('frame_grids')
  for (const frame of summary.frames) expect(Object.keys(frame)).not.toContain('grid')
  if (!enabled) return
  const page = await sharp((await h.ctx.attachments.readImage(images[0]!)).data).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  // Two 160-pixel cells of the 96x64 source side by side, each above its 20-pixel caption strip.
  expect(page.info).toMatchObject({ width: 320, height: 127, channels: 3 })
  const pixel = (x: number, y: number) => [...page.data.subarray((y * 320 + x) * 3, (y * 320 + x) * 3 + 3)]
  expect(pixel(80, 50)[0]).toBeGreaterThan(200)
  for (const left of [0, 160]) {
    const caption = Array.from({ length: 20 * 150 }, (_, index) => pixel(left + 4 + index % 150, 107 + Math.floor(index / 150)))
    expect(caption.some(([red]) => red! > 160)).toBe(true)
  }
}, 30_000)

it.each([false, true])('shows every frame once across mixed batches and records each tile once with reviewObserveNextBatch %s', async (observeNext) => {
  const h = await fixture({ config: { ...TILE, reviewObserveNextBatch: observeNext } })
  await h.run(gridded(h.call('scan')), undefined)
  for (let batch = 1; batch < 40 && pendingReview(h.review()) > 0; batch++) {
    // Without reviewObserveNextBatch, later next calls alternate between single frames and a grid page.
    if (observeNext) await h.run(() => gridded(h.record()), undefined)
    else await h.run(h.record, h.call('next', { contact_sheet: batch % 2 === 0 }), undefined)
  }
  const review = h.review(), ids = review.frames.map(frame => frame.id)
  const batches = Array.from({ length: Math.ceil(ids.length / 2) }, (_, index) => ids.slice(index * 2, index * 2 + 2))
  expect(pendingReview(review)).toBe(0)
  expect(review.frames.every(frame => frame.exposed && frame.observation !== undefined)).toBe(true)
  expect(h.results().filter(result => result.isError)).toEqual([])
  expect(deliveredBatches(h)).toEqual(batches)
  expect(review.frames.filter(frame => frame.grid !== undefined).map(frame => frame.id)).toEqual(batches
    .filter((batch, index) => batch.length === 2 && (observeNext || index % 2 === 0)).flat())
  const last = z.object({ total: z.number(), recorded: z.number(), complete: z.boolean() }).loose()
    .parse(JSON.parse(texts(h.results().at(-1)!.content)[0]!))
  expect(last).toMatchObject({ total: ids.length, recorded: ids.length, complete: true })
  const report = await readFile(reportPath(h), 'utf8')
  expect(report).toBe(reviewEvidenceJson(review))
  expect(report).not.toContain('"grid"')
}, 60_000)

it('counts tiles of a logged grid page as shown after a failed request and a plugin reload', async () => {
  const h = await fixture({ config: TILE })
  await h.run(gridded(h.call('scan')), 'fail')
  const tiled = h.review().frames.filter(frame => frame.grid !== undefined)
  expect(tiled).toHaveLength(2)
  expect(h.review().frames.some(frame => frame.exposed)).toBe(false)
  await h.plugin.dispose()
  await h.ctx.plugin(Video, h.config).await()
  await h.run(h.call('status'), undefined)
  expect(h.review().frames.filter(frame => frame.exposed).map(frame => frame.id)).toEqual(tiled.map(frame => frame.id))
}, 30_000)

it('revisits a tiled frame at full size before its observation and keeps other selections refused', async () => {
  const h = await fixture({ config: TILE })
  await h.run(gridded(h.call('scan')), undefined)
  const review = h.review(), tile = review.frames.find(frame => frame.grid !== undefined)!
  const untiled = review.frames.find(frame => frame.grid === undefined)!
  await h.run(h.call('revisit', { frame_ids: [tile.id] }), undefined)
  const revisit = h.results().at(-1)!
  expect(revisit.isError).toBe(false)
  expect(texts(revisit.content)).toContain(`VIDEO_FRAME ${review.id}/${tile.id} 第80集 目标${tile.time}s，实际${tile.decoded_time}s：重看缓存原图；待逐图观察记录。`)
  expect(revisit.content.filter(block => block.type === 'image')).toEqual([{ type: 'image', attachment: reviewImage(tile) }])
  expect(h.review().frames.find(frame => frame.id === tile.id)?.observation).toBeUndefined()
  for (const frame_ids of [[untiled.id], ['missing']]) {
    await h.run(h.call('revisit', { frame_ids }), undefined)
    expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_REVISIT_FRAME')
  }
  await h.run(h.record, h.call('revisit', { frame_ids: [tile.id] }), undefined)
  expect(texts(h.results().at(-1)!.content).some(text => text.endsWith('重看缓存原图；原观察保留，供核对。'))).toBe(true)
}, 30_000)

it('removes a grid page from later requests once none of its tiles awaits observation', async () => {
  const h = await fixture({ offload: true, config: { ...TILE, offloadObservedFrames: true } })
  await h.run(gridded(h.call('scan')), undefined)
  const page = h.results()[0]!.content.find(block => block.type === 'image')
  if (page?.type !== 'image') throw Error('Missing grid page')
  expect(texts(h.results()[0]!.content).at(-1)).toContain('本次工具结果附带1张图片（其中1张网格图共2帧），位于各VIDEO_FRAME标记后。')
  const copies = () => h.agent.session.deriveMessages().flatMap(message => message.content)
    .filter(block => block.type === 'image' && block.attachment.attachmentId === page.attachment.attachmentId)
  const [first, second] = h.review().frames.filter(frame => frame.grid !== undefined)
  const observe = (id: string) => h.call('observe', { observations: [{ frame_id: id,
    visible: '画面为完整的纯色背景，没有可见人物和道具。', change: '与相邻画面对照颜色。', uncertainty: '' }] })
  await h.run(observe(first!.id), undefined)
  expect(copies()).toEqual([page])
  await h.run(observe(second!.id), undefined)
  expect(copies()).toEqual([{ ...page, offloaded: true, offloadNotice: FRAME_REMOVED }])
}, 30_000)

it('splits a batch into grid pages of the configured capacity and returns a lone frame singly', async () => {
  const h = await fixture({ config: { ...TILE, reviewBatchFrames: 5, contactColumns: 2, contactRows: 1, frameFormat: 'jpeg' } })
  await h.run(h.call('scan', { contact_sheet: true, timestamps_seconds: [0.2, 0.4, 0.6, 0.8, 1.1] }), undefined)
  const content = h.results()[0]!.content, review = h.review()
  const shown = review.frames.filter(frame => frame.image !== undefined).map(frame => frame.id)
  expect(shown).toHaveLength(5)
  expect(gridMarkers(content).map(gridIds)).toEqual([shown.slice(0, 2), shown.slice(2, 4)])
  expect(gridMarkers(content).map(marker => /网格图(\d\/\d)：/u.exec(marker)?.[1])).toEqual(['1/2', '2/2'])
  expect(texts(content).filter(text => text.startsWith(`VIDEO_FRAME ${review.id}/${shown[4]} `))).toHaveLength(1)
  expect(review.frames.filter(frame => frame.exposed).map(frame => frame.id)).toEqual(shown)
  const lone = review.frames.find(frame => frame.id === shown[4])!
  expect(lone.grid).toBeUndefined()
  const images = content.flatMap(block => block.type === 'image' ? [block.attachment] : [])
  expect(images.map(image => image.mediaType)).toEqual(['image/jpeg', 'image/jpeg', 'image/jpeg'])
  expect(images[0]).toEqual(reviewImage(lone))
}, 30_000)

it.each([{ maxContactPixels: 1 }, { frameFormat: 'jpeg', reviewContactJpegQuality: 100, contactTileWidth: 640, maxContactBytes: 1024 }] as const)(
  'refuses a grid page beyond the deployment limit %j without showing its frames', async (limits) => {
    const h = await fixture({ config: limits })
    await h.run(gridded(h.call('scan')), undefined)
    expect(JSON.stringify(h.results().at(-1))).toContain('VIDEO_REVIEW_GRID_LIMIT')
    expect(h.review().frames.some(frame => frame.exposed || frame.grid !== undefined)).toBe(false)
  }, 30_000)

it('escapes caption markup when composing a grid page', async () => {
  const tile = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#ff0000' } }).png().toBuffer()
  const page = await renderContactPage([{ bytes: tile, label: 'F<1> & \'a\' "b"' }],
    { columns: 1, rows: 1, tileWidth: 160, tileHeight: 160, labelHeight: 20 }, 1_000_000, { format: 'jpeg', quality: 80 })
  expect(await sharp(page).metadata()).toMatchObject({ format: 'jpeg', width: 160, height: 180 })
})

/** An OCR engine that runs on every system, so a `video_ocr` call reaches the work that holds a media slot. */
const SLOT_HOLDING_OCR = { ocrEngine: 'rapidocr', ocrPythonPath: process.execPath } as const

/**
 * Holds the plugin's only media slot with one `video_ocr` call under {@link SLOT_HOLDING_OCR}: its source probe runs before
 * the slot, so the call's second command is the first inside the slot, and it produces nothing until the call is cancelled.
 */
async function holdMediaSlot(h: Awaited<ReturnType<typeof fixture>>): Promise<{ release: () => Promise<void> }> {
  const original = h.ctx.subprocess.spawn.bind(h.ctx.subprocess)
  const entered = Promise.withResolvers<undefined>()
  let holding = true, spawned = 0
  vi.spyOn(h.ctx.subprocess, 'spawn').mockImplementation((spec) => {
    if (!holding || ++spawned < 2) return original(spec)
    holding = false
    entered.resolve(undefined)
    const aborted = new Promise<never>((_resolve, reject) => {
      spec.signal?.addEventListener('abort', () => { reject(new Error('the held media command was cancelled')) }, { once: true })
    })
    aborted.catch(() => undefined)
    return { done: aborted, stdout: (async function* () { await aborted })(), terminate() {}, waitForExit: async () => true,
      collected: { stderr: { readFrom: () => ({ text: '', lossy: false, truncated: false }) } } } as never
  })
  const owner = new AbortController()
  const holder = executeToolFixture(h.ctx, { name: 'video_ocr', arguments: { file_path: h.input },
    callId: ToolCallId('slot-holder'), signal: owner.signal })
  await entered.promise
  return { release: async () => { owner.abort(); await holder; vi.restoreAllMocks() } }
}

it('reads and records without a media slot while every slot is busy, and only uncached frames need one', async () => {
  const h = await fixture({ config: { maxConcurrent: 1, slotWaitMs: 0, ...SLOT_HOLDING_OCR } })
  await h.run(h.call('scan'), h.call('next'), undefined)
  const holder = await holdMediaSlot(h)
  try {
    await h.run(h.record, h.call('status'), h.call('timeline'), h.call('next'), undefined)
    const [observed, status, timeline, next] = h.results().slice(-4)
    for (const result of [observed, status, timeline]) expect(result?.isError).toBe(false)
    expect(h.review().frames.filter(frame => frame.observation !== undefined)).toHaveLength(2)
    expect(next?.isError).toBe(true)
    expect(JSON.stringify(next?.content)).toContain('Video inspection is busy')
  } finally { await holder.release() }
  await h.run(h.call('next'), undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
})

it('keeps the recorded observations and points to next without waiting when the following batch cannot get a slot', async () => {
  // The longest wait the schema allows: an observe that queued for the slot would never return while it is held.
  const h = await fixture({ config: { maxConcurrent: 1, slotWaitMs: 3_600_000, reviewObserveNextBatch: true, ...SLOT_HOLDING_OCR } })
  await h.run(h.call('scan'), h.call('next'), undefined)
  const holder = await holdMediaSlot(h)
  try {
    await h.run(h.record, undefined)
    const observed = h.results().at(-1)!
    expect(observed.isError).toBe(false)
    const text = observed.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
    expect(text).toContain('本批观察已记录；看视频的名额暂时都在用，下一批图片没有取出，稍后用next继续。')
    expect(h.review().frames.filter(frame => frame.observation !== undefined)).toHaveLength(2)
  } finally { await holder.release() }
  // The observe kept no place in the queue, so the freed slot serves the next call at once.
  await h.run(h.call('next'), undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
})

it.each([false, true])('returns a batch whose images are already saved while every slot is busy, as a grid page: %s', async (grid) => {
  const h = await fixture({ config: { ...TILE, maxConcurrent: 1, slotWaitMs: 0, ...SLOT_HOLDING_OCR } })
  await h.run(h.call('scan'), h.call('next'), undefined)
  const waiting = h.review().frames.filter(frame => frame.image !== undefined && frame.observation === undefined).map(frame => frame.id)
  expect(waiting.length).toBeGreaterThan(0)
  const holder = await holdMediaSlot(h)
  try {
    await h.run(grid ? gridded(h.call('next')) : h.call('next'), undefined)
    const result = h.results().at(-1)!
    expect(result.isError).toBe(false)
    expect(texts(result.content).some(text => text.startsWith(grid ? 'VIDEO_FRAME_GRID ' : 'VIDEO_FRAME '))).toBe(true)
    expect(result.content.some(block => block.type === 'image')).toBe(true)
  } finally { await holder.release() }
})

it('leaves the review being read in place when a fresh scan cannot get a slot', async () => {
  const h = await fixture({ config: { maxConcurrent: 1, slotWaitMs: 0, ...SLOT_HOLDING_OCR } })
  await h.run(h.call('scan'), undefined)
  const before = structuredClone(h.review())
  expect(before.scan_complete).toBe(true)
  const holder = await holdMediaSlot(h)
  try {
    await h.run(h.call('scan', { fresh_scan: true }), undefined)
    expect(h.results().at(-1)?.isError).toBe(true)
    expect(JSON.stringify(h.results().at(-1)?.content)).toContain('Video inspection is busy')
    expect(h.review()).toEqual(before)
  } finally { await holder.release() }
  await h.run(h.call('next'), undefined)
  expect(h.results().at(-1)?.isError).toBe(false)
  expect(h.review().id).toBe(before.id)
})
