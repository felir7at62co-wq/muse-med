/** Resume an exact media download from a verified local copy. */
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, extname, relative } from 'node:path'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { downloadMedia, type MediaKind } from '@deepseek-ai/dsh-jubian-api'
import { z } from 'zod'

/** Original source identity recorded before an account gateway erasure is dispatched. */
export const erasureOriginSchema = z.object({
  provider: z.literal('volcengine-mediakit'), stage: z.literal('erase_subtitle'),
  processing_job_key: z.hash('sha256'), script_id: z.number().int().positive(),
  source_task_id: z.number().int().positive(), source_url_sha256: z.hash('sha256'),
})
const receiptSchema = z.object({
  version: z.literal(1),
  source_sha256: z.hash('sha256'),
  kind: z.enum(['image', 'video']),
  path: z.string().min(1),
  media_type: z.enum(['image/jpeg', 'image/png', 'image/webp', 'video/mp4']),
  bytes: z.number().int().positive(),
  sha256: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
  subtitle_erasure: erasureOriginSchema.optional(),
}).refine(receipt => (receipt.kind === 'video') === (receipt.media_type === 'video/mp4'),
  'Downloaded media kind must match the decoded type')
type DownloadReceipt = z.infer<typeof receiptSchema>
const candidateLimit = 100

/**
 * Resolve the output extension proved by the media header.
 * @param requested - Absolute requested output path.
 * @param mediaType - Media type proved from decoded bytes.
 * @returns Output path with a compatible extension.
 */
export function downloadedMediaPath(requested: string, mediaType: string): string {
  const extension = extname(requested)
  const decoded = `.${mediaType.replace(/^[^/]+\//u, '')}`
  return extension.toLowerCase() === decoded || extension.toLowerCase() === '.jpg' && decoded === '.jpeg'
    ? requested : requested.slice(0, requested.length - extension.length) + decoded
}

function candidatePath(path: string, source: string, attempt: number): string {
  if (attempt === 0) return path
  const extension = extname(path)
  return `${path.slice(0, path.length - extension.length)}-resume-${source.slice(0, 12)}-${attempt}${extension}`
}

function receiptPathFor(requested: string, kind: MediaKind, source: string): string {
  return `${requested}.jubian-${kind}-${source.slice(0, 16)}.json`
}

/**
 * Match validated absolute paths to the native downloader's bounded MP4 candidates.
 * @param requested - Absolute path from the native download call.
 * @param source - Exact URL SHA-256 from that call.
 * @param saved - Absolute media path returned by the native downloader.
 * @param receipt - Absolute sidecar path returned by the same result.
 * @returns Whether decoded extension, resume candidate and sidecar all match.
 */
export function matchesNativeVideoDownloadPath(requested: string, source: string, saved: string, receipt: string): boolean {
  if (relative(receiptPathFor(requested, 'video', source), receipt) !== '') return false
  const target = downloadedMediaPath(requested, 'video/mp4')
  for (let attempt = 0; attempt < candidateLimit; attempt++) {
    if (relative(candidatePath(target, source, attempt), saved) === '') return true
  }
  return false
}

async function readReceipt(path: string): Promise<DownloadReceipt | undefined> {
  let text: string
  try { text = await readFile(path, 'utf8') }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
  let value: unknown
  try { value = JSON.parse(text) }
  catch (_error) { return undefined }
  const parsed = receiptSchema.safeParse(value)
  return parsed.success ? parsed.data : undefined
}

async function validSavedMedia(receipt: DownloadReceipt, signal?: AbortSignal): Promise<boolean> {
  try {
    const info = await lstat(receipt.path)
    if (!info.isFile() || info.size !== receipt.bytes) return false
    const digest = createHash('sha256')
    for await (const chunk of createReadStream(receipt.path, signal ? { signal } : undefined)) digest.update(chunk as Buffer)
    return `sha256:${digest.digest('hex')}` === receipt.sha256
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

function result(receipt: DownloadReceipt, receiptPath: string, reused: boolean): Record<string, unknown> {
  return { path: receipt.path, kind: receipt.kind, media_type: receipt.media_type,
    bytes: receipt.bytes, sha256: receipt.sha256, reused, download_receipt_path: receiptPath,
    source_sha256: receipt.source_sha256,
    ...(receipt.subtitle_erasure === undefined ? {} : { subtitle_erasure: receipt.subtitle_erasure }) }
}

/**
 * Download a missing or altered clip into a distinct path, keeping prior files.
 * @param source - Exact provider output URL.
 * @param kind - Media kind requested by the caller.
 * @param requested - Absolute target path of the original request.
 * @param signal - Caller cancellation.
 * @param allowedOrigins - Explicit account gateway output origins for a MediaKit result.
 * @param erasureOrigin - Private original-source binding for a completed gateway erasure.
 * @returns Verified local media receipt and whether a previous file was reused.
 */
export async function resumeMediaDownload(source: string, kind: MediaKind, requested: string,
  signal?: AbortSignal, allowedOrigins?: readonly string[],
  erasureOrigin?: z.infer<typeof erasureOriginSchema>): Promise<Record<string, unknown>> {
  signal?.throwIfAborted()
  const sourceDigest = createHash('sha256').update(source).digest('hex')
  const receiptPath = receiptPathFor(requested, kind, sourceDigest)
  await mkdir(dirname(requested), { recursive: true })
  return await withFileLock(receiptPath, async () => {
    signal?.throwIfAborted()
    const prior = await readReceipt(receiptPath)
    if (prior?.source_sha256 === sourceDigest && prior.kind === kind) {
      const target = downloadedMediaPath(requested, prior.media_type)
      for (let attempt = 0; attempt < candidateLimit; attempt++) {
        if (prior.path !== candidatePath(target, sourceDigest, attempt)) continue
        if (await validSavedMedia(prior, signal)) {
          if (erasureOrigin === undefined) return result(prior, receiptPath, true)
          if (prior.subtitle_erasure !== undefined) {
            const existing = prior.subtitle_erasure
            if (existing.processing_job_key !== erasureOrigin.processing_job_key || existing.script_id !== erasureOrigin.script_id
              || existing.source_task_id !== erasureOrigin.source_task_id
              || existing.source_url_sha256 !== erasureOrigin.source_url_sha256) {
              throw new Error('下载位置已绑定另一笔去字幕任务，请选择本任务独立的路径。')
            }
            return result(prior, receiptPath, true)
          }
          const bound = { ...prior, subtitle_erasure: erasureOrigin }
          await writeFileAtomic(receiptPath, `${JSON.stringify(bound)}\n`, { mode: 0o600 })
          return result(bound, receiptPath, true)
        }
        break
      }
    }
    const downloaded = await downloadMedia(source, { kind, ...(signal ? { signal } : {}),
      ...(allowedOrigins === undefined ? {} : { allowedOrigins }) })
    const target = downloadedMediaPath(requested, downloaded.media_type)
    for (let attempt = 0; attempt < candidateLimit; attempt++) {
      signal?.throwIfAborted()
      const path = candidatePath(target, sourceDigest, attempt)
      try { await writeFile(path, downloaded.bytes, { flag: 'wx', ...(signal ? { signal } : {}) }) }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue
        throw error
      }
      const receipt = receiptSchema.parse({ version: 1, source_sha256: sourceDigest, kind, path,
        media_type: downloaded.media_type, bytes: downloaded.bytes.byteLength, sha256: downloaded.sha256,
        ...(erasureOrigin === undefined ? {} : { subtitle_erasure: erasureOrigin }) })
      await writeFileAtomic(receiptPath, `${JSON.stringify(receipt)}\n`, { mode: 0o600 })
      return result(receipt, receiptPath, false)
    }
    throw new Error(`找不到可用的下载候选路径：${target}`)
  })
}
