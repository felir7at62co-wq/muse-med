/**
 * The two-second ending: the last body shot's real tail frame, and the effect
 * blended over it.
 *
 * The tail frame is extracted by seeking to the end (`-sseof`) and is then
 * *proved* against a full sequential decode, because a too-short seek window
 * returns exit code 0 without writing any file — a silent failure that produced
 * an ending built from the wrong frame. The seek window here is 0.1 seconds, and
 * the extracted frame's `framemd5` must equal the last frame of a sequential
 * decode; when it does not, the frame is re-extracted by index, and if that still
 * does not match, the render stops instead of freezing an unverified frame.
 *
 * Bundled defaults and caller-supplied paths require the same original bytes.
 * The selected playback mode must fit the effect into the ending window.
 *
 * @module @deepseek-ai/dsh-tool-episode-render/ending
 */

import { stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import { fileSha256 } from './cache.ts'
import { DEFAULT_DELIVERY, ENDING_SECONDS, endingEffectFilter, type ShippedEndingAsset } from './delivery.ts'
import { probeMedia, runFfmpeg } from './ffmpeg.ts'
import { pathExists } from './paths.ts'
import type { EndingEffectFit, EndingEffectTiming, TimelineDelivery, MediaToolkit, TailFrameEvidence } from './types.ts'

/**
 * How far before the end the seek starts.
 *
 * `-sseof -0.05` returns exit code 0 without writing a file on some sources, so
 * the window is widened rather than trusted. See the module note.
 */
export const TAIL_SEEK_SECONDS = '-0.1'

/** The pixel format both sides of the comparison are hashed in. */
const COMPARISON_PIXEL_FORMAT = 'rgb24'

/**
 * Fail unless one supplied ending file is present, naming which cause it is.
 *
 * A missing ending file has two causes whose fixes differ, and the caller cannot
 * tell them apart from the path alone: the installed product never received the
 * file, or the caller named a path that is not the shipped assets directory. The
 * two shipped ending files share that directory, so the sibling's shipped bytes
 * are the witness: a directory holding the sibling but not this file is an
 * installation that lost it, and a directory holding neither is not the shipped
 * assets directory. The bytes of the file itself are judged separately, by
 * {@link requireShippedEndingAsset}.
 * @param path - Absolute path of the file the caller supplied.
 * @param asset - The asset the delivery spec ships and accepts.
 * @param sibling - The other shipped ending file, which shares this asset's directory.
 * @throws {HarnessError} When the path is absent, inaccessible, empty or not a regular file.
 */
export async function requireEndingAssetFile(
  path: string,
  asset: ShippedEndingAsset,
  sibling: ShippedEndingAsset,
): Promise<void> {
  let info
  try {
    info = await stat(path)
  } catch (cause) {
    throw new HarnessError(`${asset.label}不存在或不可读：${path}。${await endingRepairHint(path, asset, sibling)}`,
      'RENDER_ENDING_ASSET_UNAVAILABLE', { cause })
  }
  if (info.isFile() && info.size > 0) return
  const issue = info.isFile() ? '是空文件' : '路径不是普通文件'
  throw new HarnessError(`${asset.label}${issue}：${path}。${await endingRepairHint(path, asset, sibling)}`,
    'RENDER_ENDING_ASSET_UNAVAILABLE')
}

/** Only inspect a sibling on failure. It identifies an incomplete installation but cannot replace the requested file. */
async function endingRepairHint(path: string, asset: ShippedEndingAsset, sibling: ShippedEndingAsset): Promise<string> {
  const directory = dirname(path)
  const witness = join(directory, basename(sibling.file))
  const siblingShipped = await stat(witness).then(info => info.isFile(), () => false)
    && await fileSha256(witness).then(measured => measured === sibling.sha256, () => false)
  return siblingShipped
    ? `同目录的 ${basename(sibling.file)} 校验通过，技能素材目录已随包安装。请补齐随包原件 ${asset.file}（SHA-256 ${asset.sha256}）。`
    : `请核对路径和安装内容。若此处不是随包 assets 目录，请指定 ${asset.file}（SHA-256 ${asset.sha256}）的完整路径。`
}

/**
 * Fail unless one supplied ending file is the shipped asset.
 *
 * The two ending files arrive as caller-supplied paths, so the location proves
 * nothing: only the bytes do. A file that exists and is non-empty but is not the
 * shipped asset would render an ending the delivery spec never approved, so it is
 * refused by name instead.
 * @param path - Absolute path of the file the caller supplied.
 * @param asset - The asset the delivery spec ships and accepts.
 * @throws {HarnessError} When reading fails or the file's SHA-256 differs from the shipped asset.
 */
export async function requireShippedEndingAsset(path: string, asset: ShippedEndingAsset): Promise<void> {
  let measured: string
  try {
    measured = await fileSha256(path)
  } catch (cause) {
    throw new HarnessError(`${asset.label}不可读。请检查随包文件 ${asset.file} 的位置与读取权限。`,
      'RENDER_ENDING_ASSET_UNAVAILABLE', { cause })
  }
  if (measured === asset.sha256) return
  throw new HarnessError(`${asset.label}不是随包素材：${path} 的 SHA-256 是 ${measured}，`
    + `随包 ${asset.file} 才是本片尾的素材（SHA-256 ${asset.sha256}）。`
    + '请改用随包素材，不要换成其它文件。', 'RENDER_ENDING_ASSET_MISMATCH')
}

/**
 * Fail when the ending effect cannot fit inside the ending window.
 *
 * With source_once the effect plays at its own speed, so an effect longer
 * than the window would be cut mid-action by the ending's own length. That
 * mismatch is a failed render rather than a silently truncated ending.
 * @param toolkit - The binaries and channel to use.
 * @param effect - Absolute path of the ending effect video.
 * @param fit - Explicit fit; omission preserves original-speed playback.
 * @returns Measured source duration, actual effect coverage and playback speed.
 * @throws {Error} When the duration is invalid or source_once exceeds {@link ENDING_SECONDS}.
 * @throws {MediaCommandError} When the effect cannot be probed.
 */
export async function requireEndingEffectFits(
  toolkit: MediaToolkit, effect: string, fit: EndingEffectFit = 'source_once',
): Promise<EndingEffectTiming> {
  const measured = (await probeMedia(toolkit, effect)).durationSeconds
  if (!Number.isFinite(measured) || measured <= 0) throw new Error('片尾特效必须有可测得的正数时长。')
  if (fit === 'stretch_to_window') return { fit, sourceDurationSeconds: measured,
    targetDurationSeconds: ENDING_SECONDS, speed: measured / ENDING_SECONDS }
  if (measured <= ENDING_SECONDS) return { fit, sourceDurationSeconds: measured,
    targetDurationSeconds: measured, speed: 1 }
  throw new Error(`片尾特效 ${effect} 时长 ${measured.toFixed(3)} 秒，超过片尾 ${ENDING_SECONDS.toFixed(3)} 秒的窗口。`
    + '特效按自身原速只播放一次，超出的部分会被截断；'
    + '请换用不超长的片尾特效，或先把它裁到这个窗口以内。')
}

/**
 * The last video frame's index in a sequential `framemd5` report.
 * @param frameCount - Frames the report listed.
 * @returns The 0-based index of the final frame.
 */
export function lastFrameIndex(frameCount: number): number {
  return frameCount - 1
}

/**
 * Read the frame hashes from a `framemd5` report.
 *
 * `framemd5` writes one comma-separated line per frame and one hash-only line per
 * stream, so only the per-frame lines are hashes of the picture.
 * @param output - Everything `framemd5` wrote to standard output.
 * @returns One MD5 per decoded frame, in decode order.
 */
export function parseFramemd5(output: string): string[] {
  const hashes: string[] = []
  for (const line of output.split(/\r?\n/)) {
    const fields = line.split(',')
    if (fields.length < 2 || !/^\s*\d+\s*$/.test(fields.slice(0, 1).join(''))) continue
    const hash = fields.slice(-1).join('').trim()
    if (hash !== '') hashes.push(hash)
  }
  return hashes
}

/**
 * Hash one image file's single frame.
 * @param toolkit - The binaries and channel to use.
 * @param file - Absolute path of the image to decode.
 * @returns The frame's MD5.
 * @throws {Error} When the file holds no decodable frame.
 */
async function frameHash(toolkit: MediaToolkit, file: string): Promise<string> {
  const outcome = await toolkit.channel.run(toolkit.ffmpeg, [
    '-v', 'error', '-i', file, '-pix_fmt', COMPARISON_PIXEL_FORMAT, '-f', 'framemd5', '-',
  ])
  if (outcome.code !== 0) {
    throw new Error(`无法读取尾帧 ${file} 的 framemd5：${outcome.stderr.trim()}。`
      + '请确认该 PNG 没有被截断；必要时删掉渲染缓存目录后重跑 render。')
  }
  const hashes = parseFramemd5(outcome.stdout)
  const hash = hashes.slice(-1).join('')
  if (hash === '') {
    throw new Error(`${file}: 解不出任何一帧的 framemd5，说明这个尾帧文件是空的或已损坏。`
      + '请删掉渲染缓存目录后重跑 render。')
  }
  return hash
}

/**
 * Hash every frame of one video by decoding it from the start.
 * @param toolkit - The binaries and channel to use.
 * @param file - Absolute path of the video to decode.
 * @returns The frame hashes in decode order.
 * @throws {Error} When the decode fails or yields no frame.
 */
async function sequentialFrameHashes(toolkit: MediaToolkit, file: string): Promise<string[]> {
  const outcome = await toolkit.channel.run(toolkit.ffmpeg, [
    '-v', 'error', '-i', file, '-an', '-pix_fmt', COMPARISON_PIXEL_FORMAT, '-f', 'framemd5', '-',
  ])
  if (outcome.code !== 0) {
    throw new Error(`无法顺序解码 ${file} 取尾帧：${outcome.stderr.trim()}。`
      + '请确认该镜的成片文件可完整解码，修复后重跑 render。')
  }
  const hashes = parseFramemd5(outcome.stdout)
  if (hashes.length === 0) {
    throw new Error(`${file}: 顺序解码没有得到任何一帧，说明该镜的成片是空的或已损坏。`
      + '请重新导出该镜后重跑 render。')
  }
  return hashes
}

/** Extract the indexed final frame and compare its pixels with the sequential decode. */
async function indexedTailFrame(
  toolkit: MediaToolkit,
  sourceVideo: string,
  target: string,
  hashes: readonly string[],
  missingSeekFrame: boolean,
): Promise<TailFrameEvidence> {
  const sequentialTailMd5 = hashes.slice(-1).join('')
  await runFfmpeg(toolkit, [
    '-y', '-v', 'error', '-i', sourceVideo,
    '-vf', `select=eq(n\\,${String(lastFrameIndex(hashes.length))})`,
    '-frames:v', '1', '-f', 'image2', target,
  ])
  const decodedMd5 = await frameHash(toolkit, target)
  if (decodedMd5 !== sequentialTailMd5) {
    const comparison = missingSeekFrame
      ? `顺序抽出的帧 ${decodedMd5} 与最后一帧 ${sequentialTailMd5}`
      : `按索引抽出的帧 ${decodedMd5} 与顺序解码的最后一帧 ${sequentialTailMd5}`
    throw new Error(`尾帧校验不通过：${comparison} 不一致`
      + `（源文件 ${sourceVideo}）。请确认该文件在渲染期间没有被改写，然后重跑 render。`)
  }
  return {
    path: target,
    frameMd5: decodedMd5,
    sequentialTailMd5,
    fromSequentialDecode: true,
    matchesSequentialTail: true,
  }
}

/**
 * Extract the ending frame and prove it is the source's real last frame.
 * @param toolkit - The binaries and channel to use.
 * @param sourceVideo - Absolute path of the last body shot's video.
 * @param target - Absolute path of the PNG to write.
 * @returns The written frame plus the evidence that it is the tail frame.
 * @throws {Error} When the seek writes nothing, or the extracted frame cannot be proved to be the tail.
 */
export async function extractTailFrame(
  toolkit: MediaToolkit,
  sourceVideo: string,
  target: string,
): Promise<TailFrameEvidence> {
  await runFfmpeg(toolkit, [
    '-y', '-v', 'error', '-sseof', TAIL_SEEK_SECONDS, '-i', sourceVideo, '-frames:v', '1', '-f', 'image2', target,
  ])
  if (!await pathExists(target)) {
    const hashes = await sequentialFrameHashes(toolkit, sourceVideo)
    return indexedTailFrame(toolkit, sourceVideo, target, hashes, true)
  }
  const frameMd5 = await frameHash(toolkit, target)
  const hashes = await sequentialFrameHashes(toolkit, sourceVideo)
  const sequentialTailMd5 = hashes.slice(-1).join('')
  if (frameMd5 === sequentialTailMd5) {
    return { path: target, frameMd5, sequentialTailMd5, fromSequentialDecode: false, matchesSequentialTail: true }
  }
  return indexedTailFrame(toolkit, sourceVideo, target, hashes, false)
}

/**
 * Build the ending clip from the frozen frame and the ending effect.
 *
 * The freeze image is a looped input and `-t` cuts the result at exactly
 * {@link ENDING_SECONDS}, so the ending's length never depends on the effect's own
 * duration. Original-speed playback leaves the rest as the freeze frame;
 * explicit stretch timing instead retimes the complete source across the window.
 * @param toolkit - The binaries and channel to use.
 * @param tailFrame - Absolute path of the frozen frame.
 * @param effect - Absolute path of the ending effect video.
 * @param target - Absolute path of the clip to write.
 * @param encoder - The encoder the body clips were encoded with.
 * @param delivery - Optional output geometry; omitted for legacy delivery.
 * @param encoderArgs - That encoder's rate-control arguments.
 * @param timing - Optional measured source and explicitly selected effect fit.
 */
export async function buildEndingClip(
  toolkit: MediaToolkit,
  tailFrame: string,
  effect: string,
  target: string,
  encoder: string,
  encoderArgs: readonly string[],
  delivery: TimelineDelivery = DEFAULT_DELIVERY,
  timing?: EndingEffectTiming,
): Promise<void> {
  await runFfmpeg(toolkit, [
    '-y', '-v', 'error', '-loop', '1', '-i', tailFrame, '-i', effect,
    '-filter_complex', endingEffectFilter(delivery, timing), '-map', '[v]',
    '-t', ENDING_SECONDS.toFixed(3), '-an', '-r', String(delivery.fps), '-c:v', encoder, ...encoderArgs, target,
  ])
}
