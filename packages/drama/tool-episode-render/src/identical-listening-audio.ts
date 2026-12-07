/** Compare the already heard and current MP4's complete playable audio without writing media. */
import { createHash } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import { extname, isAbsolute, relative, sep } from 'node:path'
import { z } from 'zod'
import { fileSha256 } from './cache.ts'
import type { MediaToolkit } from './types.ts'

const probeSchema = z.object({ format: z.object({ duration: z.coerce.number().positive() }), streams: z.tuple([
  z.object({ codec_name: z.literal('aac'), sample_rate: z.literal('48000'), channels: z.literal(2),
    channel_layout: z.literal('stereo'), time_base: z.literal('1/48000'), start_pts: z.literal(0),
    duration_ts: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER) }),
]) })

const localMp4 = ['-protocol_whitelist', 'file', '-f', 'mov', '-enable_drefs', '0']
const frame = /^0,\s*(\d+),\s*(\d+),\s*(\d+),\s*(\d+),\s*([a-f0-9]{64})$/u

type Media = { readonly path: string; readonly sha256: string }

function pending(detail: string): never {
  throw new Error(`CONTENT_REVIEW_PENDING: ${detail} 请实际试听当前版本。`)
}

async function mediaStamp(root: string, media: Media): Promise<string> {
  const resolved = await realpath(media.path)
  const part = relative(root, resolved)
  if (!part || part === '..' || part.startsWith(`..${sep}`) || isAbsolute(part) || extname(resolved).toLowerCase() !== '.mp4') {
    pending('试听复用只接受当前项目内的两份 MP4。')
  }
  const stat = await lstat(media.path, { bigint: true })
  if (!stat.isFile()) pending('试听复用需要普通文件。')
  return [resolved, stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join('\0')
}

async function audioSamples(toolkit: MediaToolkit, media: Media, duration: number): Promise<number> {
  const result = await toolkit.channel.run(toolkit.ffprobe, ['-v', 'error', ...localMp4, '-select_streams', 'a',
    '-show_entries', 'format=duration:stream=codec_name,sample_rate,channels,channel_layout,time_base,start_pts,duration_ts',
    '-of', 'json', media.path])
  if (result.code !== 0) pending('无法读取用于试听复用的音轨时钟。')
  let raw: unknown
  try { raw = JSON.parse(result.stdout) } catch (error) {
    void error // A malformed subprocess result cannot establish an audio clock.
    pending('无法读取用于试听复用的音轨时钟。')
  }
  const clock = probeSchema.safeParse(raw)
  if (!clock.success || clock.data.format.duration.toFixed(6) !== duration.toFixed(6)) {
    pending('试听复用需要等长成片与零起点的单条 48 kHz 双声道 AAC。')
  }
  return clock.data.streams[0].duration_ts
}

async function playbackDigest(toolkit: MediaToolkit, media: Media, count: number): Promise<string> {
  const result = await toolkit.channel.run(toolkit.ffmpeg, ['-v', 'error', '-nostdin', '-xerror', '-copyts', ...localMp4,
    '-i', media.path, '-map', '0:a:0', '-af', `atrim=end_sample=${String(count)}`, '-c:a', 'pcm_f32le',
    '-f', 'framehash', '-hash', 'sha256', 'pipe:1'])
  if (result.code !== 0) pending('完整解码试听音轨失败。')
  const lines = result.stdout.trim().split(/\r?\n/u)
  if (!['#hash: SHA256', '#tb 0: 1/48000', '#codec_id 0: pcm_f32le', '#channel_layout_name 0: stereo']
    .every(header => lines.includes(header))) pending('解码音轨的格式或时钟无法核实。')
  const digest = createHash('sha256')
  let position = 0
  for (const line of lines) {
    if (line.startsWith('#')) continue
    const row = frame.exec(line)
    const samples = Number(row?.[3])
    if (row === null || Number(row[1]) !== position || Number(row[2]) !== position || !Number.isSafeInteger(samples)
      || samples <= 0 || samples > count - position || Number(row[4]) !== samples * 8) pending('解码音轨存在断点或样本缺失。')
    digest.update(`${String(samples)}:${row[5]}\n`)
    position += samples
  }
  if (position !== count) pending('完整解码音轨的样本数不符。')
  return digest.digest('hex')
}

/** Verify identical full playback from two exact files for reuse of an existing native listening answer.
 * @param toolkit - Managed local FFmpeg and ffprobe access.
 * @param project - Current project containing both rendered MP4s.
 * @param prior - Exact previously heard MP4.
 * @param current - Exact current MP4 with independently reviewed pictures.
 * @param duration - Measured complete MP4 duration shared by both files.
 */
export async function verifyIdenticalListeningAudio(toolkit: MediaToolkit, project: string, prior: Media,
  current: Media, duration: number): Promise<void> {
  const root = await realpath(project)
  const check = async (media: Media, before?: string): Promise<string> => {
    try {
      const stamp = await mediaStamp(root, media)
      if ((before !== undefined && before !== stamp) || await fileSha256(media.path) !== media.sha256
        || await mediaStamp(root, media) !== stamp) pending('核验期间成片已变化。')
      return stamp
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? error.code : undefined
      if (code === 'ENOENT' || code === 'ENOTDIR') pending('用于试听复用的成片已找不到。')
      throw error
    }
  }
  const priorStamp = await check(prior), currentStamp = await check(current)
  const count = await audioSamples(toolkit, prior, duration)
  if (await audioSamples(toolkit, current, duration) !== count
    || await playbackDigest(toolkit, prior, count) !== await playbackDigest(toolkit, current, count)) {
    pending('当前成片与已试听成片的完整播放音轨不一致。')
  }
  await check(prior, priorStamp)
  await check(current, currentStamp)
}
