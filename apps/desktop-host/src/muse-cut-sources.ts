/**
 * What an edited cut reads from the project: the video files of its segments, and the picture size and rate the episode was prepared with.
 *
 * @module
 */
import { readFile, realpath, stat } from 'node:fs/promises'
import { extname, isAbsolute, join, relative } from 'node:path'
import { DEFAULT_DELIVERY } from '@deepseek-ai/dsh-tool-episode-render/delivery'
import type { Delivery } from './muse-cut-export.ts'
import type { CutState } from './muse-cut-state.ts'

/** The delivery geometry the episode was prepared with, or the product default. */
export async function deliveryOf(project: string, episode: number): Promise<Delivery> {
  const timeline = await readFile(join(project, 'editing', `${String(episode).padStart(2, '0')}-timeline.json`), 'utf8').then(text => JSON.parse(text.replace(/^\uFEFF/u, '')) as unknown, () => undefined)
  const found = typeof timeline === 'object' && timeline !== null && 'delivery' in timeline ? (timeline as { delivery?: Partial<Delivery> }).delivery : undefined
  const ok = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0
  if (found === undefined || !ok(found.width) || !ok(found.height) || !ok(found.fps)) return DEFAULT_DELIVERY
  return { width: found.width, height: found.height, fps: found.fps }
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
 * @throws When a source is not a video file of the project.
 */
export async function withProjectSources(project: string, cut: CutState): Promise<CutState> {
  const real = new Map<string, string>()
  for (const source of new Set(cut.segments.map(segment => segment.src))) {
    if (!isAbsolute(source)) throw new Error(`${source} is not an absolute path of a video of the project`)
    const file = await realpath(source).catch(() => { throw new Error(`${source} was not found`) })
    const inside = relative(project, file)
    if (inside.startsWith('..') || isAbsolute(inside)) throw new Error(`${source} is outside the project`)
    if (!(await stat(file)).isFile() || !VIDEO_EXTENSIONS.has(extname(file).toLowerCase())) throw new Error(`${source} is not an mp4 file`)
    real.set(source, file)
  }
  return { ...cut, segments: cut.segments.map(segment => ({ ...segment, src: real.get(segment.src) ?? segment.src })) }
}
