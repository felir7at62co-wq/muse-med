/** A bounded same-source audio experiment, distinct from an approved dialogue repair. */
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, link, mkdir, mkdtemp, realpath, rm, rmdir, writeFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import { z } from 'zod'
import { fileSha256 } from './cache.ts'
import { firstStreamOfType, probeMedia, runFfmpeg } from './ffmpeg.ts'
import { localClipRepairBindingSchema, type LocalClipRepairBinding } from './local-clip-evidence.ts'
import { decodeDialoguePcm, inspectDialogueSource, requireDialogueDirectory,
  requireDialogueSource, verifyDialogueFiles } from './local-dialogue-patch.ts'
import { episodeNumberOf } from './paths.ts'
import type { MediaToolkit } from './types.ts'

const rate = 48_000
const range = z.strictObject({ startSample: z.number().int().nonnegative(), endSample: z.number().int().positive() })
  .refine(window => window.endSample > window.startSample)
const recipe = z.strictObject({ target: range, donor: range, ambience: range.optional(),
  gain: z.number().min(.25).max(2), fadeSamples: z.number().int().min(1).max(480) })
  .refine(({ target, donor, ambience, fadeSamples }) => {
    const length = target.endSample - target.startSample, donorLength = donor.endSample - donor.startSample
    const padding = ambience === undefined ? 0 : ambience.endSample - ambience.startSample
    const windows = [target, donor, ...(ambience === undefined ? [] : [ambience])]
    return length >= rate * .08 && length <= rate * .6 && donorLength >= rate * .08
      && length === donorLength + padding && padding <= rate * .05 && fadeSamples * 2 <= length
      && windows.every((window, index) => windows.slice(index + 1).every(other =>
        window.endSample <= other.startSample || other.endSample <= window.startSample))
  })
const sha = z.hash('sha256')
const media = z.strictObject({ path: z.string().min(1), sha256: sha })
const matchingReorder = localClipRepairBindingSchema.safeExtend({
  frameOrder: localClipRepairBindingSchema.shape.frameOrder.unwrap(),
  pictureClock: localClipRepairBindingSchema.shape.pictureClock.unwrap().safeExtend({ status: z.literal('matching') }),
})

/** Exact sample windows on one verified 48 kHz reordered source, with no duration stretching. */
export type SameSourceDialogueRecipe = z.infer<typeof recipe>

/** Source technical readback plus an explicitly bounded candidate-only edit. */
export interface SameSourceDialogueTrialArgs {
  readonly project: string
  readonly episode: number
  /** The caller must independently verify this real native reorder receipt before formal use. */
  readonly reordered: LocalClipRepairBinding
  readonly recipe: SameSourceDialogueRecipe
}

/** Technical evidence only: neither a platform result nor a listening or source approval. */
export const sameSourceDialogueTrialSchema = z.strictObject({
  kind: z.literal('muse_same_source_dialogue_trial'), version: z.literal(1),
  project: z.string().min(1), episode: z.string().regex(/^\d{2,}$/u),
  reordered: matchingReorder, recipe, output: media,
  video: z.strictObject({ packetsSha256: sha, frames: z.number().int().positive(), timeBase: z.string() }),
  audio: z.strictObject({ sampleRate: z.literal(rate), sampleFormat: z.literal('s16le'),
    channels: z.union([z.literal(1), z.literal(2)]), samples: z.number().int().positive(),
    beforeSha256: sha, afterSha256: sha, outsideTargetSha256: sha, targetBeforeSha256: sha, targetAfterSha256: sha }),
  reviewStatus: z.literal('pending_review'), listeningVerified: z.literal(false), sourceApproved: z.literal(false),
})

/** Returned after exact picture, duration and decoded-audio readback of the candidate. */
export type SameSourceDialogueTrial = z.infer<typeof sameSourceDialogueTrialSchema>

function invalid(detail: string): HarnessError { return new HarnessError(detail, 'SAME_SOURCE_DIALOGUE_TRIAL_INVALID') }
function digest(bytes: Buffer): string { return createHash('sha256').update(bytes).digest('hex') }

function editPcm(before: Buffer, plan: SameSourceDialogueRecipe, channels: number) {
  const stride = channels * 2
  const begin = plan.target.startSample * stride, end = plan.target.endSample * stride
  const replacement = Buffer.concat([before.subarray(plan.donor.startSample * stride, plan.donor.endSample * stride),
    ...(plan.ambience === undefined ? [] : [before.subarray(plan.ambience.startSample * stride, plan.ambience.endSample * stride)])])
  const donorLength = plan.donor.endSample - plan.donor.startSample
  const length = plan.target.endSample - plan.target.startSample
  const original = before.subarray(begin, end)
  const edited = Buffer.alloc(original.length)
  for (let frame = 0; frame < length; frame++) {
    const edge = Math.min(frame, length - 1 - frame)
    const mix = edge >= plan.fadeSamples ? 1 : .5 - .5 * Math.cos(Math.PI * edge / (plan.fadeSamples - 1 || 1))
    for (let channel = 0; channel < channels; channel++) {
      const offset = frame * stride + channel * 2
      const raw = replacement.readInt16LE(offset) * (frame < donorLength ? plan.gain : 1)
      if (raw < -32768 || raw > 32767) throw invalid('供体增益会削波，请降低增益后重新制作候选。')
      const value = Math.round(original.readInt16LE(offset) * (1 - mix) + raw * mix)
      edited.writeInt16LE(value, offset)
    }
  }
  if (edited.equals(original)) throw invalid('处理没有改变目标窗口。')
  const leading = before.subarray(0, begin), trailing = before.subarray(end)
  return { after: Buffer.concat([leading, edited, trailing]),
    outside: createHash('sha256').update(leading).update(trailing).digest('hex'), beforeTarget: original, afterTarget: edited }
}

/**
 * Make one same-source syllable experiment without approving the speaker, pronunciation, or selected source clip.
 * @param toolkit - Existing bounded local media channel.
 * @param args - Exact reordered input and non-overlapping source sample windows.
 * @param signal - Optional cancellation owned by the caller.
 * @returns A distinct pending technical receipt, never an approved cross-source repair.
 */
export async function trialSameSourceDialogue(toolkit: MediaToolkit, args: SameSourceDialogueTrialArgs,
  signal?: AbortSignal): Promise<SameSourceDialogueTrial> {
  signal?.throwIfAborted()
  const parsed = matchingReorder.safeParse(args.reordered), checked = recipe.safeParse(args.recipe)
  const episode = episodeNumberOf(args.episode)
  const project = await realpath(args.project)
  if (!Number.isSafeInteger(args.episode) || args.episode < 1 || !parsed.success || !checked.success
    || parsed.data.project !== project || parsed.data.episode !== episode
    || extname(parsed.data.output.path).toLowerCase() !== '.mp4') {
    throw invalid('需要本项目同集、已核对完整换序帧钟的 MP4 和有效的互不重叠采样窗口。')
  }
  const basis = parsed.data, order = basis.frameOrder, plan = checked.data
  const source = await requireDialogueSource(project, { ...basis.output, startMs: 0 })
  await verifyDialogueFiles([source], signal)
  const editing = join(project, 'editing')
  await mkdir(editing, { recursive: true }); await requireDialogueDirectory(editing)
  const directory = await mkdtemp(join(editing, `same-source-dialogue-trial-${episode}-`))
  const snapshot = join(directory, 'source.mp4'), originalPcm = join(directory, 'source.pcm')
  const patchPcm = join(directory, 'patched.pcm'), readbackPcm = join(directory, 'readback.pcm')
  const pending = join(directory, 'candidate.mp4'), output = join(directory, 'clip.mp4'), receipt = join(directory, 'trial.json')
  let published = false, linked = false
  try {
    await copyFile(source.path, snapshot, constants.COPYFILE_EXCL)
    await verifyDialogueFiles([{ path: snapshot, sha256: source.sha256 }, source], signal)
    const primary = await inspectDialogueSource(toolkit, snapshot)
    if (primary.audio.rate !== rate || primary.audio.samples !== order.audioSampleCount
      || primary.video.frames !== order.sourceFrameCount || primary.video.rate !== order.frameRate
      || primary.audio.samples * primary.video.scale !== primary.video.stream.duration_ts * rate
      || [plan.target, plan.donor, ...(plan.ambience === undefined ? [] : [plan.ambience])]
        .some(window => window.endSample > primary.audio.samples)) throw invalid('采样窗口或换序回执与实际完整 48 kHz 音画时钟不符。')
    const before = await decodeDialoguePcm(toolkit, snapshot, originalPcm, primary.audio, 's16le')
    const edit = editPcm(before, plan, primary.audio.channels)
    await writeFile(patchPcm, edit.after, { flag: 'wx' })
    await runFfmpeg(toolkit, ['-n', '-v', 'error', '-xerror', '-copyts', '-protocol_whitelist', 'file', '-f', 'mov', '-enable_drefs', '0',
      '-i', snapshot, '-protocol_whitelist', 'file', '-f', 's16le', '-ar', String(rate), '-ac', String(primary.audio.channels), '-i', patchPcm,
      '-map', '0:v:0', '-map', '1:a:0', '-map_metadata', '-1', '-map_chapters', '-1', '-c:v', 'copy', '-c:a', 'alac', '-sample_fmt', 's16p',
      '-tag:v', primary.video.stream.codec_tag_string, '-video_track_timescale', String(primary.video.scale),
      '-movie_timescale', String(rate), '-avoid_negative_ts', 'disabled', '-f', 'mp4', pending])
    const measured = await inspectDialogueSource(toolkit, pending)
    const audio = firstStreamOfType(await probeMedia(toolkit, pending), 'audio')
    const actual = await decodeDialoguePcm(toolkit, pending, readbackPcm, measured.audio, 's16le')
    if (audio?.codecName !== 'alac' || measured.video.packetsSha256 !== primary.video.packetsSha256
      || measured.video.frames !== primary.video.frames || measured.video.rate !== primary.video.rate
      || measured.audio.rate !== rate || measured.audio.channels !== primary.audio.channels
      || measured.audio.samples !== primary.audio.samples || !actual.equals(edit.after)) {
      throw invalid('候选回读没有保留完整视频包、时间戳或逐样点无损声音。')
    }
    await verifyDialogueFiles([source, { path: snapshot, sha256: source.sha256 }], signal)
    const result = sameSourceDialogueTrialSchema.parse({ kind: 'muse_same_source_dialogue_trial', version: 1,
      project, episode, reordered: basis, recipe: plan, output: { path: output, sha256: await fileSha256(pending, signal) },
      video: { packetsSha256: measured.video.packetsSha256, frames: measured.video.frames, timeBase: measured.video.stream.time_base },
      audio: { sampleRate: rate, sampleFormat: 's16le', channels: measured.audio.channels, samples: measured.audio.samples,
        beforeSha256: digest(before), afterSha256: digest(actual), outsideTargetSha256: edit.outside,
        targetBeforeSha256: digest(edit.beforeTarget), targetAfterSha256: digest(edit.afterTarget) },
      reviewStatus: 'pending_review', listeningVerified: false, sourceApproved: false })
    await requireDialogueDirectory(directory); signal?.throwIfAborted()
    await link(pending, output); linked = true
    await writeFile(receipt, JSON.stringify(result, null, 2) + '\n', { flag: 'wx' })
    published = true
    return result
  } finally {
    await requireDialogueDirectory(directory)
    await Promise.all([snapshot, originalPcm, patchPcm, readbackPcm, pending].map(path => rm(path, { force: true })))
    if (!published) {
      if (linked) await rm(output, { force: true })
      await rm(receipt, { force: true }); await rmdir(directory)
    }
  }
}
