/** Formal sources selected after a native Jubian erasure and upscale. */
import { createHash } from 'node:crypto'
import { cp, readFile, readdir, realpath, symlink, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import { createToolResultMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import SandboxPolicy from '@deepseek-ai/dsh-sandbox-policy'
import SessionStore from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import Tools from '@deepseek-ai/dsh-tools'
import { expect, it, onTestFinished, vi } from 'vitest'
import { createJubianEraseUpscaleSourceProofs } from '../../../jubian/tool-jubian/src/erase-upscale-source.ts'
import { verifySelectedSourceReviews } from '../src/approved-sources.ts'
import { fileSha256 } from '../src/cache.ts'
import * as Renderer from '../src/index.ts'
import { episodePaths } from '../src/paths.ts'
import { createSourceQaStagedAccess, verifySourceQa, type SourceQaStagedAccess, type SourceQaVerifier } from '../src/source-qa.ts'
import { cleanup, tempProject, writePlaceholder } from './harness.ts'
import { sourceQaFixture } from './source-qa-fixture.ts'

const digest = (text: string) => createHash('sha256').update(text).digest('hex')
const script = 71, storyboard = 82
const stages = { generate: 1, erase_subtitle: 10, upscale: 20 } as const

async function fixture({ host = true, native = true, sameSession = false } = {}) {
  const project = await realpath(await tempProject()), ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose(); await cleanup(project) })
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjections)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(Tools)
  await ctx.plugin(LocalFileSystem)
  await ctx.plugin(SandboxPolicy, { workspaceRoot: project, mode: 'workspace-write' })
  const reviewer = ctx.sessions.create(), producer = ctx.sessions.create()
  const workspace = { id: 'test-workspace', path: project, createdAt: '2026-01-01', sessionIds: [reviewer.id, producer.id] }
  ctx.provide('workspaceRegistry', { list: () => [workspace], get: () => workspace } as never)
  if (host) await ctx.plugin({ name: 'test-jubian-source', inject: ['sessionProjections'], async apply(scope: Context) {
    const { verify } = await createJubianEraseUpscaleSourceProofs(scope)
    scope.provide('jubianEraseUpscaleSource', verify)
  } }).await()
  await ctx.plugin(Renderer)
  await expect.poll(() => typeof ctx.get('episodeLocalSourceVerification')).toBe('function')
  const signal = new AbortController().signal
  const verify: SourceQaVerifier = async binding => ctx.episodeLocalSourceVerification(sameSession ? producer : reviewer, binding, signal)
  const asset = async (name: string, task: number) => {
    const file = join(project, `${name}.mp4`), receipt = join(project, `${name}.download.json`)
    const url = `https://example.invalid/${name}.mp4`
    const result = { path: file, kind: 'video', media_type: 'video/mp4', sha256: `sha256:${digest(name)}`,
      source_sha256: digest(url), bytes: Buffer.byteLength(name, 'utf8') }
    await Promise.all([writeFile(file, name), writeFile(receipt, JSON.stringify({ version: 1, ...result }))])
    return { file, receipt, url, result, task, subtask: task + 1, resultId: task + 2 }
  }
  const [original, erased, hd] = await Promise.all([asset('original', 100), asset('erased', 200), asset('hd', 300)])
  if (native) {
    let step = 0
    const record = (name: string, args: object, value: object) => {
      const address = { turn: 1, step: ++step }, callId = ToolCallId(`source-${String(step)}`)
      const call = producer.append('tool/call', { ...address, name, callId, arguments: JSON.stringify(args) })
      producer.append('tool/result', { ...address, message: createToolResultMessage({ callId, isError: false,
        content: [{ type: 'text', text: JSON.stringify(value) }] }) }, { surfaceOp: 'append', sourceEventSeqs: [call.seq] })
    }
    const query = (media: typeof original, stage: keyof typeof stages, input?: string) => {
      const status = input === undefined ? 'completed' : 'running'
      record('jubian_video', { method: 'subtasks', script_id: script, task_id: media.task }, { subtasks: { rows: [{
        parent_task_id: media.task, subtask_id: media.subtask, first_result_id: media.resultId,
        ...(stage === 'generate' ? { storyboard_id: storyboard } : {}), last_stage: stage, last_task_type: stages[stage],
        status, video_url: input ?? media.url, subtitle_erased: stage === 'erase_subtitle' && input === undefined,
        upscaled: stage === 'upscale' && input === undefined, versions: [{ stage, task_type: stages[stage],
          result_id: media.resultId, status, video_url: input === undefined ? media.url : null }],
      }] } })
    }
    const submit = (method: 'upscale' | 'erase_subtitle', input: typeof original, output: typeof original) => {
      record(method === 'upscale' ? 'jubian_video' : 'jubian_storyboard', { method, script_id: script, task_id: input.task },
        { outcome: 'accepted', replayed: false, accepted_task_id: String(output.task), data: { taskId: output.task } })
    }
    query(original, 'generate')
    submit('erase_subtitle', original, erased)
    query(erased, 'erase_subtitle', original.url)
    query(erased, 'erase_subtitle')
    submit('upscale', erased, hd)
    query(hd, 'upscale', erased.url)
    query(hd, 'upscale')
    for (const media of [original, erased, hd]) {
      record('jubian_media', { method: 'download', media_kind: 'video', media_url: media.url, output_path: media.file, resume: true },
        { ...media.result, download_receipt_path: media.receipt, reused: false })
    }
  }
  const taskPackage = join(project, 'episode_packages', '10', 'package.json')
  const frame = join(project, 'review-frame.png')
  await Promise.all([writeFile(join(project, 'project_config.json'), JSON.stringify({ jubian_script_id: script })),
    writePlaceholder(taskPackage, JSON.stringify({ script_id: script, episode: '10',
      video_tasks: [{ package: 1, storyboard_id: storyboard, task_id: original.task, shots: [1] }] })), writeFile(frame, 'observed')])
  const [originalQa, selectedQa] = await Promise.all([sourceQaFixture(project, original.file, 'original'), sourceQaFixture(project, hd.file)])
  const path = join(project, 'reviews', 'ep10-p01.json')
  const processing = (source: typeof original, output: typeof original) => ({ source_task_id: source.task,
    operation_task_id: output.task, subtask_id: output.subtask, result_id: output.resultId,
    output_url_sha256: output.result.source_sha256, download_receipt_path: output.receipt })
  const review = { status: 'approved', episode: '10', package: 1, package_sha256: await fileSha256(taskPackage),
    subtitle_cleanup: 'clean', original_download_receipt_path: original.receipt, review_frames: [frame],
    audio_path: original.file, audio_sha256: originalQa.declaration.media_sha256, video_path: hd.file,
    video_sha256: selectedQa.declaration.media_sha256,
    content_review: { identity: 'pass', wardrobe: 'pass', scene: 'pass', prop: 'pass', action_and_dialogue: 'pass',
      visible_artifacts: 'pass', continuity: 'pass', voice_and_speaker: 'pass', av_sync: 'pass', embedded_subtitles: 'absent', sensitive_content: 'pass' },
    source_qa: { version: 1, selected: selectedQa.declaration, original: originalQa.declaration,
      affected_intervals: [{ start_seconds: 2, end_seconds: 3 }] },
    subtitle_erasure: { stage: 'erase_subtitle', ...processing(original, erased) },
    video_upscale: { provider: 'jubian', ...processing(erased, hd), source_path: erased.file, source_sha256: await fileSha256(erased.file),
      original_subtask_id: original.subtask, original_result_id: original.resultId, evidence_session_id: producer.id } }
  const save = (value: object) => writePlaceholder(path, JSON.stringify(value))
  await save(review)
  const check = (video = hd.file, staged?: SourceQaStagedAccess, sourceVerifier = verify) => verifySelectedSourceReviews(episodePaths(project, '10'),
    [{ shot: 1, package: 1, video, audio: original.file }], true, true, sourceVerifier, staged)
  return { project, review, original, erased, hd, save, check }
}

it('uses the authorized native chain and binds every source and download receipt to strict source QA', async () => {
  const f = await fixture()
  const [source] = await f.check()
  const files = source?.sourceQa?.files.map(file => file.path)
  expect(files).toEqual(expect.arrayContaining([f.original, f.erased, f.hd].flatMap(media => [media.file, media.receipt])))
})

it.each(['missing Host verifier', 'missing native history', 'wrong result', 'changed erased media'] as const)(
  'refuses unproved HD adoption (%s)', async (fault) => {
    const f = await fixture({ host: fault !== 'missing Host verifier', native: fault !== 'missing native history' })
    if (fault === 'wrong result') await f.save({ ...f.review, video_upscale: { ...f.review.video_upscale, result_id: 999 } })
    if (fault === 'changed erased media') await writeFile(f.erased.file, 'different cleanup output')
    if (fault === 'changed erased media') await expect(f.check()).rejects.toMatchObject({ code: 'SOURCE_ERASE_UPSCALE_REVIEW' })
    else await expect(f.check()).rejects.toThrow(`SOURCE_ERASE_UPSCALE_${fault === 'missing Host verifier' ? 'HOST_UNAVAILABLE' : 'EVIDENCE'}`)
  },
)

it('retains ordinary cleanup with the original audio on the non-upscaled path', async () => {
  const f = await fixture({ host: false, native: false })
  const erasedQa = await sourceQaFixture(f.project, f.erased.file, 'erased')
  const { video_upscale: _upscale, ...review } = f.review
  await f.save({ ...review, video_path: f.erased.file, video_sha256: erasedQa.declaration.media_sha256,
    source_qa: { ...review.source_qa, selected: erasedQa.declaration } })
  await expect(f.check(f.erased.file)).resolves.toMatchObject([{ videoSha256: erasedQa.declaration.media_sha256 }])
})

it('checks the native downloads from a private stage with the original Session as the default owner', async () => {
  const f = await fixture({ sameSession: true })
  const { evidence_session_id: _owner, ...videoUpscale } = f.review.video_upscale
  await f.save({ ...f.review, storyboard_id: storyboard, video_upscale: videoUpscale })
  const stage = await realpath(await tempProject())
  onTestFinished(() => cleanup(stage))
  await cp(f.project, stage, { recursive: true })
  const entries = await readdir(f.project, { recursive: true, withFileTypes: true })
  const originals = entries.filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name))
  const files = await Promise.all(originals.map(async (originalPath) => {
    const bytes = await readFile(originalPath)
    return { originalPath, stagedPath: join(stage, relative(f.project, originalPath)),
      sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length }
  }))
  const staged = createSourceQaStagedAccess(f.project, stage, files, new AbortController().signal,
    [{ originalPath: join(f.project, 'reviews'), entries: ['ep10-p01.json'] }])
  await expect(f.check(f.hd.file, staged)).resolves.toMatchObject([{ videoSha256: f.review.video_sha256 }])
})

it.each(['invalid declaration', 'changed card', 'erased alias', 'foreign HD receipt'] as const)(
  'rejects inconsistent selected-media evidence before the Host replay (%s)', async (fault) => {
    const f = await fixture()
    if (fault === 'invalid declaration') {
      await f.save({ ...f.review, video_upscale: { ...f.review.video_upscale, original_result_id: 0 } })
    }
    if (fault === 'changed card') await f.save({ ...f.review, storyboard_id: storyboard + 1 })
    if (fault === 'erased alias') {
      const alias = join(f.project, 'alias.mp4')
      await symlink(f.erased.file, alias)
      await f.save({ ...f.review, video_upscale: { ...f.review.video_upscale, source_path: alias } })
    }
    if (fault === 'foreign HD receipt') {
      const receipt = JSON.parse(await readFile(f.hd.receipt, 'utf8')) as Record<string, unknown>
      await writeFile(f.hd.receipt, JSON.stringify({ ...receipt, subtitle_erasure: { provider: 'volcengine-mediakit' } }))
    }
    await expect(f.check()).rejects.toMatchObject({ code: 'SOURCE_ERASE_UPSCALE_REVIEW' })
  },
)

it('rejects a native chain whose original audio digest differs from the selected audio', async () => {
  const f = await fixture()
  const proofs: NonNullable<Parameters<SourceQaVerifier>[0]['jubianEraseUpscale']>[] = []
  await f.check(f.hd.file, undefined, async (binding) => {
    if (binding.jubianEraseUpscale !== undefined) proofs.push(binding.jubianEraseUpscale)
  })
  expect(proofs).toHaveLength(1)
  const chain = proofs[0]!
  const verifier = vi.fn<SourceQaVerifier>()
  await expect(verifySourceQa({ project: f.project, review: f.review, videoPath: f.hd.file,
    videoSha256: f.review.video_sha256, originalPath: f.original.file, originalSha256: f.review.audio_sha256,
    verifier, jubianEraseUpscale: { ...chain, original: { ...chain.original, sha256: digest('different audio') } } }))
    .rejects.toThrow('原片和高清片必须与当前选源及原声完全一致')
  expect(verifier).not.toHaveBeenCalled()
})
