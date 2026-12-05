/** Session-level preview routing and episode-scoped, informational tool warnings. */
import { createHash } from 'node:crypto'
import { lstat, readFile, readdir, realpath } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import { pendingEpisodeSourceReview } from './approved-sources.ts'
import { findShortDramaProject } from './delivery-policy.ts'
import { episodePaths } from './paths.ts'
import { preflightPreparedSourceSubtitles, type ScanSource } from './source-subtitles-preflight.ts'
import { MissingStageSourceRecord, stageEpisodeDelivery } from './stage-delivery.ts'
import { parseSrtDocument } from './subtitles.ts'
import { parseTimelineDocument } from './timeline.ts'
import type { DramaRenderReport } from './types.ts'
import { verifyEpisode } from './verify.ts'

/** Read bounded plain-file data inside the canonical project.
 * @param project - Project root used to check the resolved file.
 * @param path - File path to read.
 * @param limit - Maximum file size in bytes.
 * @returns File bytes, or undefined if missing, inaccessible, unscoped or too large.
 */
export async function scopedBytes(project: string, path: string, limit: number): Promise<Buffer | undefined> {
  try {
    const info = await lstat(path)
    if (!info.isFile() || info.isSymbolicLink() || info.size > limit) return undefined
    const part = relative(await realpath(project), await realpath(path))
    if (part === '..' || part.startsWith('..' + sep) || isAbsolute(part)) return undefined
    return await readFile(path)
  } catch { return undefined }
}

const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const PREPARED_INPUT_LIMIT = 8 * 1024 * 1024
async function readScopedReport(project: string, path: string, expected?: string): Promise<Record<string, unknown> | undefined> {
  try {
    const bytes = await scopedBytes(project, path, 1024 * 1024)
    if (!bytes || expected && hash(bytes) !== expected) return undefined
    const value: unknown = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/u, ''))
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
  } catch { return undefined }
}

function scriptId(value: unknown): string | undefined {
  if (typeof value !== 'number' && typeof value !== 'string') return undefined
  return /^[1-9]\d*$/u.test(String(value)) ? String(value) : undefined
}

/**
 * Read the active episode's persisted warnings, binding media-specific entries to the staged output.
 * @param project - Root of the episode's project.
 * @param episode - Zero-padded episode number.
 * @param sha256 - Verified hash of the output when a delivery package exists.
 * @returns Unique warnings for the identified project, episode and version.
 */
export async function currentEpisodeWarnings(project: string, episode: string, sha256?: string): Promise<string[]> {
  if (!/^\d{2,}$/u.test(episode)) return []
  const directory = resolve(project, 'video_tasks', 'episode-warnings', 'EP' + episode)
  const notes = [await readScopedReport(project, directory + '.json')]
  const config = await readScopedReport(project, resolve(project, 'project_config.json'))
  const ids = new Set([config?.jubian_script_id, config?.script_id].filter(value => value !== undefined).map(scriptId))
  if (ids.size !== 1 || ids.has(undefined)) return []
  const files = (await readdir(directory).catch(() => [])).filter(file => /^[a-f0-9]{64}\.json$/u.test(file)).sort()
  const bytes = files.length ? await scopedBytes(project, resolve(project, 'episode_packages', episode, 'package.json'), 8 * 1024 * 1024) : undefined
  const packageSha = bytes && hash(bytes)
  for (const name of files) notes.push(await readScopedReport(project, resolve(directory, name), name.slice(0, -5)))
  const warnings = new Set<string>()
  for (const note of notes) {
    if (!note || !Array.isArray(note.warnings) || ![episode, String(Number(episode))].includes(String(note.episode))
      || !ids.has(scriptId(note.script_id)) || ['sha256', 'output_sha256'].some(key => key in note && note[key] !== sha256)
      || 'package_sha256' in note && note.package_sha256 !== packageSha) continue
    for (const warning of note.warnings) {
      if (typeof warning !== 'string') continue
      const text = warning.trim()
      if (text) warnings.add(text)
    }
  }
  return [...warnings]
}

async function diagnoseBlockedSources(input: Parameters<typeof stageEpisodeDelivery>[0], original: Error, scan: ScanSource): Promise<void> {
  try {
    scan.signal.throwIfAborted()
    if (await findShortDramaProject(input.project) === undefined) return
    const paths = episodePaths(input.project, input.episode)
    const [timeline, subtitles, sources] = await Promise.all([input.timelinePath, input.subtitleSrt, paths.sources]
      .map(path => scopedBytes(input.project, path, PREPARED_INPUT_LIMIT)))
    if (!timeline || !subtitles || !sources) return
    const sourceDocument: unknown = JSON.parse(sources.toString('utf8').replace(/^\uFEFF/u, ''))
    const timelineDocument: unknown = JSON.parse(timeline.toString('utf8').replace(/^\uFEFF/u, ''))
    const { clips } = parseTimelineDocument(timelineDocument, input.timelinePath, input.settings.enforceSubtitleVisual)
    await preflightPreparedSourceSubtitles(paths, sourceDocument, clips,
      parseSrtDocument(subtitles.toString('utf8'), input.subtitleSrt), scan)
  } catch (error) {
    scan.signal.throwIfAborted()
    if (error instanceof HarnessError && error.code === 'SOURCE_SUBTITLE_REPAIR_REQUIRED') {
      throw new HarnessError(`归档暂停：${original.message}\n当前准备选片的复核发现：${error.message}`, error.code, { cause: original })
    }
  }
}

/**
 * Stage the current episode and carry unresolved editorial choices into its unattended preview.
 * @param input - Episode paths, verified inputs, and active review settings.
 * @param draft - Path of the draft being staged.
 * @param scan - Host-owned OCR for source-related refusals on the active unattended task.
 * @returns Delivery or preview report with warnings tied to this episode and output.
 */
export async function stageDeliveryForSession(
  input: Parameters<typeof stageEpisodeDelivery>[0], draft: string, scan?: ScanSource,
): Promise<DramaRenderReport> {
  const report = await stageEpisodeDelivery(input, draft).catch(async (error: unknown) => {
    const pending = pendingEpisodeSourceReview(error)
    if (scan !== undefined && error instanceof Error && (pending !== undefined || error instanceof MissingStageSourceRecord)) {
      await diagnoseBlockedSources(input, error, scan)
    }
    if (input.settings.unattendedReview !== true || pending === undefined) throw error
    const preview = await verifyEpisode(input)
    const warning = pending.message + ' 本集暂存为工作预览，先做下一集；补齐选源后再归档。'
    const checks = [...preview.checks, { id: 'selected_source_pending', severity: 'failure' as const,
      ok: false, detail: pending.message, fix: '回到本集补齐所列分包的选源审核，再执行 stage_delivery。' }]
    return { ...preview, method: 'stage_delivery' as const, ok: false, checks, warnings: [...preview.warnings, warning],
      summary: { ...preview.summary, checks: checks.length, failed_checks: preview.summary.failed_checks + 1,
        warnings: preview.warnings.length + 1 } }
  })
  const extra = await currentEpisodeWarnings(input.project, input.episode, report.delivery_package?.sha256)
  if (!extra.length) return report
  const warnings = [...new Set([...report.warnings, ...extra])]
  return { ...report, warnings, summary: { ...report.summary, warnings: warnings.length } }
}
