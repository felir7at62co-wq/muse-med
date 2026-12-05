/** A source inventory distinguishes missing evidence from human listening without changing either. */
import { readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import SandboxPolicy from '@deepseek-ai/dsh-sandbox-policy'
import { SessionId } from '@deepseek-ai/dsh-session'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import Tools from '@deepseek-ai/dsh-tools'
import { expect, it, onTestFinished, vi } from 'vitest'
import { z } from 'zod'
import { fileSha256 } from '../src/cache.ts'
import { registerSourceReviewReadiness } from '../src/source-review-readiness.ts'
import { cleanup, runContext, tempProject, writePlaceholder } from './harness.ts'

const pictureSha = 'a'.repeat(64), audioSha = 'b'.repeat(64), previousSha = 'c'.repeat(64)
const evidence = (path: string, sha256: string) => ({ media_path: path, media_sha256: sha256,
  ocr: { path: 'ocr.json', sha256 }, inspection: { path: 'frames.json', sha256, session_id: 'source-review', review_id: 'review-1' } })
const inventoryPlugin = { name: 'source-inventory-fixture', inject: ['tools'], apply: registerSourceReviewReadiness }

async function fixture() {
  const project = await tempProject(), ctx = new Context()
  onTestFinished(async () => { try { await ctx.fiber.dispose() } finally { await cleanup(project) } })
  await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
  await ctx.plugin(SandboxPolicy, { workspaceRoot: project, mode: 'read-only' })
  const harness = await mountAgentLoopTestHarness(ctx)
  const agent = await harness.create(SessionId('source-inventory-evidence'), {}, { cwd: project })
  const fiber = await ctx.plugin(inventoryPlugin)
  const tool = ctx.tools.get('drama_source_review_readiness')
  if (tool === undefined) throw new Error('missing source inventory')
  const plan = join(project, 'episode_packages', '10', 'package.json')
  const selection = join(project, 'editing', '10-sources.json')
  const reviewPath = join(project, 'reviews', 'ep10-p01.json')
  await writePlaceholder(plan, JSON.stringify({ episode: '10', video_tasks: [{ shots: [1] }] }))
  const row = { shot: 1, package: 1, video: 'selected.mp4', audio: 'original.mp4', sha256: pictureSha, audio_sha256: audioSha }
  await writePlaceholder(selection, JSON.stringify({ shots: [row] }))
  const selected = evidence('selected.mp4', pictureSha), original = evidence('original.mp4', audioSha)
  const review = { episode: '10', package: 1, status: 'approved', package_sha256: await fileSha256(plan),
    video_path: row.video, audio_path: row.audio, video_sha256: pictureSha, audio_sha256: audioSha,
    subtitle_cleanup: 'clean', review_frames: ['frame.png'], original_download_receipt_path: 'original.download.json',
    source_qa: { version: 1, selected, original }, content_review: {
      identity: 'pass', wardrobe: 'pass', scene: 'pass', prop: 'pass', action_and_dialogue: 'pass', visible_artifacts: 'pass',
      continuity: 'pass', voice_and_speaker: 'awaiting_human_listening', av_sync: 'awaiting_human_listening',
      sensitive_content: 'pass', embedded_subtitles: 'absent' } }
  const save = async (changes: Record<string, unknown> = {}) => {
    await writePlaceholder(reviewPath, JSON.stringify({ ...review, ...changes }))
  }
  await save()
  const execution = { ...runContext(), agent }
  const call = async (changes: Record<string, unknown> = {}) =>
    await tool.execute({ project, episode: 10, ...changes }, execution)
  return { ctx, project, plan, selection, row, reviewPath, review, selected, original, save, call, execution, tool, fiber }
}

it('keeps cleaned-picture and independent original-audio evidence distinct, and renders the read-only inventory', async () => {
  const f = await fixture(), before = await readFile(f.reviewPath)
  const complete = await f.call()
  expect(complete).toMatchObject({ status: 'inventory_only', packages: [{ automatable_evidence_missing: [],
    listening_pending: ['voice_and_speaker', 'av_sync'], assessments_pending: [] }] })
  expect(f.tool.output.render({ project: f.project, episode: 10 }, z.json().parse(complete))).toEqual([
    { type: 'text', text: JSON.stringify(complete) },
  ])
  expect(await readFile(f.reviewPath)).toEqual(before)
  for (const original of [undefined, { ...f.original, media_path: 'selected.mp4' },
    { ...f.original, media_sha256: previousSha }]) {
    await f.save({ source_qa: { version: 1, selected: f.selected, original } })
    expect(await f.call()).toMatchObject({ packages: [{ automatable_evidence_missing: ['source_qa.original'] }] })
  }
  await f.save({ local_dialogue_patch: {}, original_download_receipt_path: undefined })
  expect(await f.call()).toMatchObject({ packages: [{ automatable_evidence_missing: [] }] })
  await f.fiber.dispose()
  expect(f.ctx.tools.get('drama_source_review_readiness')).toBeUndefined()
})

it('requires the pre-repair original for a local clip rather than reusing the selected clip evidence', async () => {
  const f = await fixture()
  const repair = { original_path: 'before-repair.mp4', original_sha256: previousSha }
  const save = async (original: unknown) => {
    await f.save({ subtitle_cleanup: 'not_required', local_clip_repair: repair,
      source_qa: { version: 1, selected: f.selected, original } })
  }
  await save(evidence('before-repair.mp4', previousSha))
  expect(await f.call()).toMatchObject({ packages: [{ automatable_evidence_missing: [] }] })
  await save(f.original)
  expect(await f.call()).toMatchObject({ packages: [{ automatable_evidence_missing: ['source_qa.original'] }] })
  await save({ ...f.original, media_path: undefined })
  expect(await f.call()).toMatchObject({ packages: [{ automatable_evidence_missing: ['source_qa.original'] }] })
})

it('reports stale audio, missing frames, and missing receipts as work rather than just pending listening', async () => {
  const f = await fixture()
  await f.save({ review_frames: [], original_download_receipt_path: undefined })
  expect(await f.call()).toMatchObject({ packages: [{ automatable_evidence_missing: ['review_frames', 'original_download_receipt_path'] }] })
  await writePlaceholder(f.selection, JSON.stringify({ shots: [{ ...f.row, audio_sha256: previousSha }] }))
  await f.save()
  expect(await f.call()).toMatchObject({ packages: [{ automatable_evidence_missing: ['current_source_binding', 'source_qa.selected'],
    listening_pending: [], assessments_pending: ['voice_and_speaker', 'av_sync'] }] })
  await f.save({ video_path: null, audio_path: null })
  expect(await f.call()).toMatchObject({ packages: [{
    automatable_evidence_missing: ['current_source_binding', 'source_qa.selected', 'source_qa.original'],
  }] })
  await writePlaceholder(f.selection, JSON.stringify({ shots: [{ ...f.row, audio: undefined, audio_sha256: pictureSha }] }))
  await f.save({ audio_path: undefined, audio_sha256: undefined, subtitle_cleanup: 'not_required' })
  expect(await f.call()).toMatchObject({ packages: [{ automatable_evidence_missing: [] }] })
})

it('diagnoses missing or corrupt episode plans and explicit selections without changing default missing-selection behavior', async () => {
  const f = await fixture()
  for (const episode of [0, -1]) await expect(f.call({ episode })).rejects.toThrow('episode 必须是正整数')
  for (const episode of [1.5, Number.NaN]) await expect(f.call({ episode })).rejects.toThrow('episode')
  await expect(f.call({ shots: 'not-downloaded.json' })).rejects.toThrow('无法读取指定的项目内选源清单')
  for (const plan of ['{broken', JSON.stringify({ episode: '11', video_tasks: [{ shots: [1] }] }),
    JSON.stringify({ episode: '10', video_tasks: [] })]) {
    await writePlaceholder(f.plan, plan)
    await expect(f.call()).rejects.toThrow('无法读取本集当前编译分包清单')
  }
  await rm(f.plan)
  await expect(f.call()).rejects.toThrow('无法读取本集当前编译分包清单')
})

it('retains an unexpected parser failure rather than labelling it a malformed review', async () => {
  const f = await fixture(), sentinel = '{"unexpected-parser-fixture":true}'
  await writePlaceholder(f.reviewPath, sentinel)
  const parse = JSON.parse, failure = new Error('unexpected parser failure')
  const spy = vi.spyOn(JSON, 'parse').mockImplementation((text, reviver) => {
    if (text === sentinel) throw failure
    const value: unknown = parse(text, reviver)
    return value
  })
  try { await expect(f.call()).rejects.toBe(failure) } finally { spy.mockRestore() }
})

it.each([false, true])('fails clearly when workspace services are unavailable (filesystem installed: %s)', async (filesystem) => {
  const f = await fixture(), ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(Tools)
  if (filesystem) await ctx.plugin(LocalFileSystem)
  await ctx.plugin(inventoryPlugin)
  const tool = ctx.tools.get('drama_source_review_readiness')
  if (tool === undefined) throw new Error('missing source inventory')
  await expect(tool.execute({ project: f.project, episode: 10 }, f.execution)).rejects.toThrow('缺少工作区读取服务')
})
