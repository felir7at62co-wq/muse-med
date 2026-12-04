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
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { JubianError } from '@deepseek-ai/dsh-jubian'
import { assetCoversEpisode, type NativeOrderedAsset } from '@deepseek-ai/dsh-jubian-api'

interface CardEvidence {
  readonly scriptId: number
  readonly assetSummary: { orderedAssets: readonly Pick<NativeOrderedAsset, 'materialKey' | 'materialAssetId'>[] }
}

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
  /** Confirmed wrong parent on the live card when another confirmed parent matches this episode. */
  readonly bound_asset_id?: number
  /** Verified parents to inspect with the project's selection preview before rebinding. */
  readonly candidate_asset_ids?: readonly number[]
}

/** Result attached to `prepare_video`. */
export interface AssetReferenceReview {
  /** `review` when something should be checked, `ok` otherwise, `manifest_unavailable` without a readable manifest. */
  readonly status: 'ok' | 'review' | 'manifest_unavailable' | 'project_mismatch'
  /** Registered assets named in the prompt text but not mentioned. */
  readonly unmentioned: readonly UnmentionedAsset[]
  /** Mentioned scenes registered only for other episodes. */
  readonly off_episode: readonly OffEpisodeAsset[]
  /** What to do with the result. */
  readonly message: string
}

interface Entry {
  readonly confirmedParent?: number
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

function entries(document: unknown, evidence?: CardEvidence): Entry[] | 'project_mismatch' | undefined {
  if (document === null || typeof document !== 'object' || !Array.isArray((document as { items?: unknown }).items)) return undefined
  const identity = document as Record<string, unknown>
  const projects = [identity.script_id, identity.jubian_script_id].filter(id => id !== undefined)
  // Never use another project's manifest for asset decisions. Older manifests without
  // a project identity still supply name reminders, but cannot establish parent IDs.
  if (evidence && projects.some(id => id !== evidence.scriptId)) return 'project_mismatch'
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
    const confirmed = evidence && projects.length > 0 && row.official === true && row.asset_confirmation === 'verified'
      && row.review === 'approved' && typeof row.jubian_asset_id === 'number' && Number.isSafeInteger(row.jubian_asset_id)
      && row.jubian_asset_id > 0 ? row.jubian_asset_id : undefined
    return names.length === 0 ? [] : [{ group, name: row.name, type: row.type, names, episodes,
      ...(confirmed === undefined ? {} : { confirmedParent: confirmed }) }]
  })
}

function appliesTo(entry: Entry, episode: number | null | undefined): boolean {
  return episode === null || episode === undefined || entry.episodes.length === 0
    || assetCoversEpisode(entry.episodes, episode)
}

/**
 * Review one prompt against `<project>/assets_manifest.json`.
 * @param projectRoot - Validated project root.
 * @param prompt - Saved card prompt.
 * @param readEpisode - Reads the card episode number; null, absent or a malformed episode disables the episode check.
 * @param evidence - Current project's live card and its selected parent IDs.
 * @returns Advisory findings; never throws for a missing or malformed manifest or episode.
 */
export async function reviewAssetReferences(projectRoot: string, prompt: string,
  readEpisode: () => number | null | undefined, evidence?: CardEvidence): Promise<AssetReferenceReview> {
  let episode: number | null | undefined
  try { episode = readEpisode() }
  catch { episode = null }
  let rows: ReturnType<typeof entries>
  try { rows = entries(JSON.parse((await readFile(join(projectRoot, 'assets_manifest.json'), 'utf8')).replace(/^﻿/u, '')), evidence) }
  catch { rows = undefined }
  if (rows === 'project_mismatch') {
    return { status: 'project_mismatch', unmentioned: [], off_episode: [],
      message: '项目清单声明的剧变项目 ID 与当前卡不一致。用 drama_assets method=reconcile 核对项目目录和清单，再重新预览本卡。' }
  }
  if (rows === undefined) {
    return { status: 'manifest_unavailable', unmentioned: [], off_episode: [],
      message: '未读到项目 assets_manifest.json，无法提醒漏 @ 或错 @ 的资产；请按自检清单人工核对。' }
  }
  const mentions = [...prompt.matchAll(MENTION)]
  const mentioned = mentions.map(match => String(match[1]).trim())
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
      continue
    }
    const candidates = matches.flatMap(row => row.confirmedParent !== undefined && appliesTo(row, episode) ? [row.confirmedParent] : [])
    if (!evidence || !candidates.length) continue
    const keys = new Set(mentions.filter(match => String(match[1]).trim() === name).map(match => match[2]))
    for (const selected of evidence.assetSummary.orderedAssets.filter(asset => keys.has(asset.materialKey))) {
      const bound = matches.filter(row => row.confirmedParent === selected.materialAssetId)
      if (bound.length && !bound.some(row => appliesTo(row, episode))) {
        offEpisode.push({ name, type: 'scene', episodes: bound.flatMap(row => row.episodes),
          bound_asset_id: selected.materialAssetId, candidate_asset_ids: [...new Set(candidates)] })
      }
    }
  }
  if (unmentioned.length === 0 && offEpisode.length === 0) {
    return { status: 'ok', unmentioned, off_episode: offEpisode, message: '正文提到的已登记资产均已 @，@ 的场景属于本集。' }
  }
  return { status: 'review', unmentioned, off_episode: offEpisode,
    message: '提醒（不拦截）：unmentioned 是正文提到但没有 @ 的已登记资产，生成时会缺参考图；off_episode 是 @ 了但只登记在其他集的场景。'
      + '看到 bound_asset_id 时按当前项目回读 candidate_asset_ids，并用 select_assets 纠正后重新预览。'
      + '其余项由 Agent 按分镜核查，补 @ 或记下本镜无需参考的依据。有歧义只暂挂该卡，继续已核实的独立镜头。' }
}

/** Project-relative file where unattended or attended runs explain each reminder they keep. */
export const ASSET_REFERENCE_NOTES = 'video_tasks/asset-reference-notes.json'

/** Shortest accepted explanation; a placeholder such as "ok" is not a reason. */
const MIN_REASON_LENGTH = 4

function noteRecord(value: unknown): Record<string, unknown> {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>
  throw new TypeError('Expected an asset note object')
}

async function readNoteFile(path: string): Promise<Record<string, unknown>> {
  try {
    const parsed: unknown = JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/u, ''))
    return noteRecord(parsed)
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return {}
    throw error
  }
}

async function readNotes(projectRoot: string): Promise<Record<string, unknown>> {
  try {
    return await readNoteFile(join(projectRoot, ASSET_REFERENCE_NOTES))
  } catch { return {} }
}

/**
 * Resolve one review finding without rewriting unrelated entries.
 * @param projectRoot - Existing project owning the validated preview under video_tasks.
 * @param storyboardId - Card ID from that preview.
 * @param assetName - Exact asset name in the review.
 * @param reason - Project-specific explanation from the shot script.
 * @param review - The verified preview's asset findings.
 * @param signal - Cancellation while waiting for the notes file lock.
 * @returns Whether a changed reason was saved.
 */
export async function recordAssetReferenceNote(projectRoot: string, storyboardId: number, assetName: string, reason: string,
  review: AssetReferenceReview, signal?: AbortSignal): Promise<boolean> {
  if (reason.trim().length < MIN_REASON_LENGTH) {
    throw new JubianError('INVALID_ARGUMENT', '请按实际分镜填写这项资产提醒的具体理由。')
  }
  const matchesReview = review.unmentioned.some(item => item.name === assetName)
    || review.off_episode.some(item => item.name === assetName && item.bound_asset_id === undefined)
  if (review.status !== 'review' || !matchesReview
    || review.off_episode.some(item => item.name === assetName && item.bound_asset_id !== undefined)) {
    throw new JubianError('INVALID_ARGUMENT', '该资产不是这份预览中可记录理由的提醒。已确认错绑的场景需要重新选择资产。')
  }
  const path = join(projectRoot, ASSET_REFERENCE_NOTES)
  return await withFileLock(path, async () => {
    let notes: Record<string, unknown>, card: Record<string, unknown>
    try {
      notes = await readNoteFile(path)
      card = Object.hasOwn(notes, storyboardId) ? noteRecord(notes[storyboardId]) : {}
    } catch {
      throw new JubianError('CONTRACT_CHANGED', `无法读入原 ${ASSET_REFERENCE_NOTES} 或这张分镜的已有备注，原文件未改动。`)
    }
    const next = reason.trim()
    if (card[assetName] === next) return false
    await writeFileAtomic(path, `${JSON.stringify({ ...notes, [storyboardId]: { ...card, [assetName]: next } }, null, 2)}\n`, { mode: 0o600 })
    return true
  }, signal === undefined ? undefined : { signal })
}

/**
 * Refuse a paid submission while a reminder is neither fixed nor explained, so it cannot be skipped silently.
 * Fixing the prompt clears the reminder; otherwise each finding needs a written reason kept for the episode review.
 * @param projectRoot - Validated project root.
 * @param storyboardId - Card being submitted.
 * @param prompt - Live saved prompt.
 * @param readEpisode - Reads the card episode number.
 * @param evidence - Current project's live card and its selected parent IDs.
 * @throws {JubianError} `INVALID_ARGUMENT` before any paid request when a finding lacks a reason.
 */
export async function assertAssetReferencesSettled(projectRoot: string, storyboardId: number, prompt: string,
  readEpisode: () => number | null | undefined, evidence?: CardEvidence): Promise<void> {
  const review = await reviewAssetReferences(projectRoot, prompt, readEpisode, evidence)
  if (review.status === 'project_mismatch') throw new JubianError('CONTRACT_CHANGED', review.message)
  if (review.status !== 'review') return
  const conflicts = review.off_episode.filter(item => item.bound_asset_id !== undefined)
  if (conflicts.length) {
    throw new JubianError('INVALID_ARGUMENT', `ASSET_REFERENCE_ID_CONFLICT: 分镜 ${storyboardId} 已绑定同名他集场景。`
      + `当前父资产与本集候选：${JSON.stringify(conflicts)}。按项目和 ID 回读，核实后 select_assets 并重新 prepare_video。`
      + '有多个候选时仅暂挂本卡，继续其他独立镜头。没有发送 PUT 或收费。')
  }
  const card = (await readNotes(projectRoot))[String(storyboardId)]
  const reasons = typeof card === 'object' && card !== null ? card as Record<string, unknown> : {}
  const missing = [...review.unmentioned, ...review.off_episode].map(item => item.name).filter((name) => {
    const reason = reasons[name]
    return typeof reason !== 'string' || reason.trim().length < MIN_REASON_LENGTH
  })
  if (missing.length === 0) return
  throw new JubianError('INVALID_ARGUMENT', `ASSET_REFERENCE_UNSETTLED: 分镜 ${String(storyboardId)} 有未处理的资产提醒：${missing.join('、')}。`
    + '没有发送 PUT，没有收费。二选一：补 @ 并 select_assets 回读后重新 prepare_video；'
    + '或按分镜核实后，用 jubian_storyboard 的 record_asset_note 逐项传原 preview_path、原 idempotency_key、资产全名 asset_name 和具体 reason。'
    + `这会只写对应条目到 ${ASSET_REFERENCE_NOTES}。请勿直接重写整个文件。`)
}
