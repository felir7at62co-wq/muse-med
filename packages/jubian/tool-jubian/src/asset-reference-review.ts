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
  readonly officialParent?: number
  readonly confirmedParent?: number
  readonly group: string
  readonly name: string
  readonly type: string
  readonly names: readonly string[]
  /** Registered episodes; empty means every episode. */
  readonly episodes: readonly (number | string)[]
}

const MENTION = /@\[([^\]]+)\]\(([^()\s]+)\)/gu
const QUALIFIED_LABEL = /^全剧｜(角色|场景|道具)｜([^｜]+)$/u
const QUALIFIED_TYPES = new Map([['角色', 'character'], ['场景', 'scene'], ['道具', 'prop']])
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
    const officialParent = evidence && projects.length > 0 && row.official === true
      && typeof row.jubian_asset_id === 'number' && Number.isSafeInteger(row.jubian_asset_id)
      && row.jubian_asset_id > 0 ? row.jubian_asset_id : undefined
    const confirmed = row.asset_confirmation === 'verified' && row.review === 'approved' ? officialParent : undefined
    return names.length === 0 ? [] : [{ group, name: row.name, type: row.type, names, episodes,
      ...(officialParent === undefined ? {} : { officialParent }),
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
  const sceneNumbers = new Set(Array.from(text.normalize('NFKC').matchAll(
    /(?:场景|布景|场地)\s*(?:编号|号|#|:)?\s*(\d+)(?![\d.]|秒|帧)|(?<![\d.])(\d+)\s*号(?:场景|布景|场地)/gu,
  ), match => match[1] ?? match[2]))
  const mentionedGroups = new Set(rows.filter(row => row.names.some(name => mentioned.includes(name))).map(row => row.group))
  const selectedParents = new Map(evidence?.assetSummary.orderedAssets.map(asset => [asset.materialKey, asset.materialAssetId]))
  const qualifiedScenes = new Map<string, Entry[]>()
  for (const mention of mentions) {
    const label = String(mention[1]).trim()
    const qualified = QUALIFIED_LABEL.exec(label)
    const parent = selectedParents.get(String(mention[2]))
    if (!qualified || parent === undefined) continue
    const type = QUALIFIED_TYPES.get(String(qualified[1]))
    const name = String(qualified[2]).trim()
    const registered = rows.filter(row => row.type === type && row.names.includes(name))
    const bound = registered.filter(row => row.officialParent === parent)
    if (!bound.length) continue
    for (const row of bound) mentionedGroups.add(row.group)
    if (type === 'scene') qualifiedScenes.set(label, registered)
  }
  const unmentioned: UnmentionedAsset[] = []
  const reported = new Set<string>()
  for (const row of rows) {
    if (reported.has(row.group) || mentionedGroups.has(row.group) || !appliesTo(row, episode)) continue
    const found = row.names.find(name => row.type === 'scene' && /^\d+$/u.test(name.normalize('NFKC'))
      ? sceneNumbers.has(name.normalize('NFKC')) : text.includes(name))
    if (found === undefined) continue
    reported.add(row.group)
    unmentioned.push({ name: row.name, type: row.type, found })
  }
  const offEpisode: OffEpisodeAsset[] = []
  for (const name of new Set(mentioned)) {
    const matches = qualifiedScenes.get(name) ?? rows.filter(row => row.type === 'scene' && row.names.includes(name))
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
  const example = JSON.stringify({ [String(storyboardId)]: { [missing[0] as string]: '仅为台词提及，不出镜，不需要参考图' } })
  throw new JubianError('INVALID_ARGUMENT', `ASSET_REFERENCE_UNSETTLED: 分镜 ${String(storyboardId)} 有未处理的资产提醒：${missing.join('、')}。`
    + '没有发送 PUT，没有收费。二选一：补 @ 并 select_assets 回读后重新 prepare_video；'
    + `或在项目的 ${ASSET_REFERENCE_NOTES} 中按分镜 ID 为每项写明理由，例如 ${example}。理由会保留，供人工逐集复核。`)
}
