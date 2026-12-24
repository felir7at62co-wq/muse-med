/** Pure, bounded extraction of explicitly recorded video sources. */
import { createHash } from 'node:crypto'
import { basename, extname, isAbsolute, join, relative, resolve, sep, win32 } from 'node:path'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import { MEDIA_ALLOWED_ORIGINS, MEDIA_LIMITS } from '@deepseek-ai/dsh-jubian-api'
import { TOOL_BODY_META_KEY } from '@deepseek-ai/dsh-tools/pipeline'
import { z } from 'zod'
import { productionFacts, productionRequest, productionSchema, resolveVideoProduction, videoProduction, videoBindingSchema } from './production.ts'

const attachmentSchema = z.object({ attachmentId: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  name: z.string(), bytes: z.number().int().nonnegative() })
const sourceId = z.number().int().positive()
const localAbsolute = z.string().min(1).max(32767).refine(path => isAbsolute(path) && !path.includes('\0'))
const nativeDownload = z.object({ source_sha256: z.hash('sha256'), sha256: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
  bytes: z.number().int().positive().max(MEDIA_LIMITS.video), download_receipt_path: localAbsolute,
  output_root: localAbsolute })
const batchRequest = z.object({
  script_id: sourceId, project_dir: localAbsolute,
  downloads: z.array(z.object({ storyboard_id: sourceId, media_url: z.string().max(16384), output_path: localAbsolute })).min(1).max(8),
})
const batchPending = z.object({ script_id: sourceId, entries: z.array(z.object({
  storyboard_id: sourceId, source_sha256: z.hash('sha256'), requested_path: localAbsolute,
})).min(1).max(8) })
const batchProof = z.object({ version: z.literal(1), script_id: sourceId, output_root: localAbsolute,
  items: z.array(nativeDownload.omit({ output_root: true }).extend({
    index: z.number().int().nonnegative().max(7), storyboard_id: sourceId, task_id: sourceId, subtask_id: sourceId,
    requested_path: localAbsolute, path: localAbsolute, kind: z.literal('video'), media_type: z.literal('video/mp4'), reused: z.boolean(),
  })).max(8) })
const candidateSchema = z.object({ key: z.string(), label: z.string(), origin: z.enum(['workspace', 'presented', 'attachment', 'generated']),
  path: z.string().nullable(), eventSeq: z.number().int().nonnegative(), presentedIndex: z.number().int().nonnegative().nullable(),
  callId: z.string().nullable(), remoteUrl: z.string().nullable(), attachment: attachmentSchema.nullable(),
  production: productionSchema.optional(), nativeDownload: nativeDownload.optional() })
const callSchema = z.object({ id: z.string(), name: z.string(), taskId: z.number().nullable(), mediaKind: z.string().nullable(),
  method: z.string().optional(), scriptId: z.number().int().positive().optional(), storyboardId: z.number().int().positive().optional(),
  subtaskId: z.number().int().positive().optional(), batch: batchPending.optional() })
/** Validates the private projection cache without trusting persisted JSON. */
export const sourceStateSchema = z.object({ sources: z.array(candidateSchema), calls: z.array(callSchema),
  complete: z.boolean(), issues: z.array(z.string()), productionFacts: z.array(productionSchema).optional(),
  productionUnavailable: z.boolean().optional(), productionBySource: z.record(z.string(), productionSchema).optional(),
  bindings: z.record(z.string(), z.object({ sourceVersion: z.string(), production: productionSchema })).optional(),
  reviewOnly: z.boolean().optional(),
  reviewTargets: z.array(z.object({ source_id: z.string(), source_version: z.string(),
    review_link: z.string().optional(),
    start_seconds: z.number().nonnegative().optional(), end_seconds: z.number().positive().optional() })).optional() })
/** One source coordinate retained by the private Session projection. */
export type VideoCandidate = z.infer<typeof candidateSchema>
/** Bounded video facts and unsettled supported-tool calls. */
export type VideoSourceState = z.infer<typeof sourceStateSchema>
/** Deployment limits applied during the complete source fold. */
export interface SourceBounds { readonly maxSources: number; readonly maxResultBytes: number }

const tools = new Set(['jubian_video', 'jubian_media', 'video_generate', 'ffmpeg_cut', 'ffmpeg_concat', 'ffmpeg_encode', 'ffmpeg_adjust',
  'jubian_model', 'jubian_catalog', 'jubian_storyboard', 'muse_production', 'muse_video'])
/**
 * Read an untrusted durable object without converting arrays to records.
 * @param value - Parsed durable value.
 * @returns Object fields, or undefined for other JSON values.
 */
export function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}
/**
 * Recognize containers supported by the browser playback service.
 * @param value - Recorded local filename.
 * @returns Whether the filename has a supported video extension.
 */
export function videoPath(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && !value.includes('\0')
    && ['.mp4', '.m4v', '.mov', '.webm'].includes(extname(value).toLowerCase())
}
/**
 * Accept only the public media origins the existing Jubian downloader accepts.
 * @param value - Provider media address from a recorded tool result.
 * @returns Whether the address uses an allowed HTTPS origin without credentials.
 */
export function publicJubianVideo(value: string): boolean {
  if (value.length > 16384 || !value.isWellFormed() || /[\u0000-\u0020\u007f]/u.test(value)) return false
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password && !url.hash
      && (MEDIA_ALLOWED_ORIGINS as readonly string[]).includes(url.origin)
  } catch (_error) { return false } // Malformed provider addresses are unavailable sources.
}
/**
 * Compute a deterministic digest for source, version, and range coordinates.
 * @param value - Exact coordinate or version input.
 * @returns Lowercase SHA-256 hexadecimal text.
 */
export function digest(value: string): string { return createHash('sha256').update(value).digest('hex') }

function json(value: unknown, bounds: SourceBounds): Record<string, unknown> | undefined {
  if (typeof value !== 'string') return record(value)
  if (Buffer.byteLength(value) > bounds.maxResultBytes) return undefined
  try { return record(JSON.parse(value)) } catch (_error) { return undefined } // Non-JSON tool text contributes no structured source.
}

function samePath(first: string, second: string): boolean { return relative(first, second) === '' }

function inside(root: string, file: string): boolean {
  const child = relative(root, file)
  return child !== '' && child !== '..' && !child.startsWith(`..${sep}`) && !isAbsolute(child)
}

function mediaTarget(requested: string): string {
  const extension = extname(requested)
  return extension.toLowerCase() === '.mp4' ? requested : requested.slice(0, requested.length - extension.length) + '.mp4'
}

function requestedBatch(args: unknown) {
  const parsed = batchRequest.safeParse(args)
  if (!parsed.success || parsed.data.downloads.some(entry => !publicJubianVideo(entry.media_url))) return
  const { script_id, downloads } = parsed.data
  const entries = downloads.map(entry => ({ storyboard_id: entry.storyboard_id,
    source_sha256: digest(entry.media_url), requested_path: resolve(entry.output_path) }))
  if (new Set(entries.map(entry => entry.storyboard_id)).size !== entries.length
    || new Set(entries.map(entry => entry.source_sha256)).size !== entries.length
    || new Set(entries.map(entry => mediaTarget(entry.requested_path).toLowerCase())).size !== entries.length) return
  return { script_id, entries }
}

function exactDownloadPath(requested: string, path: string, source: string): boolean {
  const target = mediaTarget(requested)
  if (samePath(target, path)) return true
  const targetExtension = extname(target)
  const stem = target.slice(0, target.length - targetExtension.length)
  for (let attempt = 1; attempt < 100; attempt++) {
    if (samePath(`${stem}-resume-${source.slice(0, 12)}-${attempt}${targetExtension}`, path)) return true
  }
  return false
}

/**
 * Fold one event without reading files, invoking providers, or interpreting assistant prose.
 * @param previous - Validated projection state before this event.
 * @param event - Exact durable event and coordinate.
 * @param bounds - Source and tool-result parsing limits.
 * @returns The same state for irrelevant events, otherwise the next bounded state with labels derived from each recorded coordinate.
 */
export function foldVideoSources(previous: VideoSourceState, event: { seq: number; type: string; data: unknown },
  bounds: SourceBounds): VideoSourceState {
  const data = record(event.data)
  if (!data) return previous
  if (event.type === 'tool/ptc-dispatch' && typeof data.subCallId === 'string' && typeof data.name === 'string' && tools.has(data.name)) {
    const pending = foldVideoSources(previous, { seq: event.seq, type: 'tool/call', data: {
      callId: data.subCallId, name: data.name, arguments: data.arguments,
    } }, bounds)
    return foldVideoSources(pending, { seq: event.seq, type: 'tool/result', data: { meta: data.meta,
      message: { toolCallId: data.subCallId, content: data.content, isError: data.isError },
    } }, bounds)
  }
  let state = previous
  let ownsSources = false
  const add = (source: Omit<VideoCandidate, 'key' | 'label' | 'eventSeq'>, labelPath: string): void => {
    if (!ownsSources) {
      state = { ...state, sources: [...state.sources], issues: [...state.issues] }
      ownsSources = true
    }
    if (state.sources.length >= bounds.maxSources) {
      state.complete = false
      if (!state.issues.includes('video source inventory limit reached')) state.issues.push('video source inventory limit reached')
      return
    }
    const index = state.sources.filter(item => item.eventSeq === event.seq).length
    const label = labelPath.includes('\\') ? win32.basename(labelPath) : basename(labelPath.replace(/\?.*$/s, ''))
    state.sources.push({ ...source, key: `${event.seq}:${index}`, eventSeq: event.seq, label })
  }
  const local = (path: string, origin: VideoCandidate['origin'], callId: string | null = null, presentedIndex: number | null = null,
    production?: VideoCandidate['production']): void => {
    if (videoPath(path)) add({ origin, path, callId, presentedIndex, remoteUrl: null, attachment: null,
      ...(production === undefined ? {} : { production }) }, path)
  }
  if (event.type === 'deliverables/presented' && Array.isArray(data.files)) {
    data.files.forEach((file, index) => { const path = record(file)?.path; if (typeof path === 'string') local(path, 'presented', null, index) })
  } else if (event.type === 'user/message' && Array.isArray(data.content)) {
    // Runtime context does not replace the user's selected review scope.
    const ownsReview = record(data.source)?.kind === 'user'
    const reviewTargets: NonNullable<VideoSourceState['reviewTargets']> = []
    let reviewOnly = false
    for (const block of data.content) {
      const item = record(block)
      if (item?.type === 'file') {
        const parsed = attachmentSchema.safeParse(item.attachment)
        if (parsed.success && videoPath(parsed.data.name)) add({ origin: 'attachment', path: null, callId: null,
          presentedIndex: null, remoteUrl: null, attachment: parsed.data }, parsed.data.name)
      } else if (item?.type === 'text' && typeof item.text === 'string') {
        if (ownsReview) {
          if (item.text.includes('<!-- muse-video-review:')) reviewOnly = true
          const match = /<muse-video-selection>\s*([\s\S]*?)\s*<\/muse-video-selection>/u.exec(item.text)
          if (match?.[1] !== undefined && Buffer.byteLength(match[1]) <= bounds.maxResultBytes) {
            try {
              const parsed = sourceStateSchema.shape.reviewTargets.unwrap().safeParse(JSON.parse(match[1]))
              if (parsed.success) reviewTargets.push(...parsed.data)
            } catch (_error) { /* Invalid selection text grants no inspection scope. */ }
          }
        }
        // Desktop file chips serialize with the shared @path / @"quoted path" grammar.
        for (const match of item.text.matchAll(/(?:^|\s)@(?:"([^"\r\n]+)"|([^\s]+))/gu)) {
          const path = match[1] ?? match[2]
          if (path !== undefined && !/^[a-z]+:\/\//i.test(path)) local(path, 'workspace')
        }
      }
    }
    if (ownsReview) state = { ...state, reviewTargets, reviewOnly }
  } else if (event.type === 'tool/call' && typeof data.callId === 'string' && typeof data.name === 'string' && tools.has(data.name)) {
    if (previous.calls.length >= bounds.maxSources) return { ...previous, complete: false,
      issues: previous.issues.includes('unsettled video call limit reached') ? previous.issues : [...previous.issues, 'unsettled video call limit reached'] }
    const args = json(data.arguments, bounds)
    let batch = data.name === 'jubian_media' && args?.method === 'download_batch' ? requestedBatch(args) : undefined
    if (batch !== undefined && Buffer.byteLength(JSON.stringify([
      ...previous.calls.flatMap(item => item.batch === undefined ? [] : [item.batch]), batch,
    ])) > bounds.maxResultBytes) {
      batch = undefined
      const issue = 'video batch metadata limit reached'
      state = { ...previous, complete: false, issues: previous.issues.includes(issue) ? previous.issues : [...previous.issues, issue] }
    }
    state = { ...state, calls: [...previous.calls, { id: data.callId, name: data.name,
      taskId: typeof args?.task_id === 'number' ? args.task_id : null, mediaKind: typeof args?.media_kind === 'string' ? args.media_kind : null,
      ...productionRequest(args), ...(batch === undefined ? {} : { batch }) }] }
  } else if (event.type === 'tool/result') {
    const message = record(data.message)
    const call = previous.calls.find(item => item.id === message?.toolCallId)
    if (!call) return previous
    state = { ...previous, calls: previous.calls.filter(item => item !== call) }
    if (message?.isError === true || !Array.isArray(message?.content)) return state
    if (call.name === 'jubian_media' && call.method === 'download_batch') {
      if (message.isError !== false || call.batch === undefined) return state
      const unverified = () => {
        const issue = 'video batch download proof incomplete'
        state = { ...state, complete: false, issues: state.issues.includes(issue) ? state.issues : [...state.issues, issue] }
      }
      const reportedDownloads = message.content.reduce<number>((count, block) => {
        const value = record(block)
        const result = value?.type === 'text' ? json(value.text, bounds) : undefined
        return count + (Array.isArray(result?.results) ? result.results.filter(item => record(item)?.status === 'downloaded').length : 0)
      }, 0)
      const raw = record(record(data.meta)?.[TOOL_BODY_META_KEY])?.media_batch_downloads
      if (raw === undefined) {
        if (reportedDownloads > 0) unverified()
        return state
      }
      const parsed = batchProof.safeParse(raw)
      if (!parsed.success || parsed.data.script_id !== call.batch.script_id
        || new Set(parsed.data.items.map(item => item.index)).size !== parsed.data.items.length
        || new Set(parsed.data.items.map(item => resolve(item.path).toLowerCase())).size !== parsed.data.items.length
        || Buffer.byteLength(JSON.stringify(parsed.data)) > bounds.maxResultBytes) { unverified(); return state }
      const { script_id, output_root, items } = parsed.data
      if (reportedDownloads > items.length) unverified()
      for (const item of items) {
        const entry = call.batch.entries[item.index]
        if (!entry || entry.storyboard_id !== item.storyboard_id || entry.source_sha256 !== item.source_sha256
          || !samePath(entry.requested_path, item.requested_path) || !inside(output_root, item.path)
          || !exactDownloadPath(entry.requested_path, item.path, item.source_sha256)
          || !samePath(item.download_receipt_path, `${entry.requested_path}.jubian-video-${item.source_sha256.slice(0, 16)}.json`)) {
          unverified()
          continue
        }
        const production = { scriptId: script_id, storyboardId: item.storyboard_id, taskId: item.task_id, subtaskId: item.subtask_id }
        const originals = state.sources.filter(source => source.remoteUrl !== null
          && digest(source.remoteUrl) === item.source_sha256 && source.production?.scriptId === script_id
          && source.production.storyboardId === item.storyboard_id)
        if (!originals.length || originals.some(source => source.production?.taskId !== item.task_id
          || source.production.subtaskId !== item.subtask_id)) {
          unverified()
          continue
        }
        const download = { source_sha256: item.source_sha256, sha256: item.sha256, bytes: item.bytes,
          download_receipt_path: item.download_receipt_path, output_root }
        if (state.sources.some(source => source.path !== null && samePath(source.path, item.path)
          && source.nativeDownload?.source_sha256 === item.source_sha256 && source.nativeDownload.sha256 === item.sha256
          && source.production?.scriptId === script_id && source.production.storyboardId === item.storyboard_id
          && source.production.taskId === item.task_id && source.production.subtaskId === item.subtask_id)) continue
        if (Buffer.byteLength(JSON.stringify([
          ...state.sources.flatMap(source => source.nativeDownload === undefined ? [] : [source.nativeDownload]), download,
        ])) > bounds.maxResultBytes) {
          const issue = 'video batch metadata limit reached'
          state = { ...state, complete: false, issues: state.issues.includes(issue) ? state.issues : [...state.issues, issue] }
          break
        }
        add({ origin: 'generated', path: item.path, callId: call.id, presentedIndex: null, remoteUrl: null, attachment: null,
          production, nativeDownload: download }, item.path)
      }
    }
    if (call.name === 'muse_video') {
      const parsed = z.object({ museVideoBinding: videoBindingSchema }).safeParse(data.meta)
      if (parsed.success && state.sources.some(source => source.key === parsed.data.museVideoBinding.key)) {
        const { key, ...binding } = parsed.data.museVideoBinding
        state = { ...state, bindings: { ...state.bindings, [key]: binding } }
      }
    }
    if (call.name === 'video_generate') {
      const name = record(data.meta)?.fileName
      if (typeof name === 'string' && /^[\w.-]+\.mp4$/i.test(name) && name !== '..') {
        local(join(dshHomePath('plugins', 'subscriptions', 'videos'), name), 'generated', call.id)
      }
    }
    for (const block of message.content) {
      const item = record(block)
      if (item?.type !== 'text') continue
      if (typeof item.text === 'string' && Buffer.byteLength(item.text) > bounds.maxResultBytes) {
        state = { ...state, complete: false, issues: [...state.issues, 'video tool result exceeds parsing limit'] }
        continue
      }
      const result = json(item.text, bounds)
      if (!result) continue
      if (call.name === 'muse_video') {
        const parsed = z.object({ binding: videoBindingSchema }).safeParse(result)
        if (parsed.success && state.sources.some(source => source.key === parsed.data.binding.key)) {
          const { key, ...binding } = parsed.data.binding
          state = { ...state, bindings: { ...state.bindings, [key]: binding } }
        }
      }
      const additions = productionFacts(call, result)
      if (additions.length > 0 && state.productionUnavailable !== true) {
        const facts = [...state.productionFacts ?? []]
        for (const fact of additions) {
          if (facts.some(value => JSON.stringify(value) === JSON.stringify(fact))) continue
          if (facts.length >= bounds.maxSources || Buffer.byteLength(JSON.stringify([...facts, fact])) > bounds.maxResultBytes) {
            state = { ...state, productionUnavailable: true, complete: false,
              issues: state.issues.includes('video production metadata limit reached') ? state.issues
                : [...state.issues, 'video production metadata limit reached'] }
            break
          }
          facts.push(fact)
        }
        state = { ...state, productionFacts: facts }
      }
      if (call.name === 'jubian_media' && call.method !== 'download_batch' && call.mediaKind === 'video' && typeof result.path === 'string') {
        local(result.path, 'generated', call.id, null, videoProduction(call, result, undefined, state.productionFacts ?? []))
      }
      if (call.name.startsWith('ffmpeg_') && typeof result.output === 'string') local(result.output, 'workspace', call.id)
      if (call.name !== 'jubian_video') continue
      const subtasks = record(result.subtasks)
      const sources = record(result.sources)
      const rows = Array.isArray(subtasks?.rows) ? subtasks.rows : Array.isArray(sources?.sources) ? sources.sources : []
      for (const raw of rows) {
        const row = record(raw)
        if (!row || typeof row.video_url !== 'string' || typeof row.status !== 'string'
          || !['succeeded', 'completed', 'success'].includes(row.status.toLowerCase())) continue
        if (subtasks && (call.taskId === null || row.parent_task_id !== call.taskId)) continue
        const production = videoProduction(call, result, row, state.productionFacts ?? [])
        add({ origin: 'generated', path: null, callId: call.id, presentedIndex: null, remoteUrl: row.video_url, attachment: null,
          ...(production === undefined ? {} : { production }) }, row.video_url)
      }
    }
  }
  if (state.sources !== previous.sources || state.productionFacts !== previous.productionFacts
    || state.productionUnavailable !== previous.productionUnavailable) {
    const entries = state.productionUnavailable === true ? [] : state.sources.flatMap((source) => {
      const production = resolveVideoProduction(source.production, state.productionFacts ?? [])
      return production === undefined ? [] : [[source.key, production] as const]
    })
    if (entries.length > 0 || state.productionBySource !== undefined) {
      const productionBySource = Object.fromEntries(entries)
      if (Buffer.byteLength(JSON.stringify(productionBySource)) > bounds.maxResultBytes) {
        state = { ...state, productionBySource: {}, productionUnavailable: true, complete: false,
          issues: state.issues.includes('video production metadata limit reached') ? state.issues
            : [...state.issues, 'video production metadata limit reached'] }
      } else state = { ...state, productionBySource }
    }
  }
  return state
}
