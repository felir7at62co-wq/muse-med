/**
 * Advisory check of a video prompt's asset mentions against the project's local asset manifest.
 *
 * It reminds, never blocks: a registered character or scene named in the prompt text without an
 * `@[name](key)` mention usually means its reference image is missing from the package, and a
 * mentioned scene registered only for other episodes usually means the wrong scene was attached.
 *
 * @module @deepseek-ai/dsh-tool-jubian/asset-reference-review
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isSeriesAssetEpisode, manifestAssetCategory, normalizedEpisode } from './naming.ts'

/** One manifest entry named in the prompt but not mentioned. */
export interface UnmentionedAsset {
  /** Manifest display name. */
  readonly name: string
  /** Manifest type such as `character` or `scene`. */
  readonly type: string
  /** The text actually found in the prompt. */
  readonly found: string
}

/** One mentioned manifest entry registered only for other episodes. */
export interface OffEpisodeAsset {
  /** Mentioned name. */
  readonly name: string
  /** Manifest type. */
  readonly type: string
  /** Episodes the manifest registers it for. */
  readonly episodes: readonly (number | string)[]
}

/** Result attached to `prepare_video`. */
export interface AssetReferenceReview {
  /** `review` when something should be checked, `ok` otherwise, `manifest_unavailable` without a readable manifest. */
  readonly status: 'ok' | 'review' | 'manifest_unavailable'
  /** Registered assets named in the prompt text but not mentioned. */
  readonly unmentioned: readonly UnmentionedAsset[]
  /** Mentioned scenes registered only for other episodes. */
  readonly off_episode: readonly OffEpisodeAsset[]
  /** What to do with the result. */
  readonly message: string
}

interface Entry {
  readonly group: string
  readonly name: string
  readonly type: string
  readonly names: readonly string[]
  /** Registered episodes; empty means every episode. */
  readonly episodes: readonly (number | string)[]
}

const MENTION = /@\[([^\]]+)\]\(([^()\s]+)\)/gu
/** Ignore one-character names: they match ordinary words far too often. */
const MIN_NAME_LENGTH = 2

function baseName(name: string): string {
  return name.replace(/\s*[（(][^（）()]*[）)]\s*$/u, '').trim()
}

function entries(document: unknown): Entry[] | undefined {
  if (document === null || typeof document !== 'object') return undefined
  const { items, assets } = document as Record<string, unknown>
  const rows = Array.isArray(items) ? items : assets
  if (!Array.isArray(rows)) return undefined
  return rows.flatMap((item): Entry[] => {
    if (item === null || typeof item !== 'object') return []
    const row = item as Record<string, unknown>
    if (typeof row.name !== 'string' || (typeof row.type !== 'string' && typeof row.type !== 'number')) return []
    const type = String(row.type)
    const aliases = Array.isArray(row.aliases) ? row.aliases.filter((alias): alias is string => typeof alias === 'string') : []
    const names = [...new Set([row.name, baseName(row.name), ...aliases].map(name => name.trim())
      .filter(name => name.length >= MIN_NAME_LENGTH))]
    const episodes = Array.isArray(row.episodes)
      ? row.episodes.filter((episode): episode is number | string => typeof episode === 'number' || typeof episode === 'string')
      : []
    const group = typeof row.character_id === 'string' && row.character_id !== '' ? `character:${row.character_id}` : `${manifestAssetCategory(type) ?? type}:${baseName(row.name)}`
    return names.length === 0 ? [] : [{ group, name: row.name, type, names, episodes }]
  })
}

function appliesTo(entry: Entry, episode: number | null | undefined): boolean {
  return episode === null || episode === undefined || entry.episodes.length === 0
    || entry.episodes.some((value) => {
      if (isSeriesAssetEpisode(value)) return true
      if (typeof value === 'number') return value === episode
      const normalized = normalizedEpisode(value)
      return normalized !== null && Number(normalized) === episode
    })
}

/**
 * Review one prompt against `<project>/assets_manifest.json`.
 * @param projectRoot - Validated project root.
 * @param prompt - Saved card prompt.
 * @param readEpisode - Reads the card episode number; null, absent or a malformed episode disables the episode check.
 * @returns Advisory findings; never throws for a missing or malformed manifest or episode.
 */
export async function reviewAssetReferences(projectRoot: string, prompt: string,
  readEpisode: () => number | null | undefined): Promise<AssetReferenceReview> {
  let episode: number | null | undefined
  try { episode = readEpisode() }
  catch { episode = null }
  let rows: Entry[] | undefined
  try { rows = entries(JSON.parse((await readFile(join(projectRoot, 'assets_manifest.json'), 'utf8')).replace(/^﻿/u, ''))) }
  catch { rows = undefined }
  return reviewEntries(rows, prompt, episode)
}

/**
 * Count advisory findings without disclosing prompt text, manifest fields or material keys.
 * Numbered media tags such as `@[图片1]` cannot establish a named reference from the prompt alone.
 * @param document - Parsed project manifest. An unreadable manifest disables both checks.
 * @param prompt - Saved card prompt with any `@[name](key)` references.
 * @param episodeNumber - Verified one-based episode number. Omit it when only an episode ID is known.
 * @returns Counts and status only. Missing or invalid episode numbers disable scene scope checks.
 */
export function officialAssetReview(document: unknown, prompt: string, episodeNumber?: number): {
  status: AssetReferenceReview['status']
  unmentionedCount: number
  offEpisodeCount: number
  episodeChecked: boolean
} {
  const episode = episodeNumber !== undefined && Number.isSafeInteger(episodeNumber) && episodeNumber > 0
    ? episodeNumber : undefined
  const review = reviewEntries(entries(document), prompt, episode)
  return {
    status: review.status,
    unmentionedCount: review.unmentioned.length,
    offEpisodeCount: review.off_episode.length,
    episodeChecked: episode !== undefined && review.status !== 'manifest_unavailable',
  }
}

function reviewEntries(rows: readonly Entry[] | undefined, prompt: string,
  episode: number | null | undefined): AssetReferenceReview {
  if (rows === undefined) {
    return { status: 'manifest_unavailable', unmentioned: [], off_episode: [],
      message: '未读到项目 assets_manifest.json，无法提醒漏 @ 或错 @ 的资产；请按自检清单人工核对。' }
  }
  const mentioned = [...prompt.matchAll(MENTION)].map(match => String(match[1]).trim())
  const text = prompt.replace(MENTION, ' ')
  const mentionedGroups = new Set(rows.filter(row => row.names.some(name => mentioned.includes(name))).map(row => row.group))
  const unmentioned: UnmentionedAsset[] = []
  const reported = new Set<string>()
  for (const row of rows) {
    if (reported.has(row.group) || mentionedGroups.has(row.group) || !appliesTo(row, episode)) continue
    const found = row.names.find(name => text.includes(name))
    if (found === undefined) continue
    reported.add(row.group)
    unmentioned.push({ name: row.name, type: row.type, found })
  }
  const offEpisode: OffEpisodeAsset[] = []
  for (const name of new Set(mentioned)) {
    const matches = rows.filter(row => manifestAssetCategory(row.type) === '场景' && row.names.includes(name))
    if (matches.length > 0 && !matches.some(row => appliesTo(row, episode))) {
      const [first] = matches as [Entry]
      offEpisode.push({ name, type: first.type, episodes: first.episodes })
    }
  }
  const episodeNote = episode === undefined || episode === null ? '缺少卡片集号，请人工核对场景适用集数。' : ''
  if (unmentioned.length === 0 && offEpisode.length === 0) {
    return { status: 'ok', unmentioned, off_episode: offEpisode, message: episodeNote === ''
      ? '正文提到的已登记资产均已 @，@ 的场景属于本集。' : `正文提到的已登记资产均已 @。${episodeNote}` }
  }
  return { status: 'review', unmentioned, off_episode: offEpisode,
    message: '提醒（不拦截）：unmentioned 是正文提到但没有 @ 的已登记资产，生成时会缺参考图；off_episode 是 @ 了但只登记在其他集的场景。'
      + '提交前逐项核对：确需参考图就补 @ 并 select_assets 回读，场景用错就换成本集场景；确认无误的记入本集待核说明。' + episodeNote }
}
