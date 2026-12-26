/** Read explicit, already selected local shots using the renderer's manifest fields and package numbering. */
import { readdir, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { parseShotManifest, type ShotSource } from '@deepseek-ai/dsh-tool-episode-render/subtitles'
import type { HashCache } from './hash-cache.ts'
import type { BlockedEpisode } from './types.ts'

type SelectionProblem = Pick<BlockedEpisode, 'reason' | 'shots'>
type Manifest = { sources: ShotSource[]; lines: ReadonlyMap<number, readonly string[]> }

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Only projects without a locked plan and review records can supply their own renderer manifest.
 * @param project - Local project root.
 * @param code - Requested, zero-padded episode.
 * @param path - Manifest filename used in diagnostics.
 * @param document - Parsed manifest. A derived list from a removed locked plan is never a new selection.
 * @returns Selected inputs, or the affected package numbers without any media work.
 */
export async function readLocalManifest(project: string, code: string, path: string, document: Record<string, unknown>):
Promise<Manifest | SelectionProblem> {
  if (document.episode === undefined && document.total_shots === undefined) return { reason: 'package_missing', shots: [] }
  const count = document.total_shots
  const rows: unknown[] = Array.isArray(document.shots) ? document.shots : []
  // Use the episode plan's 1..500 range before expanding a count supplied by a file.
  if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 1 || count > 500) {
    return { reason: 'package_changed', shots: [] }
  }
  const packages = Array.from({ length: count }, (_, index) => index + 1)
  if (document.episode !== code && document.episode !== Number(code)) return { reason: 'package_changed', shots: packages }
  let names: string[]
  try { names = await readdir(join(project, 'reviews')) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    names = []
  }
  const pattern = new RegExp(`^ep${code}-p(\\d+)\\.json$`, 'u')
  const reviews = names.flatMap((name) => {
    const number = pattern.exec(name)?.[1]
    return number === undefined ? [] : [Number(number)]
  })
  if (reviews.length) return { reason: 'package_missing', shots: reviews.sort((a, b) => a - b) }

  const invalid = new Set<number>(), missing = new Set(packages)
  const lines = new Map<number, string[]>()
  for (const [index, row] of rows.entries()) {
    if (!record(row) || typeof row.shot !== 'number' || !Number.isSafeInteger(row.shot) || row.shot < 1 || row.shot > count) {
      invalid.add(index + 1)
      continue
    }
    const shot = row.shot
    if (lines.has(shot) || row.package !== shot || (row.status !== undefined && row.status !== 'approved')) {
      invalid.add(shot)
      continue
    }
    const text: unknown = row.lines ?? []
    if (!Array.isArray(text) || !text.every((line): line is string => typeof line === 'string')) {
      invalid.add(shot)
      continue
    }
    lines.set(shot, text)
    if (typeof row.video !== 'string' || !row.video.trim()) continue
    missing.delete(shot)
    if (typeof row.expected_video_sha256 !== 'string' || !/^[a-f0-9]{64}$/iu.test(row.expected_video_sha256)
      || (row.audio !== undefined && (typeof row.audio !== 'string' || !row.audio.trim()))
      || (typeof row.audio === 'string' && resolve(project, row.audio) !== resolve(project, row.video)
        && row.expected_audio_sha256 === undefined)
      || (row.expected_audio_sha256 !== undefined && (typeof row.expected_audio_sha256 !== 'string'
        || !/^[a-f0-9]{64}$/iu.test(row.expected_audio_sha256)))) invalid.add(shot)
  }
  if (invalid.size) return { reason: 'selection_changed', shots: [...invalid].sort((a, b) => a - b) }
  if (missing.size) return { reason: 'selection_missing', shots: [...missing] }
  return { sources: parseShotManifest(document, path), lines }
}

/**
 * Check that the selected file is an ordinary project file. The root itself may be reached through a system alias.
 * @param project - Original absolute project name.
 * @param root - Canonical project root.
 * @param file - Absolute or project-relative filename.
 * @returns False for a different project, a link or a non-file. A missing file keeps its original filesystem error.
 */
export async function projectFile(project: string, root: string, file: string): Promise<boolean> {
  if (file.includes('\0') || /^[a-z][a-z0-9+.-]*:\/\//iu.test(file) || /^[\\/]{2}/u.test(file)) return false
  const path = resolve(project, file), rel = relative(project, path)
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return false
  return await realpath(path) === resolve(root, rel) && (await stat(path)).isFile()
}

/**
 * Check selected bytes before probing them or looking up transcripts. Explicit picks always verify the current bytes.
 * @param project - Project root.
 * @param root - Canonical project root.
 * @param sources - Selected rows in timeline order.
 * @param hash - Project hash cache used by the transcript reader.
 * @param explicit - Whether the selection comes directly from an authored manifest, without legacy reviews.
 * @returns The affected packages if any file is missing, changed or unreadable.
 */
export async function checkSelectedFiles(project: string, root: string, sources: readonly ShotSource[], hash: HashCache,
  explicit: boolean): Promise<SelectionProblem | undefined> {
  const missing: number[] = [], changed: number[] = [], unreadable: number[] = []
  for (const row of sources) {
    try {
      const video = resolve(project, row.video), audio = resolve(project, row.audio)
      if (!await projectFile(project, root, row.video) || (audio !== video && !await projectFile(project, root, row.audio))) {
        changed.push(row.shot)
        continue
      }
      const matches = async (file: string, expected: string | undefined) => expected === undefined
        || await hash.sha256(file, undefined, explicit ? 'verify' : 'cached') === expected
      if (!await matches(video, row.expectedVideoSha256)
        || (video === audio && row.expectedVideoSha256 !== undefined
          ? row.expectedAudioSha256 !== undefined && row.expectedAudioSha256 !== row.expectedVideoSha256
          : !await matches(audio, row.expectedAudioSha256))) changed.push(row.shot)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') missing.push(row.shot)
      else unreadable.push(row.shot)
    }
  }
  if (missing.length) return { reason: 'selection_missing', shots: missing }
  if (changed.length) return { reason: 'selection_changed', shots: changed }
  if (unreadable.length) return { reason: 'media_unreadable', shots: unreadable }
  return undefined
}
