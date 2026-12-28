/** Pure, bounded extraction of explicitly recorded video sources. */
import { createHash } from 'node:crypto'
import { basename, extname, join, win32 } from 'node:path'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import { MEDIA_ALLOWED_ORIGINS } from '@deepseek-ai/dsh-jubian-api'
import { TOOL_BODY_META_KEY } from '@deepseek-ai/dsh-tools/pipeline'
import { z } from 'zod'
import { foldOfficialVideo, matchesOfficialVideo, officialCallSchema, officialProductionSchema, officialReceiptSchema } from './official.ts'
import { productionFacts, productionRequest, productionSchema, resolveVideoProduction, videoProduction, videoBindingSchema } from './production.ts'

/** `@path` and `@"quoted path"` references in user text, after a boundary that is not part of a word, path or address. */
const FILE_REFERENCE = /(?<![\p{L}\p{N}_.\-/\\@~])@(?:"([^"\r\n]+)"|([^\s，。；：、！？（）【】「」『』《》〈〉“”‘’]+))/gu
/** ASCII punctuation that ends a sentence or a parenthesis after an unquoted path. */
const TRAILING_PUNCTUATION = /[.,;:!?)\]}'"]+$/u

const attachmentSchema = z.object({ attachmentId: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  name: z.string(), bytes: z.number().int().nonnegative() })
const officialBindingSchema = videoBindingSchema.extend({ production: officialProductionSchema })
const candidateSchema = z.object({ key: z.string(), label: z.string(), origin: z.enum(['workspace', 'presented', 'attachment', 'generated']),
  path: z.string().nullable(), eventSeq: z.number().int().nonnegative(), presentedIndex: z.number().int().nonnegative().nullable(),
  callId: z.string().nullable(), remoteUrl: z.string().nullable(), attachment: attachmentSchema.nullable(),
  production: productionSchema.optional(), official: officialReceiptSchema.optional() })
  .refine(item => item.official === undefined || (item.origin === 'generated' && item.path === item.official.path
    && item.callId !== null && item.remoteUrl === null && item.attachment === null && item.production === undefined))
const callSchema = z.object({ id: z.string(), name: z.string(), taskId: z.number().nullable(), mediaKind: z.string().nullable(),
  method: z.string().optional(), scriptId: z.number().int().positive().optional(), storyboardId: z.number().int().positive().optional(),
  subtaskId: z.number().int().positive().optional() })
/** Validates the private projection cache without trusting persisted JSON. */
export const sourceStateSchema = z.object({ sources: z.array(candidateSchema), calls: z.array(callSchema),
  inheritedEventCount: z.int().nonnegative().optional(), officialCalls: z.array(officialCallSchema).optional(),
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

const subscriptionVideoTools = new Set(['video_generate', 'dsh_subscriptions_video_generate'])
const tools = new Set(['jubian_video', 'jubian_media', ...subscriptionVideoTools, 'ffmpeg_cut', 'ffmpeg_concat', 'ffmpeg_encode', 'ffmpeg_adjust',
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

/**
 * Fold one event without reading files, invoking providers, or interpreting assistant prose.
 * @param previous - Validated projection state before this event.
 * @param event - Exact durable event and coordinate.
 * @param bounds - Source and tool-result parsing limits.
 * @returns The same state for irrelevant events, otherwise the next bounded state with labels derived from each recorded coordinate.
 */
export function foldVideoSources(previous: VideoSourceState,
  event: { seq: number; type: string; data: unknown; sourceEventSeqs?: readonly number[] },
  bounds: SourceBounds): VideoSourceState {
  const data = record(event.data)
  if (!data) return previous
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
  const official = foldOfficialVideo(previous, event, data, bounds)
  if (official) {
    state = official.state
    if (official.file) {
      const { receipt, callId } = official.file
      add({ origin: 'generated', path: receipt.path, callId, presentedIndex: null, remoteUrl: null, attachment: null, official: receipt },
        `jubian-official-history-script-${receipt.scriptId}-storyboard-${receipt.storyboardId}-task-${receipt.taskId}.mp4`)
    }
    return state
  }
  if (event.type === 'tool/ptc-dispatch' && typeof data.subCallId === 'string' && typeof data.name === 'string' && tools.has(data.name)) {
    const pending = foldVideoSources(previous, { seq: event.seq, type: 'tool/call', data: {
      callId: data.subCallId, name: data.name, arguments: data.arguments,
    } }, bounds)
    return foldVideoSources(pending, { seq: event.seq, type: 'tool/result', data: { meta: data.meta,
      message: { toolCallId: data.subCallId, content: data.content, isError: data.isError },
    } }, bounds)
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
        // Desktop file chips serialize with the shared @path / @"quoted path" grammar. A reference may follow
        // whitespace or punctuation, CJK and full-width punctuation included (`看这个：@clip.mp4。`); an `@` inside a
        // word, a path or an email address is not one. An unquoted path ends at CJK punctuation and drops trailing
        // ASCII punctuation, which closes the sentence rather than naming the file.
        for (const match of item.text.matchAll(FILE_REFERENCE)) {
          const path = match[1] ?? match[2]?.replace(TRAILING_PUNCTUATION, '')
          if (path !== undefined && path !== '' && !/^[a-z]+:\/\//i.test(path)) local(path, 'workspace')
        }
      }
    }
    if (ownsReview) state = { ...state, reviewTargets, reviewOnly }
  } else if (event.type === 'tool/call' && typeof data.callId === 'string' && typeof data.name === 'string' && tools.has(data.name)) {
    if (previous.calls.length + (previous.officialCalls?.length ?? 0) >= bounds.maxSources) return { ...previous, complete: false,
      issues: previous.issues.includes('unsettled video call limit reached') ? previous.issues : [...previous.issues, 'unsettled video call limit reached'] }
    const args = json(data.arguments, bounds)
    state = { ...previous, calls: [...previous.calls, { id: data.callId, name: data.name,
      taskId: typeof args?.task_id === 'number' ? args.task_id : null, mediaKind: typeof args?.media_kind === 'string' ? args.media_kind : null,
      ...productionRequest(args) }] }
  } else if (event.type === 'tool/result') {
    const message = record(data.message)
    const call = previous.calls.find(item => item.id === message?.toolCallId)
    if (!call) return previous
    state = { ...previous, calls: previous.calls.filter(item => item !== call) }
    if (message?.isError === true || !Array.isArray(message?.content)) return state
    if (call.name === 'muse_video') {
      const protectedBinding = officialBindingSchema.safeParse(record(record(data.meta)?.[TOOL_BODY_META_KEY])?.museVideoBinding).data
      if (protectedBinding) {
        const { key, ...binding } = protectedBinding
        const history = state.sources.find(source => source.key === key)?.official
        if (history && call.method === 'bind' && message.isError === false && data.error === undefined
          && matchesOfficialVideo(history, binding.production)) {
          return { ...state, bindings: { ...state.bindings, [key]: binding } }
        }
      }
      const parsed = z.object({ museVideoBinding: videoBindingSchema }).safeParse(data.meta)
      if (parsed.success && state.sources.some(source => !source.official && source.key === parsed.data.museVideoBinding.key)) {
        const { key, ...binding } = parsed.data.museVideoBinding
        state = { ...state, bindings: { ...state.bindings, [key]: binding } }
      }
    }
    if (subscriptionVideoTools.has(call.name)) {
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
        if (parsed.success && state.sources.some(source => !source.official && source.key === parsed.data.binding.key)) {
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
      if (call.name === 'jubian_media' && call.mediaKind === 'video' && typeof result.path === 'string') {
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
