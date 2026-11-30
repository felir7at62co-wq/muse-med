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
import { JubianError } from '@deepseek-ai/dsh-jubian'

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
  if (document === null || typeof document !== 'object' || !Array.isArray((document as { items?: unknown }).items)) return undefined
  return ((document as { items: unknown[] }).items).flatMap((item): Entry[] => {
    if (item === null || typeof item !== 'object') return []
    const row = item as Record<string, unknown>
    if (typeof row.name !== 'string' || typeof row.type !== 'string') return []
    const aliases = Array.isArray(row.aliases) ? row.aliases.filter((alias): alias is string => typeof alias === 'string') : []
    const names = [...new Set([row.name, baseName(row.name), ...aliases].map(name => name.trim())
      .filter(name => name.length >= MIN_NAME_LENGTH))]
    const episodes = Array.isArray(row.episodes)
      ? row.episodes.filter((episode): episode is number | string => typeof episode === 'number' || typeof episode === 'string')
      : []
    const group = typeof row.character_id === 'string' && row.character_id !== '' ? `character:${row.character_id}` : `${row.type}:${baseName(row.name)}`
    return names.length === 0 ? [] : [{ group, name: row.name, type: row.type, names, episodes }]
  })
}

function appliesTo(entry: Entry, episode: number | null | undefined): boolean {
  return episode === null || episode === undefined || entry.episodes.length === 0
    || entry.episodes.includes('all') || entry.episodes.includes(episode)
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
    const matches = rows.filter(row => row.type === 'scene' && row.names.includes(name))
    if (matches.length > 0 && !matches.some(row => appliesTo(row, episode))) {
      const [first] = matches as [Entry]
      offEpisode.push({ name, type: first.type, episodes: first.episodes })
    }
  }
  if (unmentioned.length === 0 && offEpisode.length === 0) {
    return { status: 'ok', unmentioned, off_episode: offEpisode, message: '正文提到的已登记资产均已 @，@ 的场景属于本集。' }
  }
  return { status: 'review', unmentioned, off_episode: offEpisode,
    message: '提醒（不拦截）：unmentioned 是正文提到但没有 @ 的已登记资产，生成时会缺参考图；off_episode 是 @ 了但只登记在其他集的场景。'
      + '提交前逐项核对：确需参考图就补 @ 并 select_assets 回读，场景用错就换成本集场景；确认无误的记入本集待核说明。' }
}

/** Project-relative file where unattended or attended runs explain each reminder they keep. */
export const ASSET_REFERENCE_NOTES = 'video_tasks/asset-reference-notes.json'

/** Shortest accepted explanation; a placeholder such as "ok" is not a reason. */
const MIN_REASON_LENGTH = 4

async function readNotes(projectRoot: string): Promise<Record<string, unknown>> {
  try {
    const parsed: unknown = JSON.parse((await readFile(join(projectRoot, ASSET_REFERENCE_NOTES), 'utf8')).replace(/^\uFEFF/u, ''))
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}
  } catch { return {} }
}

/**
 * Refuse a paid submission while a reminder is neither fixed nor explained, so it cannot be skipped silently.
 * Fixing the prompt clears the reminder; otherwise each finding needs a written reason kept for the episode review.
 * @param projectRoot - Validated project root.
 * @param storyboardId - Card being submitted.
 * @param prompt - Live saved prompt.
 * @param readEpisode - Reads the card episode number.
 * @throws {JubianError} `INVALID_ARGUMENT` before any paid request when a finding lacks a reason.
 */
export async function assertAssetReferencesSettled(projectRoot: string, storyboardId: number, prompt: string,
  readEpisode: () => number | null | undefined): Promise<void> {
  const review = await reviewAssetReferences(projectRoot, prompt, readEpisode)
  if (review.status !== 'review') return
  const card = (await readNotes(projectRoot))[String(storyboardId)]
  const reasons = typeof card === 'object' && card !== null ? card as Record<string, unknown> : {}
  const missing = [...review.unmentioned, ...review.off_episode].map(item => item.name).filter((name) => {
    const reason = reasons[name]
    return typeof reason !== 'string' || reason.trim().length < MIN_REASON_LENGTH
  })
  if (missing.length === 0) return
  const example = JSON.stringify({ [String(storyboardId)]: { [missing[0] as string]: '仅为台词提及，不出镜，不需要参考图' } })
  throw new JubianError('INVALID_ARGUMENT', `ASSET_REFERENCE_UNSETTLED: 分镜 ${String(storyboardId)} 有未处理的资产提醒：${missing.join('、')}。`
    + '没有发送 PUT，没有收费。二选一：补 @ 并 select_assets 回读后重新 prepare_video；'
    + `或在项目的 ${ASSET_REFERENCE_NOTES} 中按分镜 ID 为每项写明理由，例如 ${example}。理由会保留，供人工逐集复核。`)
}
