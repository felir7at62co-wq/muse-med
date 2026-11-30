/**
 * What an edited cut reads from the project: the video files of its segments, and the picture size and rate the episode was prepared with.
 *
 * @module
 */
import { realpath, stat } from 'node:fs/promises'
import { extname, isAbsolute, join, relative } from 'node:path'
import { DEFAULT_DELIVERY } from '@deepseek-ai/dsh-tool-episode-render/delivery'
import type { Delivery } from './muse-cut-export.ts'
import { readProjectFile } from './muse-cut-files.ts'
import { AUDIO_TYPES } from './muse-cut-sounds.ts'
import type { CutState } from './muse-cut-state.ts'

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const inRange = (value: unknown, low: number, high: number): value is number => typeof value === 'number' && Number.isFinite(value) && value >= low && value <= high

/**
 * The delivery geometry the episode was prepared with.
 * @param project - Absolute project root.
 * @param episode - The episode number.
 * @returns The size and rate of `editing/NN-timeline.json`, or the product default when the file has none or a size outside 16 to 8192
 *   pixels or a rate outside 1 to 240 frames per second (the numbers go into the ffmpeg command).
 */
export async function deliveryOf(project: string, episode: number): Promise<Delivery> {
  const text = await readProjectFile(join(project, 'editing', `${String(episode).padStart(2, '0')}-timeline.json`)).catch(() => undefined)
  const timeline: unknown = text === undefined ? undefined : JSON.parse(text)
  const found = isRecord(timeline) && isRecord(timeline['delivery']) ? timeline['delivery'] : undefined
  const side = (value: unknown): value is number => inRange(value, 16, 8192) && Number.isInteger(value)
  if (found === undefined || !side(found['width']) || !side(found['height']) || !inRange(found['fps'], 1, 240)) return DEFAULT_DELIVERY
  return { width: found['width'], height: found['height'], fps: found['fps'] }
}

/** Videos the edit card reads and registers. ffmpeg is told to read them as mp4 files, so only these containers are accepted. */
export const VIDEO_EXTENSIONS: ReadonlySet<string> = new Set(['.mp4', '.m4v', '.mov'])

/**
 * Check that every video a cut reads is a video file of the project.
 *
 * `cut.json` can be written by anyone who can write in the project, so a source is not trusted: it must be an absolute path that
 * leads, links followed, to an mp4 file inside the project folder. The cut that comes back names the real paths.
 * @param project - Absolute project root.
 * @param cut - The cut to export.
 * @returns The same cut with the real path of each source.
 * @throws When a segment is still a placeholder for a video not made yet, or a source is not a video file of the project.
 */
export async function withProjectSources(project: string, cut: CutState): Promise<CutState> {
  const waiting = cut.segments.filter(segment => segment.waiting === true).length
  if (waiting > 0) throw new Error(`还有 ${String(waiting)} 段视频没生成好，全部生成后才能导出`)
  const real = new Map<string, string>()
  for (const source of new Set(cut.segments.map(segment => segment.src))) {
    if (!isAbsolute(source)) throw new Error(`${source} is not an absolute path of a video of the project`)
    const file = await realpath(source).catch(() => { throw new Error(`${source} was not found`) })
    const inside = relative(project, file)
    if (inside.startsWith('..') || isAbsolute(inside)) throw new Error(`${source} is outside the project`)
    if (!(await stat(file)).isFile() || !VIDEO_EXTENSIONS.has(extname(file).toLowerCase())) throw new Error(`${source} is not an mp4 file`)
    real.set(source, file)
  }
  const sounds = await Promise.all((cut.sounds ?? []).map(async (sound) => {
    if (!isAbsolute(sound.src)) throw new Error(`${sound.src} is not an absolute path of a sound of the project`)
    const file = await realpath(sound.src).catch(() => { throw new Error(`${sound.src} was not found`) })
    const inside = relative(join(project, 'media', 'sounds'), file)
    if (inside.startsWith('..') || isAbsolute(inside)) throw new Error(`${sound.src} is not one of the project's sounds (media/sounds)`)
    if (!(await stat(file)).isFile() || !Object.hasOwn(AUDIO_TYPES, extname(file).toLowerCase())) throw new Error(`${sound.src} is not an audio file`)
    return { ...sound, src: file }
  }))
  const segments = cut.segments.map(segment => ({ ...segment, src: real.get(segment.src) ?? segment.src }))
  return { ...cut, segments, ...sounds.length === 0 ? {} : { sounds } }
}
