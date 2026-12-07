/**
 * Read-only reconciliation of one episode's video cards against local download receipts.
 *
 * A local file belongs to a card only through its `jubian_media download resume=true`
 * receipt: the receipt's `source_sha256` must equal the SHA-256 of a verified source URL
 * of that card. File names are reported, never used to associate or count.
 */
import { createHash } from 'node:crypto'
import type { Dirent } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { basename, extname, isAbsolute, join, resolve } from 'node:path'
import { JubianError } from '@deepseek-ai/dsh-jubian'
import type { JubianClient } from '@deepseek-ai/dsh-jubian'
import { readDownloadReceipt, savedMediaMatches, type DownloadReceipt } from './media-download.ts'
import { defaultProjectInventoryLimits, productionRows } from './project-inventory.ts'
import { readVideoSources, type VideoSourceOptions } from './video-sources.ts'

/** Deployment bounds for one reconciliation; a reached bound leaves the result incomplete. */
export interface EpisodeDownloadOptions {
  /** Maximum cards of the episode whose sources are read. */
  cardLimit: number
  /** Maximum directory entries visited while looking for receipts. */
  scanEntryLimit: number
  /** Maximum folder depth below the download folder. */
  scanDepth: number
}

/**
 * Resolve the reconciliation bounds.
 * @param config - Optional deployment-owned bounds.
 * @returns Explicit bounds.
 * @throws {JubianError} `INVALID_ARGUMENT` when a bound is outside its supported range.
 */
export function resolveEpisodeDownloadOptions(config: {
  episodeDownloadCardLimit?: number
  episodeDownloadScanEntryLimit?: number
  episodeDownloadScanDepth?: number
} = {}): EpisodeDownloadOptions {
  const options = { cardLimit: config.episodeDownloadCardLimit ?? 100,
    scanEntryLimit: config.episodeDownloadScanEntryLimit ?? 5000, scanDepth: config.episodeDownloadScanDepth ?? 4 }
  const ranges: Record<keyof EpisodeDownloadOptions, [number, number]> = {
    cardLimit: [1, 500], scanEntryLimit: [1, 100000], scanDepth: [0, 16] }
  for (const [key, [low, high]] of Object.entries(ranges) as [keyof EpisodeDownloadOptions, [number, number]][]) {
    const value = options[key]
    if (!Number.isSafeInteger(value) || value < low || value > high) {
      throw new JubianError('INVALID_ARGUMENT', `episodeDownload ${key} must be an integer within ${String(low)}..${String(high)}`)
    }
  }
  return options
}

/** One receipt found under the download folder, with whether its file is unchanged. */
interface FoundReceipt {
  receipt_path: string
  path: string
  source_sha256: string
  file: 'verified' | 'changed'
}

/**
 * Which file of a verified result a receipt names: `current` is the result's file now, `earlier` is the file a later
 * upscale or subtitle erase of the same result replaced.
 */
export type EpisodeDownloadVersion = 'current' | 'earlier'

/** One local file of a card, with the verified result its receipt names. */
export interface EpisodeCardFile {
  path: string
  receipt_path: string
  file: 'verified' | 'changed'
  name_matches_card: boolean | null
  task_id: number
  subtask_id: number
  /** The original generation result the file descends from, when the provider names it. */
  first_result_id: number | null
  version: EpisodeDownloadVersion
}

/** What one card of the episode has locally. */
export interface EpisodeCardDownload {
  storyboard_id: number
  name: string | null
  /** downloaded: a verified local file; changed: only receipts whose file is gone or altered; not_downloaded: sources exist, no receipt;
   * no_source: a complete source query found none; unknown: incomplete source or receipt evidence. */
  status: 'downloaded' | 'changed' | 'not_downloaded' | 'no_source' | 'unknown'
  /** Whether a verified local file is the current file of one of the card's results. */
  current_downloaded: boolean
  sources: { task_id: number; subtask_id: number; first_result_id: number | null; downloaded: boolean; current_downloaded: boolean }[]
  sources_complete: boolean
  files: EpisodeCardFile[]
}

const RECEIPT = /\.jubian-video-[0-9a-f]{16}\.json$/u

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

/** Lower-case, drop separators and leading zeros of every number, so `EP01-P04` and `ep1_p4` compare equal. */
function nameKey(text: string): string {
  return text.toLowerCase().replace(/[\s_\-－—·.]+/gu, '').replace(/\d+/gu, digits => String(Number(digits)))
}

async function findReceipts(root: string, options: EpisodeDownloadOptions, signal?: AbortSignal):
Promise<{ receipts: FoundReceipt[]; complete: boolean; invalid: string[] }> {
  const receipts: FoundReceipt[] = [], invalid: string[] = []
  let visited = 0, complete = true
  const walk = async (folder: string, depth: number): Promise<void> => {
    signal?.throwIfAborted()
    let entries: Dirent[]
    try { entries = await readdir(folder, { withFileTypes: true }) }
    catch (error) {
      if (depth === 0) throw new JubianError('INVALID_ARGUMENT', `download_dir cannot be read: ${(error as NodeJS.ErrnoException).code ?? 'error'}`)
      complete = false
      return
    }
    for (const entry of entries) {
      if (++visited > options.scanEntryLimit) { complete = false; return }
      const path = join(folder, entry.name)
      // Links are not followed: a receipt is read where it was written.
      if (entry.isDirectory()) {
        if (depth < options.scanDepth) await walk(path, depth + 1)
        else complete = false
        continue
      }
      if (!entry.isFile() || !RECEIPT.test(entry.name)) continue
      const receipt: DownloadReceipt | undefined = await readDownloadReceipt(path)
      if (receipt?.kind !== 'video') { invalid.push(path); continue }
      receipts.push({ receipt_path: path, path: receipt.path, source_sha256: receipt.source_sha256,
        file: await savedMediaMatches(receipt, signal) ? 'verified' : 'changed' })
    }
  }
  await walk(root, 0)
  return { receipts, complete, invalid }
}

/**
 * Reconcile one episode's cards with the local download receipts under a folder.
 * @param client - Authenticated Jubian transport; only reads are sent.
 * @param args - Project, remote episode ID and absolute download folder.
 * @param sourceOptions - Bounds for each card's source query.
 * @param options - Bounds for the card count and the folder scan.
 * @param signal - Caller cancellation.
 * @returns Per-card local state, receipts no card of the episode claims, name mismatches and coverage.
 * @throws {JubianError} `INVALID_ARGUMENT` for a missing or relative folder or invalid identities.
 */
export async function reconcileEpisodeDownloads(client: JubianClient,
  args: { script_id: number; episode_id: number; download_dir: string },
  sourceOptions: VideoSourceOptions, options: EpisodeDownloadOptions, signal?: AbortSignal): Promise<Record<string, unknown>> {
  for (const id of [args.script_id, args.episode_id]) {
    if (!Number.isSafeInteger(id) || id < 1) throw new JubianError('INVALID_ARGUMENT', 'script_id and episode_id must be positive integers')
  }
  if (!isAbsolute(args.download_dir)) throw new JubianError('INVALID_ARGUMENT', 'download_dir must be an absolute local folder')
  const root = resolve(args.download_dir)
  const rows = await productionRows(client, args.script_id, 'storyboard',
    defaultProjectInventoryLimits.pageSize, defaultProjectInventoryLimits.pageLimit, signal)
  const episodeCards = rows.filter(row => Number(row.episodeId) === args.episode_id)
  const unassigned = rows.filter(row => row.episodeId === null || row.episodeId === undefined).length
  const cards = episodeCards.slice(0, options.cardLimit)
  const scan = await findReceipts(root, options, signal)
  const bySource = new Map<string, FoundReceipt[]>()
  for (const receipt of scan.receipts) bySource.set(receipt.source_sha256, [...bySource.get(receipt.source_sha256) ?? [], receipt])
  const claimed = new Set<string>()
  const results: EpisodeCardDownload[] = []
  for (const row of cards) {
    const storyboardId = Number(row.id)
    const name = typeof row.storyboardName === 'string' && row.storyboardName.trim() !== '' ? row.storyboardName : null
    const found = await readVideoSources(client, { script_id: args.script_id, storyboard_id: storyboardId }, sourceOptions, signal)
    const seen = new Set<string>()
    const sources: EpisodeCardDownload['sources'] = []
    const files: EpisodeCardDownload['files'] = []
    for (const source of found.sources) {
      const pair = `${String(source.task_id)}:${String(source.subtask_id)}`
      if (seen.has(pair)) continue
      seen.add(pair)
      // The current file comes first, so a receipt for a URL that is both is current.
      const urls: Array<[string, EpisodeDownloadVersion]> = [[source.video_url, 'current'],
        ...source.base_video_url === null || source.base_video_url === source.video_url ? []
          : [[source.base_video_url, 'earlier'] as [string, EpisodeDownloadVersion]]]
      const matches = urls.flatMap(([url, version]) => (bySource.get(sha256(url)) ?? []).map(match => ({ match, version })))
      for (const { match, version } of matches) {
        if (claimed.has(match.receipt_path)) continue
        claimed.add(match.receipt_path)
        const stem = basename(match.path, extname(match.path))
        files.push({ path: match.path, receipt_path: match.receipt_path, file: match.file,
          name_matches_card: name === null ? null : nameKey(stem).includes(nameKey(name)),
          task_id: source.task_id, subtask_id: source.subtask_id, first_result_id: source.first_result_id, version })
      }
      const verified = matches.filter(({ match }) => match.file === 'verified')
      sources.push({ task_id: source.task_id, subtask_id: source.subtask_id, first_result_id: source.first_result_id,
        downloaded: verified.length > 0, current_downloaded: verified.some(({ version }) => version === 'current') })
    }
    const status: EpisodeCardDownload['status'] = files.some(file => file.file === 'verified') ? 'downloaded'
      : !found.complete || (!scan.complete && sources.length > 0) ? 'unknown'
        : files.length > 0 ? 'changed'
          : sources.length > 0 ? 'not_downloaded'
            : found.status === 'none_found' ? 'no_source' : 'unknown'
    results.push({ storyboard_id: storyboardId, name, status,
      current_downloaded: files.some(file => file.file === 'verified' && file.version === 'current'),
      sources, sources_complete: found.complete, files })
  }
  const count = (status: EpisodeCardDownload['status']) => results.filter(card => card.status === status).map(card => card.storyboard_id)
  const earlierOnly = results.filter(card => card.status === 'downloaded' && !card.current_downloaded).map(card => card.storyboard_id)
  const unmatched = scan.receipts.filter(receipt => !claimed.has(receipt.receipt_path))
    .map(receipt => ({ path: receipt.path, receipt_path: receipt.receipt_path, file: receipt.file }))
  const nameMismatches = results.flatMap(card => card.files.filter(file => file.name_matches_card === false)
    .map(file => ({ storyboard_id: card.storyboard_id, card_name: card.name, path: file.path, resolution: 'associated_by_receipt' })))
  const complete = scan.complete && cards.length === episodeCards.length && results.every(card => card.sources_complete)
  return {
    script_id: args.script_id, episode_id: args.episode_id, download_dir: root,
    summary: { cards: episodeCards.length, cards_checked: results.length,
      downloaded: count('downloaded').length,
      verified_files: results.reduce((total, card) => total + card.files.filter(file => file.file === 'verified').length, 0),
      earlier_only: earlierOnly,
      not_downloaded: count('not_downloaded'), changed: count('changed'), no_source: count('no_source'), unknown: count('unknown'),
      unmatched_receipts: unmatched.length, name_mismatches: nameMismatches.length, unassigned_project_cards: unassigned },
    complete,
    cards: results,
    unmatched_receipts: unmatched,
    name_mismatches: nameMismatches,
    invalid_receipts: scan.invalid,
    coverage: { receipt_scan: scan.complete ? 'complete' : 'bounded', cards_bounded: cards.length < episodeCards.length },
    next: '只读对账：文件归属只按下载回执的 source_sha256 与原卡已核实来源核对，文件名不参与计数；name_mismatches 只列出名字对不上、但已按回执归到该卡的文件，不自动改名。'
      + '每个文件带它对应的 task_id、subtask_id 和 first_result_id（原始生成结果）；version=current 是这条结果现在的文件，earlier 是后来转高清或去字幕替换掉的旧文件。'
      + 'earlier_only 列出只下到旧文件的卡，要用现在的文件就按原 task_id、subtask_id 的 video_url 补下载。version 不代表卡上选用了哪一条结果，一张卡有多条成功结果时由人核对。'
      + 'not_downloaded 的卡可用 jubian_media download resume=true 补下载；changed 表示本地文件丢失或被改过，补下载会另存候选。'
      + 'unknown 或 complete=false 时不能判定缺片；no_source 只表示本次完整查询没找到成功来源，不证明从未生成。unmatched_receipts 可能属于其他集或已不在来源里的结果，按需核对。'
      + '对账不提交生成、不重试、不收费。',
  }
}
