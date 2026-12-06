/** Read-only provider history, independent of native processing-submission evidence. */
import { createHash } from 'node:crypto'
import { isAbsolute } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { MEDIA_LIMITS } from '@deepseek-ai/dsh-jubian-api'
import type { Session, SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-projection'
import { z } from 'zod'
import type { JubianEraseUpscaleLookupInput, JubianEraseUpscaleSourceInput } from './erase-upscale-source.ts'
import { matchesNativeVideoDownloadPath } from './media-download.ts'
import { contained, samePath } from './prior-video-source.ts'

const id = z.number().int().positive()
const digest = z.hash('sha256')
const path = z.string().min(1).max(32767).refine(isAbsolute)
const url = z.string().min(1).max(32767).regex(/^https?:\/\//iu)
const stage = z.enum(['generate', 'erase_subtitle', 'upscale'])
const done = z.enum(['succeeded', 'completed'])
const types: ReadonlyMap<number, z.infer<typeof stage>> = new Map([[1, 'generate'], [10, 'erase_subtitle'], [20, 'upscale']])
const address = z.object({ callId: z.string(), turn: z.number(), step: z.number() })
const callSchema = z.discriminatedUnion('kind', [
  address.extend({ kind: z.literal('sources'), scriptId: id, storyboardId: id }),
  address.extend({ kind: z.literal('task'), taskId: id, scriptId: id.optional() }),
  address.extend({ kind: z.literal('tasks'), scriptId: id, taskType: z.union([z.literal(10), z.literal(20)]), parentResultId: id }),
  address.extend({ kind: z.literal('subtasks'), taskId: id, scriptId: id.optional() }),
  address.extend({ kind: z.literal('download'), requested: path, urlSha256: digest }),
])
const sourceFact = z.object({ kind: z.literal('source'), scriptId: id, storyboardId: id,
  taskId: id, subtaskId: id, resultId: id, urlSha256: digest })
const taskFact = z.object({ kind: z.literal('task'), scriptId: id, taskId: id,
  taskType: z.union([z.literal(10), z.literal(20)]), parentResultId: id, episodeId: id, episode: id })
const baseFact = z.object({ kind: z.literal('base'), taskId: id, subtaskId: id, resultId: id,
  stage, urlSha256: digest, storyboardId: id.optional(), scriptId: id.optional() })
const downloadFact = z.object({ kind: z.literal('download'), path, receiptPath: path,
  sha256: digest, urlSha256: digest, bytes: id })
const factSchema = z.discriminatedUnion('kind', [sourceFact, taskFact, baseFact, downloadFact])
const limit = 1024
const stateSchema = z.object({ inheritedEventCount: z.number().int().nonnegative(),
  pending: z.record(z.string(), callSchema), facts: z.array(factSchema).max(limit) })
type State = z.infer<typeof stateSchema>
type Call = z.infer<typeof callSchema>
type Fact = z.infer<typeof factSchema>
type Download = z.infer<typeof downloadFact>
type Base = z.infer<typeof baseFact>
type Task = z.infer<typeof taskFact>
type Proof = { chain: Download[]; episode: number }
type Candidate = { binding: JubianEraseUpscaleSourceInput & { evidenceSessionId: SessionId }; chain: Download[] }
type Asset = JubianEraseUpscaleSourceInput['original']

const readArgs = z.object({ method: z.enum(['sources', 'task', 'tasks', 'subtasks']), script_id: id.optional(),
  storyboard_id: id.optional(), task_id: id.optional(), task_type: id.optional(), parent_result_id: id.optional(),
  page_num: id.optional() })
const downloadArgs = z.object({ method: z.literal('download'), media_kind: z.literal('video'),
  media_url: url, output_path: path, resume: z.literal(true).optional() })
const providerTask = z.object({ task_id: id, task_type: z.union([z.literal(10), z.literal(20)]),
  parent_result_id: id, first_result_id: id, script_id: id, episode_id: id, episode_count: id, status: z.string() })
const sourceRow = z.object({ task_id: id, subtask_id: id, first_result_id: id, base_video_url: url, status: done })
const sourcePage = z.object({ sources: z.object({ script_id: id, storyboard_id: id, status: z.literal('available'),
  complete: z.literal(true), sources: z.array(sourceRow).max(512) }) })
const taskScope = z.object({ script_id: id, task_type: z.union([z.literal(10), z.literal(20)]), parent_result_id: id })
const taskPage = z.object({ tasks: z.object({ scope: taskScope, rows: z.array(providerTask).max(512),
  total: z.number().int().nonnegative(), complete: z.literal(true), total_verified: z.literal(true), has_more: z.literal(false) }) })
const subtaskPage = z.object({ subtasks: z.object({ rows: z.array(z.unknown()).max(512), total: z.number().int().nonnegative(),
  complete: z.literal(true), total_verified: z.literal(true), has_more: z.literal(false) }) })
const subtask = z.object({ parent_task_id: id, subtask_id: id, first_result_id: id, storyboard_id: id.optional(),
  status: done, base_video_url: url, video_url: url, last_task_type: id.nullable(), last_stage: stage.nullable(),
  versions: z.array(z.unknown()).max(64) })
const versionIdentity = z.object({ result_id: id })
const version = z.object({ task_type: z.union([z.literal(1), z.literal(10), z.literal(20)]), stage,
  result_id: id, status: done, video_url: url })
const nativeDownload = z.object({ kind: z.literal('video'), media_type: z.literal('video/mp4'), path,
  download_receipt_path: path, sha256: z.string().regex(/^sha256:[a-f0-9]{64}$/u), source_sha256: digest,
  bytes: z.number().int().positive().max(MEDIA_LIMITS.video), reused: z.literal(false) })
const hash = (value: string) => createHash('sha256').update(value).digest('hex')

function json(text: string): unknown {
  if (text.length > 1024 * 1024) return undefined
  try { return JSON.parse(text) } catch { return undefined }
}

function readCall(event: Extract<SessionEvent, { type: 'tool/call' }>): Call | undefined {
  const { name, arguments: text, callId, turn, step } = event.data
  const args = json(text), addr = { callId, turn, step }
  if (name === 'jubian_media') {
    const item = downloadArgs.safeParse(args).data
    return item === undefined ? undefined : { ...addr, kind: 'download', requested: item.output_path, urlSha256: hash(item.media_url) }
  }
  if (name !== 'jubian_video') return
  const item = readArgs.safeParse(args).data
  if (item === undefined) return
  if (item.method === 'sources' && item.script_id !== undefined && item.storyboard_id !== undefined) {
    return { ...addr, kind: 'sources', scriptId: item.script_id, storyboardId: item.storyboard_id }
  }
  if ((item.method === 'task' || item.method === 'subtasks') && item.task_id !== undefined) {
    return { ...addr, kind: item.method, taskId: item.task_id, ...(item.script_id === undefined ? {} : { scriptId: item.script_id }) }
  }
  if (item.method === 'tasks' && item.script_id !== undefined && item.parent_result_id !== undefined
    && (item.task_type === 10 || item.task_type === 20) && (item.page_num === undefined || item.page_num === 1)) {
    return { ...addr, kind: 'tasks', scriptId: item.script_id, parentResultId: item.parent_result_id, taskType: item.task_type }
  }
}

function retains(fact: Fact, call: Call): boolean {
  if (call.kind === 'sources') return fact.kind !== 'source' || fact.scriptId !== call.scriptId || fact.storyboardId !== call.storyboardId
  if (call.kind === 'task') return fact.kind !== 'task' || fact.taskId !== call.taskId
  if (call.kind === 'tasks') return fact.kind !== 'task' || fact.scriptId !== call.scriptId
    || fact.taskType !== call.taskType || fact.parentResultId !== call.parentResultId
  if (call.kind === 'subtasks') return fact.kind !== 'base' || fact.taskId !== call.taskId
  return true
}

function processingTask(row: z.infer<typeof providerTask>): Task | undefined {
  if (!done.safeParse(row.status).success || row.first_result_id !== row.parent_result_id) return
  return { kind: 'task', scriptId: row.script_id, taskId: row.task_id, taskType: row.task_type,
    parentResultId: row.parent_result_id, episodeId: row.episode_id, episode: row.episode_count }
}

function readFacts(call: Call, raw: unknown): Fact[] {
  if (call.kind === 'sources') {
    const page = sourcePage.safeParse(raw).data?.sources
    if (page === undefined || page.script_id !== call.scriptId || page.storyboard_id !== call.storyboardId) return []
    const identities = page.sources.map(row => JSON.stringify([row.task_id, row.subtask_id, row.first_result_id]))
    if (new Set(identities).size !== identities.length) return []
    return page.sources.map(row => ({ kind: 'source', scriptId: page.script_id, storyboardId: page.storyboard_id,
      taskId: row.task_id, subtaskId: row.subtask_id, resultId: row.first_result_id, urlSha256: hash(row.base_video_url) }))
  }
  if (call.kind === 'task') {
    const row = z.object({ task: providerTask }).safeParse(raw).data?.task
    if (row === undefined || row.task_id !== call.taskId || (call.scriptId !== undefined && row.script_id !== call.scriptId)) return []
    const fact = processingTask(row)
    return fact === undefined ? [] : [fact]
  }
  if (call.kind === 'tasks') {
    const page = taskPage.safeParse(raw).data?.tasks
    if (page === undefined || page.scope.script_id !== call.scriptId || page.scope.task_type !== call.taskType
      || page.scope.parent_result_id !== call.parentResultId || page.total !== page.rows.length
      || new Set(page.rows.map(row => row.task_id)).size !== page.rows.length
      || page.rows.some(row => row.script_id !== call.scriptId || row.task_type !== call.taskType
        || row.parent_result_id !== call.parentResultId)) return []
    return page.rows.flatMap((row) => { const fact = processingTask(row); return fact === undefined ? [] : [fact] })
  }
  if (call.kind === 'download') {
    const item = nativeDownload.safeParse(raw).data
    if (item === undefined || item.source_sha256 !== call.urlSha256
      || !matchesNativeVideoDownloadPath(call.requested, call.urlSha256, item.path, item.download_receipt_path)) return []
    return [{ kind: 'download', path: item.path, receiptPath: item.download_receipt_path,
      sha256: item.sha256.slice(7), urlSha256: item.source_sha256, bytes: item.bytes }]
  }
  const page = subtaskPage.safeParse(raw).data?.subtasks
  if (page === undefined || page.total !== page.rows.length) return []
  const counts = new Map<number, number>()
  for (const raw of page.rows) {
    const identity = z.object({ subtask_id: id }).safeParse(raw).data
    if (identity !== undefined) counts.set(identity.subtask_id, (counts.get(identity.subtask_id) ?? 0) + 1)
  }
  return page.rows.flatMap((raw): Fact[] => {
    const row = subtask.safeParse(raw).data
    if (row === undefined || row.parent_task_id !== call.taskId || counts.get(row.subtask_id) !== 1) return []
    const versions = row.versions.filter(item => versionIdentity.safeParse(item).data?.result_id === row.first_result_id)
    if (versions.length !== 1) return []
    const first = version.safeParse(versions[0]).data
    if (first === undefined || first.stage !== types.get(first.task_type) || first.status !== row.status
      || first.video_url !== row.video_url) return []
    if (row.last_task_type === null || row.last_stage === null) {
      if (row.last_task_type !== null || row.last_stage !== null || row.base_video_url !== row.video_url) return []
    } else if (types.get(row.last_task_type) !== row.last_stage
      || ((row.last_stage === first.stage) !== (row.base_video_url === row.video_url))) return []
    return [{ kind: 'base', taskId: row.parent_task_id, subtaskId: row.subtask_id, resultId: row.first_result_id,
      stage: first.stage, urlSha256: hash(row.base_video_url),
      ...(row.storyboard_id === undefined ? {} : { storyboardId: row.storyboard_id }),
      ...(call.scriptId === undefined ? {} : { scriptId: call.scriptId }) }]
  })
}

function capture(state: State, event: SessionEvent): State {
  if (event.seq < state.inheritedEventCount) return state
  if (event.type === 'tool/call') {
    const call = readCall(event)
    if (call === undefined) return state
    return { ...state, pending: Object.fromEntries(Object.entries<Call>({ ...state.pending, [event.seq]: call }).slice(-limit)),
      facts: state.facts.filter(fact => retains(fact, call)) }
  }
  if (event.type !== 'tool/result' || event.sourceEventSeqs?.length !== 1) return state
  const source = event.sourceEventSeqs[0]
  /* v8 ignore next -- A single native SessionSeq entry is defined; noUncheckedIndexedAccess requires this guard. */
  if (source === undefined) return state
  const { [source]: call, ...pending } = state.pending
  if (call === undefined) return state
  const { turn, step, message } = event.data
  const next = { ...state, pending }, block = message.content[0]
  if (turn !== call.turn || step !== call.step || message.toolCallId !== call.callId || message.source.callId !== call.callId
    || message.isError !== false || message.content.length !== 1 || block?.type !== 'text') return next
  return { ...next, facts: [...next.facts, ...readFacts(call, json(block.text))].slice(-limit) }
}

function matchingBase(
  facts: readonly Fact[], asset: Asset, expected: z.infer<typeof stage>, input: JubianEraseUpscaleSourceInput,
): boolean {
  return facts.some(fact => fact.kind === 'base' && fact.taskId === asset.taskId && fact.subtaskId === asset.subtaskId
    && fact.resultId === asset.resultId && fact.stage === expected && fact.urlSha256 === asset.urlSha256
    && (fact.scriptId === undefined || fact.scriptId === input.scriptId)
    && (expected === 'generate' ? fact.storyboardId === input.storyboardId
      : fact.storyboardId === undefined || fact.storyboardId === input.storyboardId))
}

function chainOf(facts: readonly Fact[], input: JubianEraseUpscaleSourceInput): Proof | undefined {
  if (!id.safeParse(input.episode).success) return
  const assets = [input.original, input.erasure, input.upscaled]
  if ([assets.map(asset => asset.taskId), assets.map(asset => asset.resultId), assets.map(asset => asset.sha256),
    assets.map(asset => asset.urlSha256)].some(values => new Set<string | number>(values).size !== 3)) return
  const paths = assets.flatMap(asset => [asset.path, asset.receiptPath])
  if (paths.some((file, index) => paths.slice(0, index).some(previous => samePath(file, previous)))) return
  if (!facts.some(fact => fact.kind === 'source' && fact.scriptId === input.scriptId && fact.storyboardId === input.storyboardId
    && fact.taskId === input.original.taskId && fact.subtaskId === input.original.subtaskId
    && fact.resultId === input.original.resultId && fact.urlSha256 === input.original.urlSha256)) return
  for (const [asset, expected] of [[input.original, 'generate'], [input.erasure, 'erase_subtitle'], [input.upscaled, 'upscale']] as const) {
    if (!matchingBase(facts, asset, expected, input)) return
  }
  const processing = (asset: Asset, type: 10 | 20, parent: Asset) => facts.find((fact): fact is Task => fact.kind === 'task'
    && fact.taskId === asset.taskId && fact.taskType === type && fact.scriptId === input.scriptId
    && fact.parentResultId === parent.resultId && fact.episode === input.episode)
  const erased = processing(input.erasure, 10, input.original), hd = processing(input.upscaled, 20, input.erasure)
  if (erased === undefined || hd === undefined || erased.episodeId !== hd.episodeId) return
  const chain: Download[] = []
  for (const asset of assets) {
    const found = facts.find((fact): fact is Download => fact.kind === 'download' && fact.urlSha256 === asset.urlSha256
      && fact.sha256 === asset.sha256 && samePath(fact.path, asset.path) && samePath(fact.receiptPath, asset.receiptPath))
    if (found === undefined) return
    chain.push(found)
  }
  return { chain, episode: erased.episode }
}

function group<T, K>(rows: readonly T[], key: (row: T) => K): Map<K, T[]> {
  const grouped = new Map<K, T[]>()
  for (const row of rows) { const id = key(row), values = grouped.get(id) ?? []; values.push(row); grouped.set(id, values) }
  return grouped
}

/**
 * Retain native read/download facts; the caller still verifies workspace, episode files and current bytes.
 * @param ctx - Owning scope with the real Session projection registry.
 * @returns Exact historical chains and bounded lookup candidates, without provider calls or writes.
 */
export async function createJubianEraseUpscaleHistory(ctx: Context): Promise<{
  chain: (session: Session, input: JubianEraseUpscaleSourceInput) => Proof | undefined
  candidates: (session: Session, input: JubianEraseUpscaleLookupInput, evidenceSessionId: SessionId) => Candidate[] | undefined
}> {
  const projection = await ctx.sessionProjections.register({ key: 'jubianEraseUpscaleHistory', stateVersion: 1, stateSchema,
    init: (_header, inheritedEventCount) => ({ inheritedEventCount, pending: {}, facts: [] }), apply: capture })
  return {
    chain: (session, input) => chainOf(projection.stateOf(session).facts, input),
    candidates(session, input, evidenceSessionId) {
      const episode = id.safeParse(Number(input.episode)).data
      if (episode === undefined) return []
      const facts = projection.stateOf(session).facts
      const bases = group(facts.filter((fact): fact is Base => fact.kind === 'base'), row => row.taskId)
      const tasks = group(facts.filter((fact): fact is Task => fact.kind === 'task'
        && fact.scriptId === input.scriptId && fact.episode === episode), row => JSON.stringify([row.taskType, row.parentResultId]))
      const downloads = group(facts.filter((fact): fact is Download => fact.kind === 'download'
        && contained(input.projectDir, fact.path) && contained(input.projectDir, fact.receiptPath)), row => row.urlSha256)
      const results: Candidate[] = []
      let checked = 0
      const available = (base: Base): Asset[] => (downloads.get(base.urlSha256) ?? []).map(file => ({ taskId: base.taskId,
        subtaskId: base.subtaskId, resultId: base.resultId, path: file.path, receiptPath: file.receiptPath,
        sha256: file.sha256, urlSha256: file.urlSha256 }))
      for (const source of facts) {
        if (source.kind !== 'source' || source.scriptId !== input.scriptId || source.storyboardId !== input.storyboardId
          || source.taskId !== input.taskId) continue
        for (const base of bases.get(source.taskId) ?? []) {
          if (base.stage !== 'generate' || base.subtaskId !== source.subtaskId || base.resultId !== source.resultId
            || base.urlSha256 !== source.urlSha256) continue
          const eraseTasks = tasks.get(JSON.stringify([10, base.resultId])) ?? []
          for (const eraseTask of eraseTasks) for (const erased of bases.get(eraseTask.taskId) ?? []) {
            if (erased.stage !== 'erase_subtitle') continue
            for (const hdTask of tasks.get(JSON.stringify([20, erased.resultId])) ?? []) for (const hd of bases.get(hdTask.taskId) ?? []) {
              if (hd.stage !== 'upscale') continue
              for (const original of available(base)) for (const erasure of available(erased)) for (const upscaled of available(hd)) {
                if (++checked > 32) return undefined
                const binding = { projectDir: input.projectDir, scriptId: input.scriptId, storyboardId: input.storyboardId,
                  episode, evidenceSessionId, original, erasure, upscaled }
                const proof = chainOf(facts, binding)
                if (proof !== undefined) results.push({ binding, chain: proof.chain })
              }
            }
          }
        }
      }
      return results
    },
  }
}
