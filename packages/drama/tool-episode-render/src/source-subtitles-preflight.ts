/** Preflight duplicate dialogue from native local OCR and the episode's own subtitle clock. */
import { createHash, randomUUID } from 'node:crypto'
import { open, realpath } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { HarnessError, ToolCallId } from '@deepseek-ai/dsh-llm'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { ToolExecutionPipeline } from '@deepseek-ai/dsh-tools/pipeline'
import { z } from 'zod'
import { fileSha256 } from './cache.ts'
import type { IssuedReceiptLedger } from './issued-receipts.ts'
import { shotFileName, type EpisodePaths } from './paths.ts'
import { parseShotManifest } from './prepare.ts'
import type { SubtitleCue, Timeline } from './types.ts'

const CADENCE = 0.5
const MAX_RANGES = 8
const MAX_EVIDENCE_BYTES = 16 * 1024 * 1024
const RECEIPT_KIND = 'source_subtitle_ocr_v1'
const sha256 = z.string().regex(/^[a-f0-9]{64}$/u)
const evidenceRef = z.object({ raw_json_path: z.string(), raw_json_sha256: sha256 })
const savedScan = evidenceRef.extend({ project: z.string() })
const seconds = z.number().nonnegative()
const scanFacts = z.object({
  path: z.string().min(1),
  source_version: z.string().min(1),
  duration_seconds: seconds,
  interval: z.object({ start_seconds: seconds, end_seconds: seconds }),
  scan_status: z.enum(['complete', 'partial', 'failed']),
  coverage: z.object({
    failed_frame_count: z.number().int().nonnegative(),
    planned_frame_count: z.number().int().positive(),
    processed_frame_count: z.number().int().nonnegative(),
    frame_interval_seconds: seconds,
  }),
})
const resultSchema = scanFacts.extend({
  ...evidenceRef.shape,
})
const rawSchema = scanFacts.extend({
  schema_version: z.literal(1),
  evidence_algorithm: z.literal('decoded-pts-spatial-v2'),
  frames: z.array(z.object({
    timestamp_seconds: seconds,
    image_height: z.number().positive(),
    lines: z.array(z.object({
      text: z.string(),
      bounding_box: z.object({ y: z.number(), height: z.number().positive() }),
    })),
  })),
})
type EvidenceRef = z.infer<typeof evidenceRef>
type ScanFacts = z.infer<typeof scanFacts>
type RawScan = z.infer<typeof rawSchema>
type SourceClip = Timeline['clips'][number] & {
  readonly source: string
  readonly prepared: string
  readonly package?: number
}
/** Source inspection owned by the current unattended tool invocation. */
export type ScanSource = ((project: string, path: string, bytes: string) => Promise<{
  complete: boolean
  ranges: { path: string; scan: RawScan }[]
}>) & { readonly signal: AbortSignal }

/**
 * Check whether the caller belongs to a current unattended production assignment.
 * @param ctx - Host scope with an optional coordinator service.
 * @param agent - Actual live caller whose assignment is being checked.
 * @returns True when the coordinator verifies this caller's current unattended production scope.
 */
export function isTaskUnattended(ctx: Pick<Context, 'get'>, agent: ToolRunContext['agent']): boolean {
  const coordinator: unknown = (ctx.get as (name: string) => unknown)('sessionCoordinator')
  if (!agent || coordinator === null || typeof coordinator !== 'object') return false
  const host = coordinator as { isUnattendedProduction?: (owner: typeof agent) => boolean }
  return typeof host.isUnattendedProduction === 'function' && host.isUnattendedProduction(agent)
}

function usableRange(scan: ScanFacts, start: number): boolean {
  const { coverage, interval, duration_seconds: duration } = scan
  return scan.scan_status !== 'failed' && coverage.failed_frame_count === 0
    && coverage.processed_frame_count === coverage.planned_frame_count && coverage.frame_interval_seconds === CADENCE
    && interval.start_seconds === start && interval.end_seconds > start && interval.end_seconds <= duration
    && (scan.scan_status === 'complete') === (interval.end_seconds === duration)
}

async function readEvidence(ref: EvidenceRef): Promise<RawScan | undefined> {
  try {
    const file = await open(ref.raw_json_path, 'r')
    try {
      const size = (await file.stat()).size
      if (size <= 0 || size > MAX_EVIDENCE_BYTES) return undefined
      const bytes = Buffer.alloc(size)
      await file.read(bytes, 0, size, 0)
      if (createHash('sha256').update(bytes).digest('hex') !== ref.raw_json_sha256) return undefined
      const document: unknown = JSON.parse(bytes.toString('utf8'))
      const result = rawSchema.safeParse(document)
      if (result.success && result.data.frames.length === result.data.coverage.processed_frame_count) return result.data
    } finally { await file.close() }
  } catch { /* Missing, changed, or unreadable evidence is a cache miss. */ }
  return undefined
}

/**
 * Reuse completed ranges that the Host issued for these source bytes, and run missing ranges through normal tool policy.
 * @param ctx - Host context providing the tool execution pipeline.
 * @param parent - Current tool call, including its initiating session and cancellation signal.
 * @param ledger - Optional Host ledger for reusing completed ranges in that session.
 * @returns A source scanner that reports verified OCR ranges and whether coverage is complete.
 */
export function createSourceSubtitleScanner(ctx: Context, parent: ToolRunContext, ledger?: IssuedReceiptLedger): ScanSource {
  const pipeline = new ToolExecutionPipeline(ctx)
  const session = parent.agent?.session
  return Object.assign(async (project: string, path: string, bytes: string) => {
    const ranges: { path: string; scan: RawScan }[] = []
    let start = 0
    for (let index = 0; index < MAX_RANGES; index++) {
      parent.signal.throwIfAborted()
      const key = JSON.stringify([resolve(project), path, bytes, start])
      const cached = ledger?.read(session, RECEIPT_KIND, key, savedScan)
      let range = cached === undefined ? undefined : await readEvidence(cached)
        .then(scan => scan === undefined ? undefined : { path: cached.raw_json_path, scan })
      if (range === undefined || resolve(range.scan.path) !== path || !usableRange(range.scan, start)) {
        const prepared = await pipeline.prepare({
          ...parent,
          callId: ToolCallId(`source-subtitles-${randomUUID()}`), rootCallId: parent.rootCallId, parent: parent.token,
          name: 'video_ocr', arguments: { file_path: path, start_seconds: start, frame_interval_seconds: CADENCE },
        })
        const outcome = prepared.kind === 'dispatch' ? await pipeline.dispatch(prepared.exec) : prepared
        const result = await pipeline.complete(prepared.exec, outcome)
        parent.signal.throwIfAborted()
        if (result.isError) break
        const parsed = resultSchema.safeParse(result.value)
        if (!parsed.success || resolve(parsed.data.path) !== path) break
        const ref = { raw_json_path: parsed.data.raw_json_path, raw_json_sha256: parsed.data.raw_json_sha256 }
        const scan = await readEvidence(ref)
        if (scan === undefined || scan.path !== parsed.data.path || scan.source_version !== parsed.data.source_version
          || scan.interval.start_seconds !== start
          || scan.interval.end_seconds !== parsed.data.interval.end_seconds) break
        if (await fileSha256(path, parent.signal) !== bytes) throw sourceChanged(path)
        range = { path: ref.raw_json_path, scan }
        if (usableRange(scan, start) && session !== undefined) ledger?.record(session, RECEIPT_KIND, key, { project, ...ref })
      } else {
        parent.signal.throwIfAborted()
      }
      ranges.push(range)
      const { scan } = range
      if (!usableRange(scan, start)) break
      if (scan.scan_status === 'complete') return { complete: true, ranges }
      start = scan.interval.end_seconds
    }
    return { complete: false, ranges }
  }, { signal: parent.signal })
}

function textKey(text: string): string {
  return text.normalize('NFKC').replace(/[\p{P}\p{Z}\s]/gu, '').toLowerCase()
}

/** One OCR substitution in a longer line still identifies where to check the picture. */
function matchesDialogue(recognized: string, expected: string): boolean {
  if (expected.length < 4 || recognized.length !== expected.length) return false
  if (recognized === expected) return true
  return expected.length >= 6 && expected.split('').filter((char, index) => recognized[index] !== char).length === 1
}

function describe(clip: SourceClip): string {
  return clip.package === undefined ? `镜头 ${clip.shot}` : `镜头 ${clip.shot} / P${clip.package}`
}

function sourceChanged(path: string): HarnessError {
  return new HarnessError(`选源已变化：${path}。请重新 prepare 后核对当前画面。`, 'SOURCE_SUBTITLE_PRECHECK_SOURCE_CHANGED')
}

/**
 * Bind preflight to the manifest's original media and the renderer's prepared copy of each selected shot.
 * @param paths - Project and episode paths used to resolve original and prepared media.
 * @param document - Current shot manifest.
 * @param clips - Prepared timeline clips selected for the episode.
 * @param cues - Dialogue cues on the episode timeline.
 * @param scan - Source scanner carrying the current tool call's cancellation signal.
 * @returns Verified prepared-media hashes and warnings for incomplete evidence.
 */
export async function preflightPreparedSourceSubtitles(paths: EpisodePaths, document: unknown, clips: Timeline['clips'],
  cues: readonly SubtitleCue[], scan: ScanSource): ReturnType<typeof preflightSourceSubtitles> {
  const rows = new Map(parseShotManifest(document, paths.sources).map(row => [row.shot, row]))
  const sources = clips.map((clip) => {
    const row = rows.get(clip.shot)
    if (row === undefined) throw new Error(`镜头 ${clip.shot} 缺少已准备的选源，请重新 prepare。`)
    return { ...clip, prepared: resolve(paths.videoDir, shotFileName(clip.shot)), source: resolve(paths.project, row.video),
      ...(row.package === undefined ? {} : { package: row.package }) }
  })
  return preflightSourceSubtitles(paths.project, sources, cues, scan)
}

async function projectMedia(root: string, file: string): Promise<string | undefined> {
  try {
    const target = await realpath(file)
    const fromRoot = relative(root, target)
    if (fromRoot && fromRoot !== '..' && !fromRoot.startsWith('..' + sep) && !isAbsolute(fromRoot)) return target
  } catch { /* An unavailable original or prepared copy cannot provide source evidence. */ }
  return undefined
}

/**
 * Identify overlapping old dialogue before an unattended render can add a second layer.
 * @param project - Project root containing the original and prepared media.
 * @param clips - Selected clips with their original and prepared paths and episode offsets.
 * @param cues - Dialogue cues on the episode timeline.
 * @param scanSource - OCR scanner for the verified original media bytes.
 * @returns Verified prepared-media hashes and warnings for incomplete evidence.
 */
export async function preflightSourceSubtitles(project: string, clips: readonly SourceClip[], cues: readonly SubtitleCue[],
  scanSource: ScanSource): Promise<{ hashes: ReadonlyMap<string, string>; warnings: string[] }> {
  const findings: string[] = []
  const warnings: string[] = []
  const hashes = new Map<string, string>()
  const root = await realpath(project)
  for (const clip of clips) {
    const offset = clip.startUs / 1_000_000
    const end = offset + clip.durationUs / 1_000_000
    const dialogue = cues.filter(cue => cue.startSeconds < end && cue.endSeconds > offset)
      .map(cue => ({ ...cue, text: textKey(cue.text) }))
    if (!dialogue.length) continue
    const source = await projectMedia(root, clip.source), prepared = await projectMedia(root, clip.prepared)
    if (source === undefined || prepared === undefined) {
      warnings.push(`${describe(clip)} 缺少当前项目内可核对的原片和准备副本，源片对白字待核。`)
      continue
    }
    const bytes = await fileSha256(prepared, scanSource.signal)
    if (prepared !== source && await fileSha256(source, scanSource.signal) !== bytes) throw sourceChanged(source)
    const result = await scanSource(root, source, bytes)
    if (await fileSha256(prepared, scanSource.signal) !== bytes) throw sourceChanged(prepared)
    if (prepared !== source && await fileSha256(source, scanSource.signal) !== bytes) throw sourceChanged(source)
    hashes.set(clip.prepared, bytes)
    if (!result.complete) warnings.push(`${describe(clip)} 的本地 OCR 未完整覆盖，源片对白字待核。源片：${source}`)
    const seenCues = new Set<number>()
    for (const { path, scan } of result.ranges) {
      for (const frame of scan.frames) {
        const local = frame.timestamp_seconds
        if (offset + local >= end) continue
        for (const line of frame.lines) {
          const height = (line.bounding_box.y + line.bounding_box.height / 2) / frame.image_height
          if (height < 0.55 || height > 0.95) continue
          const recognized = textKey(line.text)
          for (const cue of dialogue) {
            if (seenCues.has(cue.index) || offset + local + CADENCE / 2 < cue.startSeconds
              || offset + local - CADENCE / 2 > cue.endSeconds || !matchesDialogue(recognized, cue.text)) continue
            seenCues.add(cue.index)
            findings.push(
              `${describe(clip)} 源片 ${local.toFixed(3)} 秒 / 正片 ${(offset + local).toFixed(3)} 秒，第 ${cue.index} 条对白，`
              + `OCR「${line.text.slice(0, 80)}」。源片 ${source}，证据 ${path}`)
          }
        }
      }
    }
  }
  if (findings.length) {
    throw new HarnessError('以下源片时段有疑似旧对白字，与本集计划叠加的字幕重合。先用 video_source_review 按秒点实看核对。'
      + '确认后用 jubian_video sources 核对同集同包的原 task_id，先查找并复用原去字幕订单或已验净结果。'
      + '首次处理按现有授权、预算和固定 idempotency_key 调用 jubian_storyboard erase_subtitle；在途或状态未知只查原单。'
      + '下载后复验残字、画面与原声，只替换受影响包，再重新 prepare、生成 ASS/MP4 和同源剪映草稿。\n' + findings.slice(0, 16).join('\n'),
    'SOURCE_SUBTITLE_REPAIR_REQUIRED')
  }
  return { hashes, warnings }
}
