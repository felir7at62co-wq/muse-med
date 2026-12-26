/**
 * Subtitle and draft builders share the measured picture clock and selected sound. A locked plan owns its
 * package reviews and derived renderer manifest. Without either, the project may supply the selected local
 * originals and their digests in the same manifest. A partial or obsolete selection never chooses another file.
 */
import { createHash } from 'node:crypto'
import { readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { episodeNumberOf, episodePaths, readProjectDelivery, resolveShots, type MediaToolkit, type ShotSource }
  from '@deepseek-ai/dsh-tool-episode-render/subtitles'
import type { HashCache } from './hash-cache.ts'
import { checkSelectedFiles, projectFile, readLocalManifest } from './local-manifest.ts'
import type { BlockedEpisode, EpisodeFiles, EpisodeSource, ResolvedEpisode } from './types.ts'

const VOICED = new Set(['dialogue', 'vo'])

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

async function readOptional(file: string): Promise<Buffer | undefined> {
  try { return await readFile(file) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

function parse(bytes: Buffer, file: string): Record<string, unknown> {
  const value: unknown = JSON.parse(bytes.toString('utf8').replace(/^﻿/u, ''))
  if (!record(value)) throw new Error(`${file} 不是 JSON 对象。`)
  return value
}

/**
 * Output files of one local episode.
 * @param project - Absolute project root.
 * @param code - Two-digit episode.
 * @returns The SRT beside the renderer's subtitle path and the review files under `subtitles/`.
 */
export function localEpisodeFiles(project: string, code: string): EpisodeFiles {
  return { srt: episodePaths(project, code).subtitle, state: join(project, 'subtitles', `${code}.state.json`),
    review: join(project, 'subtitles', `${code}.review.json`), decisions: join(project, 'subtitles', `${code}.decisions.json`) }
}

/**
 * Path of the renderer manifest for one episode.
 * @param project - Absolute project root.
 * @param code - Two-digit episode.
 * @returns `editing/NN-shots.json`.
 */
export function localShotManifestPath(project: string, code: string): string {
  return join(project, 'editing', `${code}-shots.json`)
}

async function bibleNames(project: string): Promise<string[]> {
  const bytes = await readOptional(join(project, 'project_config.json'))
  if (bytes === undefined) return []
  const config = parse(bytes, join(project, 'project_config.json'))
  const bible = config.project_bible
  if (!record(bible) || !Array.isArray(bible.characters)) return []
  return bible.characters.flatMap((row: unknown) => {
    if (!record(row)) return []
    const aliases: unknown[] = Array.isArray(row.aliases) ? row.aliases : []
    return [row.name, ...aliases].filter((name): name is string => typeof name === 'string')
  })
}

/** Undefined is absent. Invalid or cross-project metadata must not activate another selection mode. */
async function metadata(project: string, root: string, path: string) {
  try {
    if (!await projectFile(project, root, path)) return null
    const bytes = await readFile(path)
    const data: unknown = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/u, ''))
    return record(data) ? { bytes, data } : null
  } catch (error) {
    if (error instanceof SyntaxError) return null
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

/** Only the exact projection emitted by the legacy plan reader may be replaced on a new approval. */
function isProjection(data: Record<string, unknown>, bytes: Buffer): boolean {
  if (!Array.isArray(data.shots)) return false
  const shots = data.shots.flatMap((row: unknown, index: number) => record(row)
    && typeof row.video === 'string' && typeof row.audio === 'string'
    ? [{ shot: index + 1, package: index + 1, video: row.video, audio: row.audio }] : [])
  return bytes.toString('utf8') === `${JSON.stringify({ shots }, null, 2)}\n`
}

/**
 * Resolve one local episode.
 * @param project - Absolute project root.
 * @param episode - Episode number.
 * @param hash - Stat-keyed digest cache.
 * @param toolkit - Probe-memoizing media toolkit.
 * @returns The resolved episode, or the reason and packages that block it.
 */
export async function resolveLocalEpisode(project: string, episode: number, hash: HashCache, toolkit: MediaToolkit):
Promise<ResolvedEpisode | BlockedEpisode> {
  const code = episodeNumberOf(episode)
  const blocked = (reason: BlockedEpisode['reason'], shots: readonly number[]): BlockedEpisode => ({ kind: 'blocked', episode, reason, shots })
  const root = await realpath(project)
  const plan = await metadata(project, root, join(project, 'episode_packages', code, 'package.json'))
  const manifestPath = localShotManifestPath(project, code)
  const manifest = await metadata(project, root, manifestPath)
  if (plan === null) return blocked('package_changed', [])
  if (manifest === null) return blocked('selection_changed', [])
  const rows = Array.isArray(plan?.data.shots) ? plan.data.shots.filter(record) : []
  const lines = new Map<number, readonly string[]>()
  let sources: ShotSource[]
  let projection: string | undefined
  if (plan === undefined) {
    if (manifest === undefined) return blocked('package_missing', [])
    const local = await readLocalManifest(project, code, manifestPath, manifest.data)
    if ('reason' in local) return blocked(local.reason, local.shots)
    sources = local.sources
    for (const [shot, text] of local.lines) lines.set(shot, text)
  } else {
    const tasks: unknown[] = Array.isArray(plan.data.video_tasks) ? plan.data.video_tasks : []
    if (tasks.length === 0) return blocked('package_missing', [])
    if (plan.data.episode !== undefined && plan.data.episode !== code && plan.data.episode !== episode) {
      return blocked('package_changed', tasks.map((_, index) => index + 1))
    }
    if (manifest !== undefined && !isProjection(manifest.data, manifest.bytes)) {
      return blocked('selection_changed', tasks.map((_, index) => index + 1))
    }
    const planSha = createHash('sha256').update(plan.bytes).digest('hex')
    const missing: number[] = [], changed: number[] = [], invalid: number[] = []
    sources = []
    for (const [index, task] of tasks.entries()) {
      const pack = index + 1
      const reviewPath = join(project, 'reviews', `ep${code}-p${String(pack).padStart(2, '0')}.json`)
      const review = (await metadata(project, root, reviewPath))?.data
      if (review?.status !== 'approved' || typeof review.video_path !== 'string' || !review.video_path.trim()) { missing.push(pack); continue }
      if (review.package_sha256 !== planSha) { changed.push(pack); continue }
      if ((review.episode !== undefined && review.episode !== code && review.episode !== episode)
        || (review.package !== undefined && review.package !== pack)) { invalid.push(pack); continue }
      const audio = typeof review.audio_path === 'string' && review.audio_path.trim() ? review.audio_path : review.video_path
      sources.push({ shot: pack, package: pack, video: review.video_path, audio,
        ...(typeof review.video_sha256 === 'string' ? { expectedVideoSha256: review.video_sha256 } : {}),
        ...(typeof review.audio_sha256 === 'string' ? { expectedAudioSha256: review.audio_sha256 } : {}) })
      const members = record(task) && Array.isArray(task.shots) ? new Set(task.shots) : new Set()
      lines.set(pack, rows.filter(row => members.has(row.shot) && VOICED.has(String(row.voice_type))
        && typeof row.text === 'string' && row.text.trim()).map(row => String(row.text)))
    }
    if (missing.length > 0) return blocked('selection_missing', missing)
    if (changed.length > 0) return blocked('package_changed', changed)
    if (invalid.length > 0) return blocked('selection_changed', invalid)
    const shots = sources.map(row => ({ shot: row.shot, package: row.package, video: row.video, audio: row.audio }))
    projection = `${JSON.stringify({ shots }, null, 2)}\n`
  }
  const issue = await checkSelectedFiles(project, root, sources, hash, plan === undefined)
  if (issue !== undefined) return blocked(issue.reason, issue.shots)

  const { fps } = await readProjectDelivery(project)
  let clock
  try { clock = await resolveShots(toolkit, project, sources, fps) }
  catch (error) {
    // Keep cumulative rounding on success. An isolated probe identifies bad sources without parsing renderer messages.
    const unreadable: number[] = []
    for (const source of sources) {
      try { await resolveShots(toolkit, project, [source], fps) }
      catch (failure) { void failure; unreadable.push(source.shot) }
    }
    if (unreadable.length === 0) throw error
    return blocked('media_unreadable', unreadable)
  }

  if (projection !== undefined && projection !== manifest?.bytes.toString('utf8')) {
    const current = await readOptional(manifestPath)
    if (current?.toString('utf8') !== manifest?.bytes.toString('utf8')) return blocked('selection_changed', sources.map(row => row.shot))
    await writeFileAtomic(manifestPath, projection, { mode: 0o600, dirMode: 0o700 })
  }
  const names = new Set<string>(await bibleNames(project))
  for (const row of rows) {
    if (typeof row.speaker === 'string' && row.speaker.trim()) names.add(row.speaker.trim())
    if (Array.isArray(row.characters)) for (const name of row.characters) if (typeof name === 'string' && name.trim()) names.add(name.trim())
  }
  return { kind: 'ok', episode, code, clock, names: [...names].sort(), files: localEpisodeFiles(project, code),
    shots: clock.map(shot => ({ shot: shot.source.shot, audio: shot.audio, lines: lines.get(shot.source.shot) ?? [],
      window: { clipInUs: 0, durationUs: shot.durationUs, speed: 1 } })) }
}

/**
 * Create the local-project source.
 * @param project - Absolute project root.
 * @param display - Project path as the model passed it, for the files pattern.
 * @param hash - Digest cache of the project root.
 * @param toolkit - Probe-memoizing media toolkit.
 * @returns The episode source for `source: "local"`.
 */
export function localSource(project: string, display: string, hash: HashCache, toolkit: MediaToolkit): EpisodeSource {
  return { kind: 'local', root: project, filesPattern: `${display.replace(/\/+$/u, '')}/editing/NN.srt`,
    resolve: async (episodes) => {
      const out: (ResolvedEpisode | BlockedEpisode)[] = []
      for (const episode of episodes) out.push(await resolveLocalEpisode(project, episode, hash, toolkit))
      return out
    } }
}
