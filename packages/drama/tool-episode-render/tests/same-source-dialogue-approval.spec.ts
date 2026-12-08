import { createHash } from 'node:crypto'
import { mkdir, readFile, realpath, symlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { verifySelectedSourceReviews } from '../src/approved-sources.ts'
import { fileSha256 } from '../src/cache.ts'
import { episodePaths } from '../src/paths.ts'
import { sameSourceDialogueTrialSchema } from '../src/same-source-dialogue-trial.ts'
import { createSourceQaStagedAccess, type SourceQaEvidenceBinding, type SourceQaVerifier } from '../src/source-qa.ts'
import { cleanup, tempProject, writePlaceholder } from './harness.ts'
import { sourceQaFixture, verifiedSourceQaFixture } from './source-qa-fixture.ts'

const sha = (value: string) => createHash('sha256').update(value).digest('hex')
const pending = { code: 'SOURCE_SAME_SOURCE_DIALOGUE_PENDING' }
const ids = ['5496c6b5-a416-4932-acc7-7d2baa03a932', '42d06263-5b74-4895-aa93-66ffccb24f29']

async function fixture() {
  const project = await realpath(await tempProject())
  onTestFinished(async () => { await cleanup(project) })
  const paths = episodePaths(project, '14')
  const output = join(project, 'editing', 'same-source-dialogue-trial-14-Ab12Cd', 'clip.mp4')
  const trialPath = join(dirname(output), 'trial.json'), frame = join(project, 'frame.png')
  const original = join(project, 'original.mp4'), reordered = join(project, 'editing', 'local-repair-14-Ab56Cd', 'clip.mp4')
  const downloadPath = join(project, 'download.json'), projectConfig = join(project, 'project_config.json')
  const planPath = join(project, 'episode_packages', '14', 'package.json'), reviewPath = join(project, 'reviews', 'ep14-p01.json')
  const packageRow = { shots: [3], package: 1, storyboard_id: 3084736, task_id: 1134925 }
  const plan = { version: 1, episode: '14', script_id: 7241, video_tasks: [packageRow] }
  const download = { version: 1, kind: 'video', media_type: 'video/mp4', path: original,
    sha256: 'sha256:' + sha('original'), source_sha256: sha('provider-url') }
  const trial = sameSourceDialogueTrialSchema.parse({
    kind: 'muse_same_source_dialogue_trial', version: 1, project, episode: '14',
    reordered: { project, episode: '14', original: { path: original, sha256: sha('original') },
      output: { path: reordered, sha256: sha('reordered') }, startMs: 0, endMs: 5000, durationSeconds: 5,
      frameOrder: { frameRate: '24/1', sourceFrameCount: 120, audioSampleRate: 48000, audioSampleCount: 240000,
        ranges: [{ startFrame: 60, endFrame: 120 }, { startFrame: 0, endFrame: 60 }] },
      pictureClock: { status: 'matching', matchingSamples: 4 } },
    recipe: { target: { startSample: 24000, endSample: 33600 }, donor: { startSample: 120000, endSample: 128640 },
      ambience: { startSample: 168000, endSample: 168960 }, gain: .72, fadeSamples: 264 },
    output: { path: output, sha256: sha('trial') },
    video: { packetsSha256: sha('packets'), frames: 120, timeBase: '1/12288' },
    audio: { sampleRate: 48000, sampleFormat: 's16le', channels: 2, samples: 240000,
      beforeSha256: sha('before'), afterSha256: sha('after'), outsideTargetSha256: sha('outside'),
      targetBeforeSha256: sha('target-before'), targetAfterSha256: sha('target-after') },
    reviewStatus: 'pending_review', listeningVerified: false, sourceApproved: false,
  })
  await Promise.all([
    writePlaceholder(output, 'trial'), writePlaceholder(original, 'original'), writePlaceholder(reordered, 'reordered'),
    writePlaceholder(frame, 'observed frame'), writePlaceholder(projectConfig, JSON.stringify({ jubian_script_id: 7241 })),
    writePlaceholder(planPath, JSON.stringify(plan)), writePlaceholder(trialPath, JSON.stringify(trial)),
    writePlaceholder(downloadPath, JSON.stringify(download)),
  ])
  const [selectedQa, originalQa] = await Promise.all([
    sourceQaFixture(project, output), sourceQaFixture(project, original, 'original'),
  ])
  const originalIdentity = { episode_id: 181718, task_id: 1152523, subtask_id: 1717564, first_result_id: 1725872,
    source_path: original, source_sha256: sha('original'), download_receipt_path: downloadPath }
  const declaration = { original: originalIdentity, trial_receipt_path: trialPath, pronunciation_evidence_ids: ids }
  const contentChecks = Object.fromEntries(['identity', 'wardrobe', 'scene', 'prop', 'action_and_dialogue', 'visible_artifacts',
    'continuity', 'voice_and_speaker', 'av_sync', 'sensitive_content'].map(key => [key, 'pass']))
  const review = { episode: '14', package: 1, status: 'approved', subtitle_cleanup: 'not_required',
    storyboard_id: packageRow.storyboard_id, video_path: output, video_sha256: sha('trial'),
    audio_path: output, audio_sha256: sha('trial'), same_source_dialogue: declaration,
    content_review: { ...contentChecks, embedded_subtitles: 'absent' }, review_frames: [frame],
    source_qa: { version: 1, selected: selectedQa.declaration, original: originalQa.declaration } }
  const save = async (updates: object = {}) => {
    await writePlaceholder(reviewPath, JSON.stringify({ ...review, package_sha256: await fileSha256(planPath), ...updates }))
  }
  await save()
  const row = { shot: 3, package: 1, video: output, audio: output }
  const reviewSelected = (verifier: SourceQaVerifier = verifiedSourceQaFixture) =>
    verifySelectedSourceReviews(paths, [row], true, true, verifier)
  return { project, paths, output, original, reordered, trialPath, frame, projectConfig, planPath, reviewPath, downloadPath,
    trial, download, plan, packageRow, row, declaration, originalIdentity, review, save, reviewSelected }
}

it('binds and captures the exact native trial, both parents, and the original download on a legacy package plan', async () => {
  const f = await fixture()
  const proofs: SourceQaEvidenceBinding[] = []
  const approved = (await f.reviewSelected(async (proof) => { proofs.push(proof) }))[0]
  expect(approved?.requiresLocalDialoguePatch).toBe(true)
  expect(proofs.flatMap(proof => proof.sameSourceDialogue === undefined ? [] : [proof.sameSourceDialogue])).toEqual([{
    project: f.project, episode: '14', output: f.output, sha256: sha('trial'), trial: f.trial, scriptId: 7241,
    episodeId: 181718, storyboardId: 3084736, pronunciationEvidenceIds: ids,
    original: { task_id: 1152523, subtask_id: 1717564, first_result_id: 1725872, path: f.original, sha256: sha('original'),
      receiptPath: f.downloadPath, urlSha256: sha('provider-url') },
  }])
  const captured = approved?.sourceQa?.files ?? []
  for (const path of [f.original, f.reordered, f.output, f.trialPath, f.downloadPath, f.projectConfig, f.planPath, f.reviewPath]) {
    expect(captured).toContainEqual({ path, sha256: await fileSha256(path) })
  }
  const stage = join(f.project, 'capture')
  await mkdir(stage)
  const unique = [...new Map(captured.map(file => [file.path, file])).values()]
  const files = await Promise.all(unique.map(async ({ path: originalPath, sha256 }, index) => {
    const stagedPath = join(stage, String(index)), bytes = await readFile(originalPath)
    await writeFile(stagedPath, bytes)
    return { originalPath, stagedPath, sha256, bytes: bytes.length }
  }))
  const access = createSourceQaStagedAccess(f.project, stage, files, new AbortController().signal,
    [{ originalPath: dirname(f.reviewPath), entries: ['ep14-p01.json'] }])
  await expect(verifySelectedSourceReviews(f.paths, [f.row], true, true, verifiedSourceQaFixture, access))
    .resolves.toMatchObject([{ requiresLocalDialoguePatch: true }])
  const stagedTrial = files.find(file => file.originalPath === f.trialPath)
  if (stagedTrial === undefined) throw new Error('Missing captured trial receipt')
  await writeFile(stagedTrial.stagedPath, 'changed trial receipt')
  await expect(verifySelectedSourceReviews(f.paths, [f.row], true, true, verifiedSourceQaFixture, access)).rejects.toThrow()
  await expect(f.reviewSelected(async () => { throw new Error('Host denied the native review') })).rejects.toThrow('Host denied')
})

it('allows a pending draft while requiring strict review, the declared native output, and its embedded audio for delivery', async () => {
  const f = await fixture()
  await f.save({ status: 'pending', same_source_dialogue: undefined })
  await expect(verifySelectedSourceReviews(f.paths, [f.row])).resolves.toEqual([])
  await expect(f.reviewSelected()).rejects.toMatchObject(pending)
  await f.save({ same_source_dialogue: undefined })
  await expect(verifySelectedSourceReviews(f.paths, [f.row])).rejects.toMatchObject(pending)
  await f.save()
  await expect(verifySelectedSourceReviews(f.paths, [f.row], true)).rejects.toMatchObject(pending)
  await expect(verifySelectedSourceReviews(f.paths, [{ ...f.row, video: f.original, audio: f.original }], true, true))
    .rejects.toMatchObject(pending)
  await expect(verifySelectedSourceReviews(f.paths, [{ ...f.row, audio: f.original }], true, true)).rejects.toMatchObject(pending)
  for (const extra of [{ local_dialogue_patch: {} }, { local_clip_repair: {} },
    { subtitle_cleanup: 'clean' }, { original_download_receipt_path: f.downloadPath },
    { subtitle_erasure: {} }, { video_upscale: {} }, { source_clock_conform: {} }, { local_picture_patch: {} },
    { audio_path: undefined, audio_sha256: undefined }]) {
    await f.save(extra)
    await expect(f.reviewSelected()).rejects.toMatchObject(pending)
  }
})

it('rejects unbound plans, sibling receipts, rewritten parents and mismatched trial declarations', async () => {
  const f = await fixture()
  const { original, output } = f.trial.reordered
  await writeFile(f.planPath, JSON.stringify({ ...f.plan, episode_id: 181718 }))
  for (const replacement of [
    { original: { ...f.originalIdentity, episode_id: 181717 } },
    { original: { ...f.originalIdentity, source_sha256: sha('different original') } },
    { original: { ...f.originalIdentity, source_path: f.reordered } },
    { pronunciation_evidence_ids: [ids[0], ids[0]] },
  ]) {
    await f.save({ same_source_dialogue: { ...f.declaration, ...replacement } })
    await expect(f.reviewSelected()).rejects.toMatchObject(pending)
  }
  await f.save()
  for (const plan of [
    { ...f.plan, script_id: undefined },
    { ...f.plan, video_tasks: [{ ...f.packageRow, storyboard_id: 3084737 }] },
    { ...f.plan, video_tasks: [{ ...f.packageRow, index: 1, package: 2 }] },
    { ...f.plan, video_tasks: [{ ...f.packageRow, shots: [2] }] },
    { ...f.plan, version: 2, video_tasks: [{ ...f.packageRow, index: 1 }] },
  ]) {
    await writeFile(f.planPath, JSON.stringify(plan))
    await f.save()
    await expect(f.reviewSelected()).rejects.toMatchObject(pending)
  }
  await writeFile(f.planPath, JSON.stringify({ ...f.plan, version: 2, episode_id: 181718,
    video_tasks: [{ ...f.packageRow, index: 1 }] }))
  await f.save()
  await expect(f.reviewSelected()).resolves.toMatchObject([{ requiresLocalDialoguePatch: true }])
  await writeFile(f.projectConfig, JSON.stringify({ jubian_script_id: 9999 }))
  await expect(f.reviewSelected()).rejects.toMatchObject(pending)
  await writeFile(f.projectConfig, JSON.stringify({ jubian_script_id: 7241 }))
  const wrongReceipt = join(f.project, 'other-trial.json')
  await writeFile(wrongReceipt, JSON.stringify(f.trial))
  await f.save({ same_source_dialogue: { ...f.declaration, trial_receipt_path: wrongReceipt } })
  await expect(f.reviewSelected()).rejects.toMatchObject(pending)
  await f.save()
  for (const trial of [
    { ...f.trial, sourceApproved: true },
    { ...f.trial, episode: '15' }, { ...f.trial, project: join(f.project, 'other') },
    { ...f.trial, output: { path: f.original, sha256: sha('trial') } },
    { ...f.trial, output: { path: f.output, sha256: sha('unexpected') } },
    { ...f.trial, reordered: { ...f.trial.reordered, output: { path: original.path, sha256: output.sha256 } } },
    { ...f.trial, reordered: { ...f.trial.reordered, output: { path: f.output, sha256: sha('trial') } } },
  ]) {
    await writeFile(f.trialPath, JSON.stringify(trial))
    await expect(f.reviewSelected()).rejects.toMatchObject(pending)
  }
  await writeFile(f.trialPath, JSON.stringify(f.trial))
  await writeFile(f.reordered, 'modified parent bytes')
  await expect(f.reviewSelected()).rejects.toMatchObject(pending)
  await writeFile(f.reordered, 'reordered')
  await writeFile(f.downloadPath, JSON.stringify({ ...f.download, subtitle_erasure: {} }))
  await expect(f.reviewSelected()).rejects.toMatchObject(pending)
  await writeFile(f.downloadPath, JSON.stringify(f.download))
  const alias = join(f.project, 'editing', 'same-source-dialogue-trial-14-Ef78Gh', 'clip.mp4')
  await symlink(dirname(f.output), dirname(alias), 'junction')
  await f.save({ video_path: alias, audio_path: alias })
  await expect(verifySelectedSourceReviews(f.paths, [{ ...f.row, video: alias, audio: alias }], true, true))
    .rejects.toMatchObject(pending)
})
